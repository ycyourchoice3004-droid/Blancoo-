// Security: per-source rate limiting, arithmetic CAPTCHA, image magic bytes,
// CSRF tokens. All state lives in the DB (survives restarts).
import { randomBytes, createHash } from 'node:crypto';
import { randomId } from './util.js';

const FAIL_WINDOW_MS = 15 * 60 * 1000;   // 15 minutes
const SOURCE_BLOCK_AFTER = 5;            // 5 failed auth attempts from one source -> block 15 min
const CAPTCHA_AFTER = 3;                 // 3 failed attempts -> CAPTCHA required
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

export function captchaRequired(db, source) {
  return recentFails(db, source) >= CAPTCHA_AFTER;
}

export function accountSpacingOk(db, account) {
  const row = db.prepare(
    "SELECT MAX(at) AS last FROM security_events WHERE kind='auth_fail' AND account=? AND at>=?"
  ).get(account, Date.now() - ACCOUNT_SPACING_MS);
  return !row?.last;
}

// ---- arithmetic CAPTCHA (server-generated, no external service) ----
// Stored in-memory only (short-lived, keyed by id); answer never leaves the server.
const captchas = new Map(); // id -> {answer, expires}
export function makeCaptcha() {
  const a = 2 + Math.floor(Math.random() * 8);
  const b = 2 + Math.floor(Math.random() * 8);
  const op = Math.random() < 0.5 ? '+' : '-';
  const answer = op === '+' ? a + b : a - b;
  const id = randomBytes(8).toString('hex');
  captchas.set(id, { answer, expires: Date.now() + 10 * 60 * 1000 });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="48"><rect width="160" height="48" fill="#f8f8f8"/><text x="80" y="31" font-size="22" font-family="sans-serif" text-anchor="middle" fill="#111">${a} ${op} ${b} = ?</text></svg>`;
  return { id, image: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'), question: `${a} ${op} ${b} = ?` };
}
export function verifyCaptcha(id, value) {
  const c = captchas.get(id);
  if (!c) return false;
  captchas.delete(id);
  if (Date.now() > c.expires) return false;
  return Number(value) === c.answer;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of captchas) if (v.expires < now) captchas.delete(k);
}, 60 * 1000).unref();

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
export function makeCsrfToken(sessionId) {
  return createHash('sha256').update(sessionId + ':csrf').digest('hex').slice(0, 32);
}

// ---- error-log flood cap ----
export function errorLogAllowed(db) {
  const since = Date.now() - 60 * 60 * 1000;
  const c = db.prepare('SELECT COUNT(*) AS c FROM error_logs WHERE at>=?').get(since).c;
  return c < ERROR_LOG_CAP_PER_HOUR;
}
