// Security: per-source rate limiting, image magic bytes,
// CSRF tokens. All state lives in the DB (survives restarts).
import { createHmac } from 'node:crypto';
import { randomId, config } from './util.js';

const FAIL_WINDOW_MS = 15 * 60 * 1000;   // 15 minutes
const SOURCE_BLOCK_AFTER = 5;            // 5 failed auth attempts from one source -> block 15 min
const ACCOUNT_SPACING_MS = 5 * 1000;     // 5s between attempts on the same account
const ERROR_LOG_CAP_PER_HOUR = 100;

export function recordSecurityEvent(db, source, kind, account = '') {
  db.prepare('INSERT INTO security_events (id, source, kind, account, at) VALUES (?,?,?,?,?)')
    .run(randomId('s_'), source, kind, account, Date.now());
}

function recentFails(db, source, account = null) {
  const since = Date.now() - FAIL_WINDOW_MS;
  if (account) {
    return db.prepare(
      "SELECT COUNT(*) AS c FROM security_events WHERE source=? AND kind='auth_fail' AND account=? AND at>=?"
    ).get(source, account, since).c;
  }
  return db.prepare(
    "SELECT COUNT(*) AS c FROM security_events WHERE source=? AND kind='auth_fail' AND at>=?"
  ).get(source, since).c;
}

export function sourceBlocked(db, source) {
  return recentFails(db, source) >= SOURCE_BLOCK_AFTER;
}

export function accountSpacingOk(db, account) {
  const row = db.prepare(
    "SELECT MAX(at) AS last FROM security_events WHERE kind='auth_fail' AND account=? AND at>=?"
  ).get(account, Date.now() - ACCOUNT_SPACING_MS);
  return !row?.last;
}

// ---- registration rate limit (26 Dec 2026, reel 3 — load test) ----
// /api/register never recorded a security event, so a flood of VALID
// registrations from one source passed with no block:
// 100 concurrent sign-ups all succeeded in the load test. Count
// SUCCESSFUL registrations per source per hour; at >= 10 the source is
// refused with 429 TOO_MANY_ATTEMPTS. The 'register' event is recorded
// after each successful registration (see the register handler in
// src/api.js). This kind is separate from 'auth_fail', so it never
// interferes with the login block counters.
// The cap is env-overridable for the test suite (npm test exports a high
// cap: the suite registers >10 accounts from localhost in a single run);
// production default is 10.
const REGISTER_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const REGISTER_CAP_PER_HOUR = Math.max(1, Number(process.env.REGISTER_CAP_PER_HOUR || 10) || 10);

export function registerAllowed(db, source) {
  const since = Date.now() - REGISTER_WINDOW_MS;
  const c = db.prepare(
    "SELECT COUNT(*) AS c FROM security_events WHERE source=? AND kind='register' AND at>=?"
  ).get(source, since).c;
  return c < REGISTER_CAP_PER_HOUR;
}

// ---- image magic bytes: JPEG / PNG / WebP only (rejects selfie.jpg.php etc.) ----
export function imageBytesOk(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg'; // JPEG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png'; // PNG
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return false;
}
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB (reel rule)

// ---- CSRF: double-submit token bound to the session ----
// PHASE 3 (20 Dec 2026): the token used to be a bare SHA-256 of the
// session id — deterministic and keyed by nothing. It is now an HMAC
// keyed by SESSION_SECRET, so a token cannot be forged from a leaked or
// guessed session id alone. Tokens are re-issued by /api/me on every
// page load, so no live session is broken by the change.
export function makeCsrfToken(sessionId) {
  return createHmac('sha256', config.sessionSecret).update(sessionId + ':csrf').digest('hex').slice(0, 32);
}

// ---- error-log flood cap ----
export function errorLogAllowed(db) {
  const since = Date.now() - 60 * 60 * 1000;
  const c = db.prepare('SELECT COUNT(*) AS c FROM error_logs WHERE at>=?').get(since).c;
  return c < ERROR_LOG_CAP_PER_HOUR;
}
