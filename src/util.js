// Shared helpers: config, hashing, tokens, validation, geo, codes.
import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// ---- tiny .env loader (no dependency) ----
export function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

export const config = {
  port: Number(process.env.PORT || 3000),
  dbPath: process.env.DB_PATH || './data/blancoo.db',
  uploadDir: process.env.UPLOAD_DIR || './data/uploads',
  backupDir: process.env.BACKUP_DIR || './data/backups',
  sessionSecret: process.env.SESSION_SECRET || 'change-me-to-a-long-random-secret',
  admin2fa: (process.env.ADMIN_2FA ?? 'true') !== 'false',
  mailDriver: process.env.MAIL_DRIVER || 'log',
  resendApiKey: process.env.RESEND_API_KEY || '',
  mailFrom: process.env.MAIL_FROM || 'Blancoo <no-reply@blancoo.xyz>',
  baseUrl: process.env.BASE_URL || 'http://localhost:3000',
  trustProxy: process.env.TRUST_PROXY === '1', // only honour X-Forwarded-For behind a known trusted proxy
  // CARTO basemap key (free, request at https://carto.com/basemaps/apikey).
  // When set, maps use CARTO Positron tiles; when unset, they fall back to
  // OpenStreetMap tiles. The key is a public client-side basemap key — it
  // is served to the browser inside the tile URL, never treated as a secret.
  cartoApiKey: process.env.CARTO_API_KEY || '',
  // Telegram admin notifications (note #21): a bot token from @BotFather
  // and the admin's chat id. When either is unset, Telegram alerts are
  // skipped (logged) — email + in-app notifications still fire.
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramAdminChatId: process.env.TELEGRAM_ADMIN_CHAT_ID || '',
  // Google sign-in (idea #32, 22 Dec 2026): OAuth client ID + secret for
  // the Web-application client whose authorized redirect URI is
  // <baseUrl>/api/auth/google/callback. When either is unset, Google
  // sign-in is disabled (GET /api/auth/google/enabled → false) and the
  // login screens show no Google button. The secret never leaves the
  // server and is never printed anywhere.
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  // ---- systems concepts (26 Dec 2026): rate limiting, caching, queue ----
  // Rate limiting (see src/ratelimit.js). Railway runs behind a proxy,
  // so TRUST_PROXY=1 must be set there or every request shares one
  // source IP and one budget. Auth is 20/min (not 10): the test suite
  // makes up to ~14 auth calls from one source inside a minute
  // (test/closure-1.mjs), so 10 would break legitimate traffic; the
  // brute-force control stays the 5-fail source block + CAPTCHA.
  rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60000),
  rateLimitGeneral: Number(process.env.RATE_LIMIT_GENERAL_PER_MIN || 120),
  rateLimitAuth: Number(process.env.RATE_LIMIT_AUTH_PER_MIN || 20),
  rateLimitOrderCreate: Number(process.env.RATE_LIMIT_ORDER_PER_MIN || 30),
  // No-key double-submit fallback (see src/api.js order create): the same
  // shop re-sending the same order inside this window replays the original.
  duplicateOrderWindowMs: Number(process.env.DUPLICATE_ORDER_WINDOW_MS || 60000),
  // Background queue (see src/queue.js): jobs in flight at once, and
  // retries per job before it is dead-lettered.
  queueConcurrency: Number(process.env.QUEUE_CONCURRENCY || 2),
  queueMaxRetries: Number(process.env.QUEUE_MAX_RETRIES || 3),
};

// ---- password hashing: scrypt (Node built-in, stronger than SHA-256 x N) ----
// Stored format: scrypt$<salt-hex>$<hash-hex>
// Migrated Hub accounts use hubv2$<salt>$<hash-hex> / hubv1$<salt>$<hash-hex>
// (see verifyPassword below). They are re-hashed to scrypt on first login.
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = stored.split('$');
    if (scheme === 'hubv2' || scheme === 'hubv1') return verifyHubPassword(password, saltHex, hashHex, scheme);
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, salt, 64);
    return timingSafeEqual(actual, expected);
  } catch { return false; }
}

// Hub password format (VERIFIED against Hub actions.ts hashPassword, L84-99):
//   value_0 = "<salt>:<password>"
//   value_{n+1} = hex( SHA-256( value_n ) ), repeated 20,000x (v2 salt,
//   "v2:<uuid>") or 2,000x (v1 salt, plain uuid). The stored hash is the
//   final hex string. The Hub stores hash + salt in SEPARATE columns
//   (users.password_hash, users.salt); on Railway both travel in the one
//   password_hash string as "hubv2$<salt>$<hash>".
// WARNING: Hub backup JSON strips password hashes AND salts by design, so
// a Hub backup CANNOT carry logins. Migrating passwords needs a read of
// the live Hub database (users.password_hash + users.salt), never a backup.
export function verifyHubPassword(password, salt, expectedHex, scheme) {
  try {
    const iterations = scheme === 'hubv2' ? 20000 : 2000;
    let value = `${salt}:${password}`;
    for (let i = 0; i < iterations; i++) {
      value = createHash('sha256').update(value, 'utf8').digest('hex');
    }
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = Buffer.from(value, 'hex');
    return expected.length === actual.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}
export function isHubPasswordHash(stored) {
  return typeof stored === 'string' && (stored.startsWith('hubv2$') || stored.startsWith('hubv1$'));
}

// ---- 6-digit numeric codes (password reset / 2FA), stored only as hashes ----
export function makeCode() {
  // Cryptographically secure RNG: Math.random() is predictable and must
  // never generate security codes (2FA / password reset).
  return String(randomInt(100000, 1000000));
}
// ---- 4-digit delivery-proof code (given to the customer, typed by the courier) ----
export function makeDeliveryCode() {
  return String(randomInt(1000, 10000));
}
export function hashCode(code, salt = randomBytes(8).toString('hex')) {
  const h = createHash('sha256').update(salt + ':' + code).digest('hex');
  return `${salt}$${h}`;
}
export function verifyCode(code, stored) {
  try {
    const [salt, h] = stored.split('$');
    const actual = createHash('sha256').update(salt + ':' + code).digest('hex');
    return timingSafeEqual(Buffer.from(actual), Buffer.from(h));
  } catch { return false; }
}

// ---- session tokens: random + HMAC signature, stored hashed in DB ----
export function makeToken() {
  const raw = randomBytes(32).toString('hex');
  const sig = createHmac('sha256', config.sessionSecret).update(raw).digest('hex').slice(0, 16);
  return `${raw}.${sig}`;
}
export function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}
// Verify the HMAC signature embedded in a session token (raw.sig).
// getSession() MUST call this before trusting the token: previously the
// signature was computed at login but never checked, so any 64-hex string
// with any suffix passed the format check and reached the DB lookup.
export function verifyTokenSignature(token) {
  try {
    const [raw, sig] = String(token).split('.');
    if (!raw || !sig || !/^[0-9a-f]{64}$/.test(raw) || !/^[0-9a-f]{16}$/.test(sig)) return false;
    const expected = createHmac('sha256', config.sessionSecret).update(raw).digest('hex').slice(0, 16);
    return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch { return false; }
}
export function randomId(prefix = '') {
  return prefix + randomBytes(12).toString('hex');
}

// ---- geo: haversine distance in km ----
export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ---- validation helpers ----
export function isEmail(s) { return typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s); }
export function isPhone(s) { return typeof s === 'string' && /^\+?[0-9\s\-()]{6,20}$/.test(s); }
export function cleanStr(s, max = 200) {
  if (typeof s !== 'string') return '';
  return s.trim().slice(0, max);
}
export function isNum(n) { return typeof n === 'number' && Number.isFinite(n); }
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---- Oran communes (launch scope: Oran only) ----
// 21 Dec 2026 (note #23): ALL 26 communes of Oran wilaya (9 daïras).
// Values MUST match the merchant adapter's COMMUNE_KEY_TO_RAILWAY values
// exactly (blancoo-merchant/blancoo-adapter.js) — the apps send those
// names, the server validates against this list. Old list had only 8.
export const ORAN_COMMUNES = [
  // Daïra Oran
  'Oran',
  // Daïra Bir El Djir
  'Bir El Djir', 'Hassi Ben Okba', 'Hassi Bounif',
  // Daïra Es Sénia
  'Es Senia', 'Karma', 'Sidi Chami',
  // Daïra Aïn El Turk
  'Ain Turk', 'El Ancor', 'Mers El Kebir', 'Bousfer',
  // Daïra Gdyel
  'Gdyel', 'Ben Freha', 'Hassi Mefsoukh',
  // Daïra Arzew
  'Arzew', 'Sidi Ben Yebka',
  // Daïra Bethioua
  'Ain Bia', 'Bethioua', 'Marsa El Hadjadj',
  // Daïra Boutlélis
  'Ain El Kerma', 'Boutlelis', 'Misserghin',
  // Daïra Oued Tlélat
  'Boufatis', 'El Braya', 'Oued Tlelat', 'Tafraoui',
];
// Commune -> daïra (same 26, wilaya 31). Served by GET /api/communes.
export const ORAN_COMMUNE_DAIRA = {
  'Oran': 'Oran',
  'Bir El Djir': 'Bir El Djir', 'Hassi Ben Okba': 'Bir El Djir', 'Hassi Bounif': 'Bir El Djir',
  'Es Senia': 'Es Sénia', 'Karma': 'Es Sénia', 'Sidi Chami': 'Es Sénia',
  'Ain Turk': 'Aïn El Turk', 'El Ancor': 'Aïn El Turk', 'Mers El Kebir': 'Aïn El Turk', 'Bousfer': 'Aïn El Turk',
  'Gdyel': 'Gdyel', 'Ben Freha': 'Gdyel', 'Hassi Mefsoukh': 'Gdyel',
  'Arzew': 'Arzew', 'Sidi Ben Yebka': 'Arzew',
  'Ain Bia': 'Bethioua', 'Bethioua': 'Bethioua', 'Marsa El Hadjadj': 'Bethioua',
  'Ain El Kerma': 'Boutlélis', 'Boutlelis': 'Boutlélis', 'Misserghin': 'Boutlélis',
  'Boufatis': 'Oued Tlélat', 'El Braya': 'Oued Tlélat', 'Oued Tlelat': 'Oued Tlélat', 'Tafraoui': 'Oued Tlélat',
};
// Rough bounding box of Oran wilaya — GPS outside it is rejected (Oran only).
// Phase 2, Step 5 (28 Dec 2026): the old box (35.55–35.85, -0.85–-0.35)
// did NOT cover the wilaya — the true extent is 35.3335–35.9094 /
// -1.1396–-0.1137, so 11 communes fell outside it by centroid and
// their customers were wrongly rejected with GPS_OUT_OF_ORAN. The box
// is widened to the true extent (small margin) and stays only as a
// cheap far-away pre-filter; the real boundary is the commune
// polygons (see the zone eligibility check in src/api.js).
export const ORAN_BBOX = { latMin: 35.33, latMax: 35.91, lngMin: -1.14, lngMax: -0.11 };
export function inOran(lat, lng) {
  return isNum(lat) && isNum(lng) && lat >= ORAN_BBOX.latMin && lat <= ORAN_BBOX.latMax
    && lng >= ORAN_BBOX.lngMin && lng <= ORAN_BBOX.lngMax;
}

// ---- pricing: 55 DZD/km, minimum 250 DZD, rounded to the nearest dinar ----
// PHASE 13 A11 (20 Dec 2026): the price is computed from the DISPLAYED
// distance (0.1 km). The order response shows distance_km rounded to
// 0.1 km, so a price computed from the full-precision distance could
// differ by up to 3 DZD from the price a reader recomputes from the
// displayed distance (4.560 km shown as 4.6: 251 vs 253 DZD). 55 DZD/km
// and the 250 DZD minimum are unchanged — only the distance input is
// quantized to the precision the customer actually sees, so the displayed
// distance always reproduces the charged fee exactly.
export const PRICE_PER_KM = 55;
export const MIN_DELIVERY = 250;
export function deliveryPrice(distanceKm, perKm = PRICE_PER_KM, minFee = MIN_DELIVERY) {
  const displayedKm = Math.round(distanceKm * 10) / 10;
  return Math.max(minFee, Math.round(displayedKm * perKm));
}
