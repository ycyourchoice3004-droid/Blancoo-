// Google sign-in (idea #32, 22 Dec 2026) — server-side OAuth2 code flow.
// No new dependencies: node:crypto + global fetch only. The client secret
// never leaves the server; the browser only ever sees the authorization
// URL and the one-time login code. The id_token is NEVER trusted
// unverified: its RS256 signature is checked against Google's JWKS, plus
// issuer, audience and expiry — a forged or tampered token fails here.
//
// Circuit breaker (26 Dec 2026): the two Google fetches (token exchange
// + JWKS) go through the `google` breaker — after 5 consecutive
// TRANSPORT failures it fails fast for 60 s and the OAuth callback
// redirects with google_failed. A token that fails SIGNATURE
// verification is a bad token, not a dead Google, so it never trips
// the breaker (only the fetch itself is wrapped).
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { config } from './util.js';
import { breakers } from './breaker.js';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export function googleEnabled() {
  return Boolean(config.googleClientId && config.googleClientSecret);
}

// The redirect URI registered on the Google OAuth client. It MUST match
// exactly what is registered in Google Cloud Console, or Google refuses
// the exchange. In production config.baseUrl is the Railway URL, so this
// is https://blancoo-production.up.railway.app/api/auth/google/callback.
export function googleRedirectUri() {
  return config.baseUrl.replace(/\/$/, '') + '/api/auth/google/callback';
}

export function googleAuthUrl(state) {
  const u = new URL(GOOGLE_AUTH_URL);
  u.searchParams.set('client_id', config.googleClientId);
  u.searchParams.set('redirect_uri', googleRedirectUri());
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('state', state);
  // prompt=select_account: he picks the Google account he used when he
  // created the Blancoo account, instead of silently reusing a signed-in
  // Google session that may be the wrong account.
  u.searchParams.set('prompt', 'select_account');
  return u.toString();
}

// Injectable fetch: tests stub Google's token + JWKS endpoints so no real
// Google call is ever made in tests (see test/google-signin-server.mjs).
let fetchImpl = (...args) => fetch(...args);
export function __setGoogleFetch(fn) { fetchImpl = fn; }
export function __resetGoogleFetch() { fetchImpl = (...args) => fetch(...args); }

// Exchange the authorization code for tokens, server-side (the secret is
// sent here, never to the browser). Returns the raw id_token string.
export async function exchangeGoogleCode(code) {
  const body = new URLSearchParams({
    code,
    client_id: config.googleClientId,
    client_secret: config.googleClientSecret,
    redirect_uri: googleRedirectUri(),
    grant_type: 'authorization_code',
  });
  const res = await breakers.google.call(() => fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  }));
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id_token) throw new Error('GOOGLE_TOKEN_EXCHANGE_FAILED');
  return data.id_token;
}

let jwksCache = null;
let jwksCacheAt = 0;
export function __resetGoogleJwksCache() { jwksCache = null; jwksCacheAt = 0; }

// Verify the id_token and return the lowercased, verified email.
// Throws on: malformed token, wrong alg, unknown key, bad signature,
// wrong issuer, wrong audience (not our client ID), expired token,
// unverified email, or missing email.
export async function verifyGoogleIdToken(idToken) {
  const parts = String(idToken).split('.');
  if (parts.length !== 3) throw new Error('GOOGLE_BAD_ID_TOKEN');
  const [headerB64, payloadB64, sigB64] = parts;
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch { throw new Error('GOOGLE_BAD_ID_TOKEN'); }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('GOOGLE_BAD_ID_TOKEN');
  if (!jwksCache || Date.now() - jwksCacheAt > 3600 * 1000) {
    const res = await breakers.google.call(() => fetchImpl(GOOGLE_JWKS_URL));
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(data.keys)) throw new Error('GOOGLE_JWKS_FAILED');
    jwksCache = data.keys;
    jwksCacheAt = Date.now();
  }
  const jwk = jwksCache.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('GOOGLE_UNKNOWN_KEY');
  const key = createPublicKey({ key: jwk, format: 'jwk' });
  const ok = cryptoVerify(
    'sha256',
    Buffer.from(`${headerB64}.${payloadB64}`),
    key,
    Buffer.from(sigB64, 'base64url'),
  );
  if (!ok) throw new Error('GOOGLE_BAD_SIGNATURE');
  if (!GOOGLE_ISSUERS.includes(payload.iss)) throw new Error('GOOGLE_BAD_ISSUER');
  if (payload.aud !== config.googleClientId) throw new Error('GOOGLE_BAD_AUDIENCE');
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) throw new Error('GOOGLE_TOKEN_EXPIRED');
  if (payload.email_verified !== true) throw new Error('GOOGLE_EMAIL_NOT_VERIFIED');
  if (typeof payload.email !== 'string' || !payload.email.includes('@')) throw new Error('GOOGLE_NO_EMAIL');
  return payload.email.toLowerCase();
}
