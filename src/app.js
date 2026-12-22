import { UserError, garminKey, loginPassword } from './config.js';
import { activities, activity, metric, settings } from './garmin.js';
import { mcp } from './mcp.js';
import { authorize, authorized, json, page, register, resourceMetadata, serverMetadata, token } from './oauth.js';

const MAX_FORM_BYTES = 32 * 1024;

/** The same data as plain JSON, for apps that need fixed fields instead of AI tools. */
/** @param {URL} url */
async function data(url) {
  const [, , name = '', id] = url.pathname.split('/');
  const q = url.searchParams;
  const get = (/** @type {string} */ key) => q.get(key) ?? undefined;
  const number = (/** @type {string} */ key) => (q.has(key) ? Number(q.get(key)) : undefined);
  if (name === 'settings') return settings();
  if (name === 'activities') {
    if (id) return activity(id);
    return activities({ start: get('start'), end: get('end'), type: get('type'), search: get('search'), limit: number('limit'), offset: number('offset') });
  }
  return metric(name, get('start') ?? '', get('end'));
}

function home() {
  garminKey();
  loginPassword();
  return page('<p>The server is set up. Add this address with <code>/mcp</code> at the end as a custom connector in Claude.</p>');
}

/** @param {Request} request @param {URL} url @param {string} origin */
async function route(request, url, origin) {
  const { pathname } = url;
  const get = request.method === 'GET';
  const post = request.method === 'POST';

  if (pathname === '/mcp' || pathname.startsWith('/data/')) {
    if (!authorized(request, origin)) {
      return json({ error: 'invalid_token' }, 401, {
        'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
      });
    }
    if (pathname === '/mcp') return mcp.fetch(request);
    return get ? json(await data(url)) : json({ error: 'method_not_allowed' }, 405);
  }
  if (get && /^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(pathname)) return json(resourceMetadata(origin));
  if (get && pathname === '/.well-known/oauth-authorization-server') return json(serverMetadata(origin));
  if (get && pathname === '/') return home();
  if (get && pathname === '/authorize') return authorize(request, url, origin);
  if (post && Number(request.headers.get('content-length') ?? 0) > MAX_FORM_BYTES) return json({ error: 'too_large' }, 413);
  if (post && pathname === '/authorize') return authorize(request, url, origin);
  if (post && pathname === '/register') return register(request);
  if (post && pathname === '/token') return token(request, origin);
  return json({ error: 'not_found' }, 404);
}

/** @param {Request} request @returns {Promise<Response>} */
export async function handle(request) {
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') ?? url.host;
  const proto = request.headers.get('x-forwarded-proto') ?? url.protocol.slice(0, -1);
  const origin = `${proto}://${host}`;
  try {
    return await route(request, url, origin);
  } catch (error) {
    const known = error instanceof UserError;
    if (!known) console.error('Request failed:', error instanceof Error ? error.name : 'unknown');
    const message = known ? error.message : 'Internal error.';
    if (url.pathname === '/' || url.pathname === '/authorize') return page(`<p class="error">${message}</p>`, 500);
    return json({ error: known ? 'request_failed' : 'internal', message }, known ? 400 : 500);
  }
}
