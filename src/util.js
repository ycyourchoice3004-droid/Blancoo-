// Shared helpers: config, hashing, tokens, validation, geo, codes.
import { randomBytes, scryptSync, timingSafeEqual, createHash, createHmac } from 'node:crypto';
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
};

// ---- password hashing: scrypt (Node built-in, stronger than SHA-256 x N) ----
// Stored format: scrypt$<salt-hex>$<hash-hex>
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = stored.split('$');
    if (scheme !== 'scrypt') return false; // legacy Hub v1/v2 hashes are NOT accepted: fresh start
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, salt, 64);
    return timingSafeEqual(actual, expected);
  } catch { return false; }
}

// ---- 6-digit numeric codes (password reset / 2FA), stored only as hashes ----
export function makeCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}
// ---- 4-digit delivery-proof code (given to the customer, typed by the courier) ----
export function makeDeliveryCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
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
export const ORAN_COMMUNES = ['Oran', 'Bir El Djir', 'Es Senia', 'Sidi Chami', 'Ain Turk', 'Karma', 'Gdyel', 'Hassi Bounif'];
// Rough bounding box of Oran wilaya — GPS outside it is rejected (Oran only)
export const ORAN_BBOX = { latMin: 35.55, latMax: 35.85, lngMin: -0.85, lngMax: -0.35 };
export function inOran(lat, lng) {
  return isNum(lat) && isNum(lng) && lat >= ORAN_BBOX.latMin && lat <= ORAN_BBOX.latMax
    && lng >= ORAN_BBOX.lngMin && lng <= ORAN_BBOX.lngMax;
}

// ---- pricing: 55 DZD/km, minimum 250 DZD, rounded to the nearest dinar ----
export const PRICE_PER_KM = 55;
export const MIN_DELIVERY = 250;
export function deliveryPrice(distanceKm) {
  return Math.max(MIN_DELIVERY, Math.round(distanceKm * PRICE_PER_KM));
}
