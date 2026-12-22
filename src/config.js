import { scryptSync } from 'node:crypto';

/** An error whose message is safe to show to the user. */
export class UserError extends Error {}

const MIN_PASSWORD = 16;

export function garminKey() {
  const key = process.env.GARMIN_API_KEY?.trim();
  if (!key) throw new UserError('GARMIN_API_KEY is not set in Vercel.');
  return key;
}

export function loginPassword() {
  const password = process.env.LOGIN_PASSWORD?.trim() ?? '';
  if (password.length < MIN_PASSWORD) {
    throw new UserError(`LOGIN_PASSWORD must be set in Vercel and have at least ${MIN_PASSWORD} characters.`);
  }
  return password;
}

/** @type {{ password: string, key: Buffer } | undefined} */
let cached;

/** Derived from the password, so changing the password signs every app out. */
export function signingKey() {
  const password = loginPassword();
  if (cached?.password !== password) {
    cached = { password, key: scryptSync(password, 'garmin-mcp-vercel/v1', 32) };
  }
  return cached.key;
}

export function extraRedirectUris() {
  return (process.env.ALLOWED_REDIRECT_URIS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}
