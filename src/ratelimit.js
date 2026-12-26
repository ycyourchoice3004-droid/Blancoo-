// Rate limiting — per-source fixed windows, in-memory, zero dependencies.
//
// A single bot must not be able to flood the server (this is the P4
// dual-IP rate-limit test: two different IPs get independent budgets).
// Buckets:
//   - general: 120 req/min per key (default; RATE_LIMIT_GENERAL_PER_MIN)
//   - auth:     20 req/min per key (default; RATE_LIMIT_AUTH_PER_MIN) —
//     login / register / password-reset / Google start+callback. The
//     brute-force control stays the existing 5-fail source block +
//     CAPTCHA in src/security.js; this bucket is the anti-flood layer.
//     20 (not 10): the existing test-suite makes up to ~14 auth calls
//     from one source inside a minute (test/closure-1.mjs), so 10
//     would break legitimate test traffic.
//   - order:    30 order-creates/min per key (RATE_LIMIT_ORDER_PER_MIN).
//
// Key: a request carrying a VALID session cookie gets its own bucket
// (SHA-256 of the token — never the raw token), so many users behind
// one NAT / mobile egress IP do not share one budget. A request with
// no cookie — or a forged one, which fails the HMAC check — is keyed
// by source IP. The key is only the bucket label: the request still
// has to pass authentication to do anything useful.
//
// In-memory = per-process. Railway runs one instance, so one process
// is the whole server; if the deployment ever scales to two instances
// the budgets become per-instance and a shared store (Redis / the
// SQLite DB) would be needed. The window is fixed (not sliding):
// simple, predictable, and enough for flood protection.
import { createHash } from 'node:crypto';
import { config, verifyTokenSignature } from './util.js';

export function createRateLimiter({ windowMs, max }) {
  const buckets = new Map(); // key -> { count, resetAt }
  function check(key) {
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || now >= b.resetAt) {
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(key, b);
    }
    // Lazy sweep: a bot rotating source IPs must not grow this Map
    // without bound. Only swept when it gets large, so the common
    // path stays a single Map lookup.
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) if (now >= v.resetAt) buckets.delete(k);
    }
    if (b.count >= max) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) };
    }
    b.count++;
    return { allowed: true, retryAfterSec: 0, remaining: max - b.count };
  }
  function reset() { buckets.clear(); }
  return { check, reset, size: () => buckets.size };
}

export const generalLimiter = createRateLimiter({ windowMs: config.rateLimitWindowMs, max: config.rateLimitGeneral });
export const authLimiter = createRateLimiter({ windowMs: config.rateLimitWindowMs, max: config.rateLimitAuth });
export const orderLimiter = createRateLimiter({ windowMs: config.rateLimitWindowMs, max: config.rateLimitOrderCreate });

export function rateLimitKey(req, source) {
  const cookie = (req.headers.cookie || '')
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith('blancoo_session='));
  const token = cookie ? cookie.slice('blancoo_session='.length) : '';
  // Only a cryptographically valid token earns its own bucket; anything
  // else falls back to the source IP, so rotating random cookies cannot
  // mint fresh budgets.
  if (token && verifyTokenSignature(token)) {
    return 'sess:' + createHash('sha256').update(token).digest('hex').slice(0, 16);
  }
  return 'ip:' + source;
}
