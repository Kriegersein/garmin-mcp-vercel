import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { handle } from '../src/app.js';
import { resetGarmin } from '../src/garmin.js';

const ORIGIN = 'https://garmin.example';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const PASSWORD = 'correct-horse-battery';
const KEY = 'garmin-test-key';
const jwt = (/** @type {number} */ n) => `h.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 86_400, n })).toString('base64url')}.s`;

/** @type {{ url: string, auth: string | null, redirect: string | undefined }[]} */
let calls = [];
/** @type {(url: URL, auth: string | null) => Response} */
let garmin;
let exchanges = 0;

globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  const auth = new Headers(init?.headers).get('authorization');
  calls.push({ url: url.href, auth, redirect: init?.redirect });
  if (url.pathname.endsWith('/personal-api-key/token')) {
    exchanges++;
    return auth === `ApiKey ${KEY}` ? new Response(jwt(exchanges)) : new Response('', { status: 401 });
  }
  return garmin(url, auth);
};

beforeEach(() => {
  process.env.GARMIN_API_KEY = KEY;
  process.env.LOGIN_PASSWORD = PASSWORD;
  delete process.env.ALLOWED_REDIRECT_URIS;
  calls = [];
  exchanges = 0;
  garmin = () => Response.json([{ score: 80, empty: null }]);
  resetGarmin();
});

const req = (/** @type {string} */ path, /** @type {RequestInit} */ init = {}) => handle(new Request(ORIGIN + path, init));
const form = (/** @type {Record<string, string>} */ f) => ({ method: 'POST', body: new URLSearchParams(f) });
const register = (/** @type {string} */ uri) => req('/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [uri] }) });

async function login({ password = PASSWORD, redirect = CALLBACK } = {}) {
  const { client_id } = await (await register(redirect)).json();
  const verifier = randomBytes(32).toString('base64url');
  const params = {
    response_type: 'code',
    client_id,
    redirect_uri: redirect,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'abc',
    resource: `${ORIGIN}/mcp`,
  };
  const res = await req('/authorize', form({ ...params, password }));
  const code = res.status === 303 ? new URL(res.headers.get('location') ?? '').searchParams.get('code') ?? '' : '';
  return { res, params, exchange: { grant_type: 'authorization_code', code, client_id, redirect_uri: redirect, code_verifier: verifier } };
}

async function tokens() {
  const { exchange } = await login();
  return (await req('/token', form(exchange))).json();
}
const bearer = (/** @type {string} */ t) => ({ headers: { authorization: `Bearer ${t}` } });

test('without a token there is no data and Garmin is not called', async () => {
  for (const path of ['/mcp', '/data/sleep?start=2026-12-01', '/data/settings']) {
    const res = await req(path, path === '/mcp' ? { method: 'POST', body: '{}' } : {});
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /resource_metadata="https:\/\/garmin\.example/);
  }
  assert.equal(calls.length, 0);
});

test('only known apps can register', async () => {
  for (const bad of ['https://evil.example/cb', 'https://claude.ai.evil.example/api/mcp/auth_callback', 'http://localhost.evil.example/cb', 'http://localhost@evil.example/', 'javascript:alert(1)']) {
    assert.equal((await register(bad)).status, 400, bad);
  }
  assert.equal((await register('http://localhost:5123/callback')).status, 201);
  process.env.ALLOWED_REDIRECT_URIS = 'https://app.example/cb';
  assert.equal((await register('https://app.example/cb')).status, 201);
});

test('a forged client ID cannot redirect to a foreign site', async () => {
  const { params } = await login();
  const evil = 'https://evil.example/cb';
  const client_id = Buffer.from(JSON.stringify([evil])).toString('base64url');
  const res = await req('/authorize', form({ ...params, client_id, redirect_uri: evil, password: PASSWORD }));
  assert.equal(res.status, 400);
  assert.equal(res.headers.get('location'), null);
});

test('a wrong password gives no code and page input is escaped', async () => {
  const { res, params } = await login({ password: 'wrong-password-here' });
  assert.equal(res.status, 401);
  const html = await (await req(`/authorize?${new URLSearchParams({ ...params, state: '"><script>x</script>' })}`)).text();
  assert.ok(!html.includes('<script>'));
});

test('login returns state and issuer, and a code works once and only with its verifier', async () => {
  const { res, exchange } = await login();
  const back = new URL(res.headers.get('location') ?? '');
  assert.equal(back.origin + back.pathname, CALLBACK);
  assert.equal(back.searchParams.get('state'), 'abc');
  assert.equal(back.searchParams.get('iss'), ORIGIN);
  assert.equal((await req('/token', form({ ...exchange, code_verifier: 'x'.repeat(43) }))).status, 400);
  assert.equal((await req('/token', form(exchange))).status, 200);
  assert.equal((await req('/token', form(exchange))).status, 400);
});

test('tokens: refresh works, kinds are not interchangeable, a new password revokes them', async () => {
  const t = await tokens();
  const client_id = Buffer.from(JSON.stringify([CALLBACK])).toString('base64url');
  const refresh = form({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id });
  assert.equal((await req('/token', refresh)).status, 200);
  assert.equal((await req('/data/sleep?start=2026-12-01', bearer(t.refresh_token))).status, 401);
  assert.equal((await req('/data/sleep?start=2026-12-01', bearer(`${t.access_token.slice(0, -2)}xx`))).status, 401);
  assert.equal((await req('/data/sleep?start=2026-12-01', bearer(t.access_token))).status, 200);
  process.env.LOGIN_PASSWORD = 'another-long-password';
  assert.equal((await req('/data/sleep?start=2026-12-01', bearer(t.access_token))).status, 401);
  assert.equal((await req('/token', form({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id }))).status, 400);
});

test('an access token expires after an hour', async (t) => {
  const { access_token } = await tokens();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3_601_000 });
  assert.equal((await req('/data/settings', bearer(access_token))).status, 401);
});

test('the key goes only to Garmin sign-in, answers are cached, nulls are dropped', async () => {
  const { access_token } = await tokens();
  const path = '/data/sleep?start=2026-12-01&end=2026-12-07';
  assert.deepEqual(await (await req(path, bearer(access_token))).json(), [{ score: 80 }]);
  await req(path, bearer(access_token));
  await req('/data/hrv?start=2026-12-01', bearer(access_token));
  assert.equal(exchanges, 1);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.url.startsWith('https://personal.connectapi.garmin.com/') && c.redirect === 'error'));
  assert.equal(calls.filter((c) => c.auth?.includes(KEY)).length, 1);
});

test('a refused Garmin token is renewed once', async () => {
  garmin = (_, auth) => (auth === `Bearer ${jwt(1)}` || exchanges < 2 ? new Response('', { status: 401 }) : Response.json({ ok: 1 }));
  const { access_token } = await tokens();
  assert.equal((await req('/data/settings', bearer(access_token))).status, 200);
  assert.equal(exchanges, 2);
});

test('errors are clear: expired key, rate limit, bad dates, unknown metric', async () => {
  const { access_token } = await tokens();
  const message = async (/** @type {string} */ path) => {
    const res = await req(path, bearer(access_token));
    assert.equal(res.status, 400, path);
    return (await res.json()).message;
  };
  assert.match(await message('/data/sleep?start=2026-02-30'), /not a date/);
  assert.match(await message('/data/sleep?start=2026-01-01&end=2026-03-01'), /at most 31/);
  assert.match(await message('/data/constructor?start=2026-01-01'), /Unknown metric/);
  assert.match(await message('/data/activities/..%2Fx'), /must be a number/);
  assert.equal(calls.length, 0);
  garmin = () => new Response('', { status: 429, headers: { 'retry-after': '30' } });
  assert.match(await message('/data/settings'), /in 30 seconds/);
  resetGarmin();
  process.env.GARMIN_API_KEY = 'expired';
  assert.match(await message('/data/settings'), /expired or was revoked/);
});

test('a missing or short password locks the server', async () => {
  process.env.LOGIN_PASSWORD = 'short';
  assert.match(await (await req('/')).text(), /at least 16/);
  assert.notEqual((await req('/data/settings', bearer('a.b'))).status, 200);
});

test('a real MCP client can list and call the tools', async () => {
  const { access_token } = await tokens();
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      requestInit: bearer(access_token),
      fetch: async (url, init) => handle(new Request(url, init)),
    }),
  );
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['garmin_activities', 'garmin_activity', 'garmin_health', 'garmin_settings']);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint));
  const ok = await client.callTool({ name: 'garmin_health', arguments: { metric: 'sleep', start_date: '2026-12-01' } });
  assert.deepEqual(ok.content, [{ type: 'text', text: '[{"score":80}]' }]);
  const one = await client.callTool({ name: 'garmin_activity', arguments: { activity_id: 123 } });
  assert.ok(!one.isError);
  const bad = await client.callTool({ name: 'garmin_health', arguments: { metric: 'day', start_date: '2026-12-01', end_date: '2026-12-02' } });
  assert.equal(bad.isError, true);
  await client.close();
});
