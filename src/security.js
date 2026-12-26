// Security: per-source rate limiting, digits-only CAPTCHA, image magic bytes,
// CSRF tokens. All state lives in the DB (survives restarts).
import { randomBytes, randomInt, createHash, createHmac } from 'node:crypto';
import { randomId, hashCode, verifyCode, config } from './util.js';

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

// ---- registration rate limit (26 Dec 2026, reel 3 — load test) ----
// /api/register never recorded a security event, so a flood of VALID
// registrations from one source passed with no CAPTCHA and no block:
// 100 concurrent sign-ups all succeeded in the load test. Count
// SUCCESSFUL registrations per source per hour; at >= 10 the source is
// refused with 429 TOO_MANY_ATTEMPTS. The 'register' event is recorded
// after each successful registration (see the register handler in
// src/api.js). This kind is separate from 'auth_fail', so it never
// interferes with the login CAPTCHA / block counters.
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

// ---- digits-only CAPTCHA (server-generated, no external service) ----
// DB-backed (captchas table): challenges survive a server restart, unlike
// the previous in-memory Map. Only a salted hash of the answer is stored;
// the answer itself never leaves the server in any form.
// 21 Dec 2026 (note #3): the challenge used to be arithmetic ("7 + 5 = ?")
// rendered with '+', '-' and '=' glyphs the owner could not read (plus /
// minus signs are not on his keyboard). It is now a plain 5-digit string
// rendered with digit glyphs only — nothing but 0-9 to type.
// NOTE: the question text is deliberately NOT returned: the previous code
// returned `question: "7 + 5 = ?"` in the JSON, so any script could read the
// question and compute the answer. The client shows the SVG image only.
// 3x5 pixel glyphs for the CAPTCHA digits. Each glyph is drawn as
// jittered hand-written strokes (horizontal + vertical runs), NEVER as
// <text>: the previous SVG rendered the question as a real <text> element,
// so a bot could base64-decode the image and read the question trivially.
// Strokes + per-glyph rotation + noise lines mean a bot needs real OCR;
// a human still reads the digits easily. (Completes p67-05, 20 Dec 2026.)
const CAPTCHA_GLYPHS = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
};
function captchaGlyphStrokes(ch, ox, oy, cell) {
  const g = CAPTCHA_GLYPHS[ch];
  if (!g) return [];
  const j = () => (randomInt(0, 21) - 10) / 10; // ±1.0px jitter
  const lines = [];
  const line = (x1, y1, x2, y2, w = 2.4, col = '#111') =>
    `<line x1="${(x1 + j()).toFixed(1)}" y1="${(y1 + j()).toFixed(1)}" x2="${(x2 + j()).toFixed(1)}" y2="${(y2 + j()).toFixed(1)}" stroke="${col}" stroke-width="${w}" stroke-linecap="round"/>`;
  for (let r = 0; r < 5; r++) {
    let c = 0;
    while (c < 3) {
      if (g[r][c] === '1') {
        let e = c;
        while (e + 1 < 3 && g[r][e + 1] === '1') e++;
        const y = oy + r * cell + cell / 2;
        lines.push(line(ox + c * cell, y, ox + (e + 1) * cell, y));
        c = e + 1;
      } else c++;
    }
  }
  for (let c = 0; c < 3; c++) {
    let r = 0;
    while (r < 5) {
      if (g[r][c] === '1') {
        let e = r;
        while (e + 1 < 5 && g[e + 1][c] === '1') e++;
        const x = ox + c * cell + cell / 2;
        lines.push(line(x, oy + r * cell, x, oy + (e + 1) * cell));
        r = e + 1;
      } else r++;
    }
  }
  return lines;
}
export function makeCaptcha(db, source) {
  // 21 Dec 2026 (note #3): digits only — a 5-digit string, answer = the
  // string itself. No arithmetic, no '+', '-' or '=' glyphs anywhere in
  // the rendered image (the owner could not read or type them).
  const digits = String(randomInt(10000, 100000));
  const answer = digits;
  const id = randomBytes(8).toString('hex');
  // Only the newest live challenge for this source works; retire earlier ones.
  db.prepare("UPDATE captchas SET used=1 WHERE source=? AND used=0 AND expires_at>?").run(source, Date.now());
  db.prepare('DELETE FROM captchas WHERE expires_at<?').run(Date.now() - 24 * 3600 * 1000);
  db.prepare('INSERT INTO captchas (id, source, answer_hash, attempts, used, expires_at, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, source, hashCode(String(answer)), 0, 0, Date.now() + 10 * 60 * 1000, Date.now());
  // Render the 5 digits as jittered strokes — no <text> anywhere, so the
  // answer cannot be read out of the SVG markup. Each glyph is rotated a
  // few degrees and shifted; 3 light noise strokes cross the canvas.
  const expr = digits;
  const cell = 4.6, gw = 3 * cell, gap = 7;
  const totalW = expr.length * gw + (expr.length - 1) * gap;
  const x0 = (160 - totalW) / 2, y0 = 11;
  const parts = ['<rect width="160" height="48" fill="#f8f8f8"/>'];
  for (let i = 0; i < 3; i++) {
    const x1 = randomInt(0, 160), y1 = randomInt(0, 48), x2 = randomInt(0, 160), y2 = randomInt(0, 48);
    parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#ddd" stroke-width="1"/>`);
  }
  [...expr].forEach((ch, i) => {
    const ox = x0 + i * (gw + gap);
    const rot = randomInt(-6, 7);
    const cx = ox + gw / 2, cy = y0 + 2.5 * cell;
    parts.push(`<g transform="rotate(${rot} ${cx.toFixed(1)} ${cy.toFixed(1)})">` + captchaGlyphStrokes(ch, ox, y0, cell).join('') + '</g>');
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="48">${parts.join('')}</svg>`;
  return { id, image: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') };
}
export function verifyCaptcha(db, id, value, source) {
  if (!id || value === undefined || value === null || value === '') return false;
  const c = db.prepare('SELECT * FROM captchas WHERE id=? AND source=? AND used=0').get(id, source);
  if (!c) return false;
  if (Date.now() > c.expires_at || c.attempts >= 3) {
    db.prepare('UPDATE captchas SET used=1 WHERE id=?').run(id);
    return false;
  }
  if (!verifyCode(String(value), c.answer_hash)) {
    const attempts = c.attempts + 1;
    db.prepare('UPDATE captchas SET attempts=?, used=? WHERE id=?').run(attempts, attempts >= 3 ? 1 : 0, id);
    return false;
  }
  db.prepare('UPDATE captchas SET used=1 WHERE id=?').run(id); // single-use
  return true;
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
