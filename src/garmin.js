import { UserError, garminKey } from './config.js';

const HOST = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const USER_AGENT = 'garmin-mcp-vercel';
const TIMEOUT_MS = 20_000;
const CACHE_MS = 5 * 60_000;
const CACHE_ENTRIES = 100;
const DAY_MS = 86_400_000;

/** @typedef {{ description: string, days: number, path: (start: string, end: string) => string }} Metric */

/** Paths and day limits: Garmin's Personal API Swagger docs. HRV and VO2max have no documented limit. */
/** @type {Record<string, Metric>} */
export const METRICS = {
  daily_summary: { description: 'steps, calories, heart rate and more per day', days: 366, path: (s, e) => `/usersummary-service/v2/dailysummaries?startDate=${s}&endDate=${e}` },
  day: { description: 'full summary of one day, incl. resting/active calories, stress, Body Battery', days: 1, path: (s) => `/usersummary-service/usersummary/daily?calendarDate=${s}` },
  sleep: { description: 'sleep phases and score per night', days: 31, path: (s, e) => `/sleep-service/sleep/dailySleepSummariesByDate?startDate=${s}&endDate=${e}` },
  hrv: { description: 'nightly heart rate variability', days: 31, path: (s, e) => `/hrv-service/hrv/daily/${s}/${e}` },
  stress: { description: 'stress per day', days: 28, path: (s, e) => `/usersummary-service/stats/stress/daily/${s}/${e}` },
  body_battery: { description: 'Body Battery per day', days: 31, path: (s, e) => `/wellness-service/wellness/bodyBattery/reports/daily?startDate=${s}&endDate=${e}` },
  steps: { description: 'steps and step goal per day', days: 28, path: (s, e) => `/usersummary-service/stats/steps/daily/${s}/${e}` },
  hydration: { description: 'water intake per day', days: 31, path: (s, e) => `/usersummary-service/stats/hydration/daily/${s}/${e}` },
  weight: { description: 'all weigh-ins', days: 364, path: (s, e) => `/weight-service/weight/all/${s}/${e}` },
  vo2max: { description: 'VO2max per day', days: 31, path: (s, e) => `/metrics-service/metrics/maxmet/daily/${s}/${e}` },
  heart_rate: { description: 'heart rate of one day', days: 1, path: (s) => `/wellness-service/wellness/dailyHeartRate?date=${s}` },
  spo2: { description: 'blood oxygen of one day', days: 1, path: (s) => `/wellness-service/wellness/daily/spo2acclimation/${s}` },
  fitness_age: { description: 'latest fitness age as of one day', days: 1, path: (s) => `/fitnessage-service/fitnessage/v2/${s}` },
  nutrition: { description: 'food log of one day', days: 1, path: (s) => `/nutrition-service/food/logs/${s}?includeMedia=false` },
};

/** @type {{ apiKey: string, value: string, expiresAt: number } | undefined} */
let token;
/** @type {Promise<string> | undefined} */
let pending;
/** @type {Map<string, { at: number, data: unknown }>} */
const cache = new Map();

/** @param {string} jwt */
function expiry(jwt) {
  try {
    const { exp } = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString());
    if (typeof exp === 'number') return exp * 1000;
  } catch {}
  return Date.now() + 60 * 60_000;
}

/** @param {string} path @param {RequestInit} init */
async function request(path, init) {
  try {
    return await fetch(HOST + path, {
      ...init,
      headers: { ...init.headers, 'user-agent': USER_AGENT },
      // Never follow a redirect with the key or token attached.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new UserError('Garmin could not be reached. Try again later.');
  }
}

/** @param {string} apiKey */
async function exchange(apiKey) {
  const res = await request(TOKEN_PATH, { method: 'POST', headers: { authorization: `ApiKey ${apiKey}` } });
  if (res.status === 401 || res.status === 403) {
    throw new UserError('Garmin rejected the API key: it has expired or was revoked. Create a new one, replace GARMIN_API_KEY in Vercel and redeploy.');
  }
  if (!res.ok) throw new UserError(`Garmin's sign-in answered with HTTP ${res.status}. Try again later.`);
  const value = (await res.text()).trim();
  if (value.split('.').length !== 3) throw new UserError("Garmin's sign-in sent an unexpected answer.");
  token = { apiKey, value, expiresAt: expiry(value) };
  return value;
}

function accessToken() {
  const apiKey = garminKey();
  if (token?.apiKey === apiKey && token.expiresAt - Date.now() > 5 * 60_000) return Promise.resolve(token.value);
  pending ??= exchange(apiKey).finally(() => (pending = undefined));
  return pending;
}

/** Drops null fields, which make up much of Garmin's answers. @param {unknown} v @returns {unknown} */
function compact(v) {
  if (Array.isArray(v)) return v.map(compact);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, compact(x)]));
  }
  return v;
}

/** @param {string} path @returns {Promise<unknown>} */
async function get(path) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;

  const send = async () => request(path, { headers: { authorization: `Bearer ${await accessToken()}`, accept: 'application/json' } });
  let res = await send();
  if (res.status === 401) {
    token = undefined;
    res = await send();
  }
  if (res.status === 429) {
    const wait = res.headers.get('retry-after');
    throw new UserError(`Garmin's rate limit is reached. Try again ${wait && /^\d+$/.test(wait) ? `in ${wait} seconds` : 'later'}.`);
  }
  if (res.status === 404) throw new UserError('Garmin has no such entry.');
  if (!res.ok) throw new UserError(`Garmin answered with HTTP ${res.status}.`);

  const text = await res.text();
  /** @type {unknown} */
  let data = null;
  try {
    if (text) data = compact(JSON.parse(text));
  } catch {
    throw new UserError('Garmin sent an unexpected answer.');
  }
  if (cache.size >= CACHE_ENTRIES) cache.delete(/** @type {string} */ (cache.keys().next().value));
  cache.set(path, { at: Date.now(), data });
  return data;
}

/** @param {string} value */
function day(value) {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new UserError(`"${value}" is not a date (YYYY-MM-DD).`);
  }
  return ms;
}

/** @param {string} name @param {string} start @param {string} [end] */
export async function metric(name, start, end = start) {
  const m = Object.hasOwn(METRICS, name) ? METRICS[name] : undefined;
  if (!m) throw new UserError(`Unknown metric. Known: ${Object.keys(METRICS).join(', ')}.`);
  const days = (day(end) - day(start)) / DAY_MS + 1;
  if (days < 1) throw new UserError('The end date is before the start date.');
  if (days > m.days) throw new UserError(`${name} covers at most ${m.days} day(s) per call.`);
  return get(m.path(start, end));
}

/** @param {{ start?: string, end?: string, type?: string, search?: string, limit?: number, offset?: number }} q */
export async function activities({ start, end, type, search, limit = 20, offset = 0 }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new UserError('limit must be 1 to 100.');
  if (!Number.isInteger(offset) || offset < 0) throw new UserError('offset must be 0 or more.');
  const params = new URLSearchParams({ start: String(offset), limit: String(limit) });
  if (start) day(start), params.set('startDate', start);
  if (end) day(end), params.set('endDate', end);
  if (type) params.set('activityType', type);
  if (search) params.set('search', search);
  return get(`/activitylist-service/activities/search/activities?${params}`);
}

/** @param {string} id */
export async function activity(id) {
  if (!/^\d{1,19}$/.test(id)) throw new UserError('The activity ID must be a number.');
  return get(`/activity-service/activity/${id}`);
}

export async function settings() {
  return get('/userprofile-service/userprofile/settings');
}

/** For tests. */
export function resetGarmin() {
  token = undefined;
  cache.clear();
}
