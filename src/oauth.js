import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { extraRedirectUris, loginPassword, signingKey } from './config.js';

const CODE_S = 60;
const ACCESS_S = 60 * 60;
const REFRESH_S = 90 * 24 * 60 * 60;
const FAILED_LOGIN_DELAY_MS = 1000;
const SCOPE = 'garmin:read';
const REDIRECT_URIS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];

/** Without a database, reuse of a code is only caught on the same instance; PKCE and 60 s cover the rest. */
/** @type {Map<string, number>} */
const usedCodes = new Map();

const now = () => Math.floor(Date.now() / 1000);
/** @param {string} s */
const sha256 = (s) => createHash('sha256').update(s).digest();
/** @param {string} a @param {string} b */
const same = (a, b) => timingSafeEqual(sha256(a), sha256(b));
/** @param {string} body */
const mac = (body) => createHmac('sha256', signingKey()).update(body).digest('base64url');

/** @param {Record<string, unknown>} claims @param {number} ttl */
function sign(claims, ttl) {
  const body = Buffer.from(JSON.stringify({ ...claims, exp: now() + ttl, jti: randomUUID() })).toString('base64url');
  return `${body}.${mac(body)}`;
}

/** @param {string} token @param {'code' | 'access' | 'refresh'} kind @param {string} aud @returns {Record<string, any> | undefined} */
function verify(token, kind, aud) {
  const [body, signature, rest] = token.split('.');
  if (!body || !signature || rest !== undefined || !same(signature, mac(body))) return;
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
  return claims.kind === kind && claims.aud === aud && claims.exp > now() ? claims : undefined;
}

/** @param {string} uri */
function redirectAllowed(uri) {
  if (REDIRECT_URIS.includes(uri) || extraRedirectUris().includes(uri)) return true;
  if (!URL.canParse(uri)) return false;
  const u = new URL(uri);
  // Apps on the user's own computer, such as Claude Code, listen on a random local port.
  return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && !u.username && !u.password;
}

/** The client ID holds the redirect URIs itself. It is not secret: every URI is checked again on use. */
/** @param {string} id @returns {string[]} */
function clientRedirects(id) {
  try {
    const uris = JSON.parse(Buffer.from(id, 'base64url').toString());
    return Array.isArray(uris) ? uris.filter((u) => typeof u === 'string' && redirectAllowed(u)) : [];
  } catch {
    return [];
  }
}

/** @param {unknown} body @param {number} [status] */
export function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

/** @param {string} error @param {string} description */
const oauthError = (error, description) => json({ error, error_description: description }, 400);

/** @param {unknown} s */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** @param {string} body @param {number} [status] @param {string} [formTarget] */
export function page(body, status = 200, formTarget = '') {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Garmin MCP</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;max-width:26rem;margin:12vh auto;padding:0 1rem}input,button{font:inherit;width:100%;box-sizing:border-box;padding:.7rem;margin-top:.6rem}.error{color:#d33}</style>
<h1>Garmin MCP</h1>${body}</html>`,
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${formTarget}`.trim(),
      },
    },
  );
}

/** @param {string} origin */
export const resourceMetadata = (origin) => ({
  resource: `${origin}/mcp`,
  authorization_servers: [origin],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ['header'],
});

/** @param {string} origin */
export const serverMetadata = (origin) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/authorize`,
  token_endpoint: `${origin}/token`,
  registration_endpoint: `${origin}/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: [SCOPE],
  authorization_response_iss_parameter_supported: true,
});

/** @param {Request} request */
export async function register(request) {
  /** @type {any} */
  const body = await request.json().catch(() => undefined);
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string' && u.length <= 500 && redirectAllowed(u))) {
    return oauthError('invalid_redirect_uri', 'This app is not allowed. The owner can add its redirect URI to ALLOWED_REDIRECT_URIS.');
  }
  return json(
    {
      client_id: Buffer.from(JSON.stringify(uris)).toString('base64url'),
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    201,
  );
}

/** @param {Request} request @param {URL} url @param {string} origin */
export async function authorize(request, url, origin) {
  const post = request.method === 'POST';
  const q = post ? new URLSearchParams(await request.text()) : url.searchParams;
  const get = (/** @type {string} */ name) => q.get(name) ?? '';

  const redirectUri = get('redirect_uri');
  if (!clientRedirects(get('client_id')).includes(redirectUri)) {
    return page('<p class="error">This app is not allowed to connect.</p>', 400);
  }
  const target = new URL(redirectUri);
  const back = (/** @type {Record<string, string>} */ params) => {
    for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
    if (q.has('state')) target.searchParams.set('state', get('state'));
    target.searchParams.set('iss', origin);
    return new Response(null, { status: 303, headers: { location: target.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  };
  if (get('response_type') !== 'code') return back({ error: 'unsupported_response_type' });
  if (get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(get('code_challenge'))) {
    return back({ error: 'invalid_request', error_description: 'PKCE with S256 is required' });
  }
  if (q.has('resource') && get('resource').replace(/\/$/, '') !== `${origin}/mcp`) return back({ error: 'invalid_target' });

  const password = loginPassword();
  let failed = false;
  if (post) {
    if (same(get('password').trim(), password)) {
      const code = sign({ kind: 'code', aud: origin, client: get('client_id'), redirect: redirectUri, challenge: get('code_challenge') }, CODE_S);
      return back({ code });
    }
    failed = true;
    await new Promise((r) => setTimeout(r, FAILED_LOGIN_DELAY_MS));
  }

  const fields = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'resource']
    .filter((name) => q.has(name))
    .map((name) => `<input type="hidden" name="${name}" value="${esc(get(name))}">`)
    .join('');
  const formTarget = target.origin === 'null' ? target.protocol : target.origin;
  return page(
    `<p><strong>${esc(target.host || target.protocol)}</strong> wants to read your Garmin data.</p>
${failed ? '<p class="error">Wrong password.</p>' : ''}
<form method="post" action="/authorize">${fields}
<input type="password" name="password" placeholder="LOGIN_PASSWORD" aria-label="Password" autocomplete="current-password" required autofocus>
<button>Allow</button></form>`,
    failed ? 401 : 200,
    formTarget,
  );
}

/** @param {string} origin @param {string} client */
function issue(origin, client) {
  return json({
    access_token: sign({ kind: 'access', aud: origin }, ACCESS_S),
    token_type: 'Bearer',
    expires_in: ACCESS_S,
    refresh_token: sign({ kind: 'refresh', aud: origin, client }, REFRESH_S),
    scope: SCOPE,
  });
}

/** @param {Request} request @param {string} origin */
export async function token(request, origin) {
  const q = new URLSearchParams(await request.text());
  const get = (/** @type {string} */ name) => q.get(name) ?? '';

  if (get('grant_type') === 'authorization_code') {
    const c = verify(get('code'), 'code', origin);
    const challenge = sha256(get('code_verifier')).toString('base64url');
    if (!c || usedCodes.has(c.jti) || c.client !== get('client_id') || c.redirect !== get('redirect_uri') || c.challenge !== challenge) {
      return oauthError('invalid_grant', 'The code is invalid or expired.');
    }
    for (const [jti, exp] of usedCodes) if (exp <= now()) usedCodes.delete(jti);
    usedCodes.set(c.jti, c.exp);
    return issue(origin, c.client);
  }
  if (get('grant_type') === 'refresh_token') {
    const c = verify(get('refresh_token'), 'refresh', origin);
    if (!c || c.client !== get('client_id')) return oauthError('invalid_grant', 'Please connect again.');
    return issue(origin, c.client);
  }
  return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
}

/** @param {Request} request @param {string} origin */
export function authorized(request, origin) {
  const match = /^Bearer ([\w.-]+)$/i.exec(request.headers.get('authorization') ?? '');
  return !!match?.[1] && !!verify(match[1], 'access', origin);
}
