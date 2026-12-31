// Blancoo CLOSURE 1 — F7 delivery-code hash, A6 session rotation,
// A7 email verification, referral once-per-user.
// Run: node test/closure-1.mjs  (from a SCRATCH copy of the repo, never prod)
// Port 3472. Exits non-zero on ANY failed check.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-closure1-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3472;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'closure1-test-secret-that-is-long-enough';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
fs.rmSync('./data/outbox', { recursive: true, force: true });
// NOTE: src/util.js reads process.env into `config` at import time, and
// static imports run before this module body — so util must be imported
// DYNAMICALLY, after the env above, or the server would boot on the
// default port/DB. Same trap as the other suites (they never import util
// statically).
const { verifyCode, hashCode, hashPassword } = await import('../src/util.js');

const BASE = `http://localhost:${PORT}`;
let failures = 0;
let passes = 0;
function check(name, cond, extra = '') {
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');

function openTestDb(p) { return new DatabaseSync(p); }
function dbGet(sql, ...args) { const db = openTestDb(DB); try { return db.prepare(sql).get(...args); } finally { db.close(); } }
function dbAll(sql, ...args) { const db = openTestDb(DB); try { return db.prepare(sql).all(...args); } finally { db.close(); } }
function dbRun(sql, ...args) { const db = openTestDb(DB); try { return db.prepare(sql).run(...args); } finally { db.close(); } }

// tiny cookie jar
const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, forwardedFor = null, rawCookie = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  const jar = jars.get(role);
  if (rawCookie) headers.Cookie = rawCookie;
  else if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  const res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  const data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const h2 = {};
    if (forwardedFor) h2['X-Forwarded-For'] = forwardedFor;
    const c = await (await fetch(BASE + '/api/captcha', { headers: h2 })).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, forwardedFor });
  }
  return { status: res.status, data, setCookie };
}
function solveCaptcha(id) {
  const db = new DatabaseSync(DB, { readOnly: true });
  const row = db.prepare('SELECT answer_hash FROM captchas WHERE id=?').get(id);
  db.close();
  if (!row) throw new Error('captcha row not found: ' + id);
  const [salt, h] = row.answer_hash.split('$');
  for (let ans = 10000; ans <= 99999; ans++) {
    if (createHash('sha256').update(salt + ':' + String(ans)).digest('hex') === h) return String(ans);
  }
  throw new Error('could not brute-force captcha answer');
}
function readCodeFromOutbox(email) {
  const files = fs.readdirSync('./data/outbox').sort();
  for (let i = files.length - 1; i >= 0; i--) {
    const j = JSON.parse(fs.readFileSync(path.join('./data/outbox', files[i]), 'utf8'));
    if (j.to === email) {
      const m = j.text.match(/(\d{6})/);
      if (m) return m[1];
    }
  }
  throw new Error('no code in outbox for ' + email);
}
function readMailTo(email, subjectPart = '') {
  if (!fs.existsSync('./data/outbox')) return null;
  const files = fs.readdirSync('./data/outbox').sort();
  for (let i = files.length - 1; i >= 0; i--) {
    const j = JSON.parse(fs.readFileSync(path.join('./data/outbox', files[i]), 'utf8'));
    if (j.to === email && (!subjectPart || (j.subject || '').includes(subjectPart))) return j;
  }
  return null;
}
async function loginAs(role, email, password) {
  const r = await req(role, 'POST', '/api/login', { email, password }, { captcha: true });
  if (r.data.need2fa) {
    const code = readCodeFromOutbox(email);
    const r2 = await req(role, 'POST', '/api/login/2fa', { twofaId: r.data.twofaId, code });
    check(`login ${role} (2FA)`, r2.status === 200, JSON.stringify(r2.data));
    return r2;
  }
  check(`login ${role}`, r.status === 200, JSON.stringify(r.data));
  return r;
}
async function authed(role) {
  const me = await req(role, 'GET', '/api/me');
  if (me.data?.user?.csrf) jars.set(role, { ...jars.get(role), csrf: me.data.user.csrf });
  return me;
}
const courierDocs = () => ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));

// ===========================================================================
// F7 — delivery-code protection: migration on a LEGACY database
// (built with the old schema: orders WITH delivery_code_plain).
// Runs BEFORE the server boots, against its own scratch file.
// ===========================================================================
{
  const LEGACY = path.join(TMP, 'legacy.db');
  const ldb = new DatabaseSync(LEGACY);
  // Minimal legacy orders table: old schema incl. delivery_code_plain.
  ldb.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT NOT NULL, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', must_reset_password INTEGER NOT NULL DEFAULT 0, twofa_enabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`);
  ldb.exec(`CREATE TABLE shops (id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id), trade_name TEXT NOT NULL, shop_name TEXT NOT NULL, phone TEXT NOT NULL, street TEXT NOT NULL, commune TEXT NOT NULL, wilaya TEXT NOT NULL DEFAULT 'Oran', lat REAL, lng REAL, open_hours TEXT NOT NULL DEFAULT '', register_number TEXT NOT NULL DEFAULT '', specialty TEXT NOT NULL DEFAULT 'fastfood', is_open INTEGER NOT NULL DEFAULT 1, logo_url TEXT NOT NULL DEFAULT '', register_document TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL)`);
  ldb.exec(`CREATE TABLE couriers (id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id), name TEXT NOT NULL, phone TEXT NOT NULL, vehicle TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', online INTEGER NOT NULL DEFAULT 0, last_lat REAL, last_lng REAL, last_gps_at INTEGER, acceptance_rate REAL NOT NULL DEFAULT 100, declined_count INTEGER NOT NULL DEFAULT 0, cancels_week INTEGER NOT NULL DEFAULT 0, cancels_week_start INTEGER NOT NULL DEFAULT 0, commune TEXT NOT NULL DEFAULT '', offered_count INTEGER NOT NULL DEFAULT 0, accepted_count INTEGER NOT NULL DEFAULT 0, referral_code TEXT NOT NULL DEFAULT '', referred_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`);
  ldb.exec(`CREATE TABLE orders (id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE, shop_id TEXT NOT NULL REFERENCES shops(id), courier_id TEXT REFERENCES couriers(id), customer_name TEXT NOT NULL, customer_surname TEXT NOT NULL DEFAULT '', customer_phone TEXT NOT NULL, customer_address TEXT NOT NULL, customer_commune TEXT NOT NULL, customer_lat REAL NOT NULL, customer_lng REAL NOT NULL, distance_km REAL NOT NULL, food_amount INTEGER NOT NULL, delivery_amount INTEGER NOT NULL, total_amount INTEGER NOT NULL, items TEXT NOT NULL DEFAULT '[]', notes TEXT NOT NULL DEFAULT '', prep_minutes INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending_admin', delivery_code_hash TEXT NOT NULL, delivery_code_plain TEXT NOT NULL DEFAULT '', code_attempts INTEGER NOT NULL DEFAULT 0, code_locked_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, delivered_at INTEGER)`);
  const T = Date.now();
  const pw = hashPassword('TestPass123!');
  ldb.prepare(`INSERT INTO users (id, role, email, name, phone, password_hash, status, created_at) VALUES ('u_shop','merchant','shop@legacy.dz','Legacy Shop','0550000001',?,'active',?)`).run(pw, T);
  ldb.prepare(`INSERT INTO shops (id, user_id, trade_name, shop_name, phone, street, commune, lat, lng, status, created_at) VALUES ('s_1','u_shop','Legacy SARL','Legacy','0550000001','1 Rue','Oran',35.6969,-0.6331,'approved',?)`).run(T);
  // #1001-like: delivered, hash AND plain present (the normal old shape).
  ldb.prepare(`INSERT INTO orders (id, number, shop_id, customer_name, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount, status, delivery_code_hash, delivery_code_plain, created_at, updated_at, delivered_at) VALUES ('o_old1',1001,'s_1','Old One','0660000001','1 Rue','Oran',35.71,-0.64,3.2,1200,385,1585,'delivered',?,'4827',?,?,?)`).run(hashCode('4827'), T, T, T);
  // #1002-like: pending_admin, hash MISSING but plain present (exercises the backfill).
  ldb.prepare(`INSERT INTO orders (id, number, shop_id, customer_name, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount, status, delivery_code_hash, delivery_code_plain, created_at, updated_at) VALUES ('o_old2',1002,'s_1','Old Two','0660000002','2 Rue','Oran',35.71,-0.64,3.2,900,250,1150,'pending_admin','','7319',?,?)`).run(T, T);
  ldb.close();

  const { openDb } = await import('../src/db.js');
  const { createSnapshot, restoreSnapshot } = await import('../src/backup.js');
  const db = openDb(LEGACY);
  const cols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  check('F7 migration: delivery_code_plain column is gone', !cols.includes('delivery_code_plain'), `columns=${cols.join(',')}`);
  const h1 = db.prepare('SELECT delivery_code_hash FROM orders WHERE id=?').get('o_old1')?.delivery_code_hash;
  const h2 = db.prepare('SELECT delivery_code_hash FROM orders WHERE id=?').get('o_old2')?.delivery_code_hash;
  check('F7 migration: old delivered order (#1001-like) still verifies', verifyCode('4827', h1));
  check('F7 migration: hash backfilled for order with missing hash (#1002-like)', !!h2 && verifyCode('7319', h2));
  check('F7 migration: both old orders still present', db.prepare('SELECT COUNT(*) AS c FROM orders').get().c === 2);
  check('F7 migration: old order statuses untouched', db.prepare("SELECT status FROM orders WHERE id='o_old1'").get().status === 'delivered'
    && db.prepare("SELECT status FROM orders WHERE id='o_old2'").get().status === 'pending_admin');
  const snap = createSnapshot(db);
  check('F7 snapshot: no delivery_code_plain key in new backups', !JSON.stringify(snap).includes('delivery_code_plain'));
  check('F7 snapshot: order hashes still in backup', (snap.tables.orders || []).every((o) => o.delivery_code_hash));
  // A PRE-migration snapshot (plain codes inside) must still restore.
  const preSnap = JSON.parse(JSON.stringify(snap));
  preSnap.tables.orders[0].delivery_code_plain = '4827';
  preSnap.tables.orders[1].delivery_code_plain = '7319';
  const RESTORED = path.join(TMP, 'restored.db');
  const rdb = openDb(RESTORED);
  restoreSnapshot(rdb, preSnap);
  const rCols = rdb.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  check('F7 restore: pre-migration snapshot restores, plain column stays gone', !rCols.includes('delivery_code_plain')
    && rdb.prepare('SELECT COUNT(*) AS c FROM orders').get().c === 2);
  check('F7 restore: restored orders still verify by hash', verifyCode('4827', rdb.prepare('SELECT delivery_code_hash FROM orders WHERE id=?').get('o_old1').delivery_code_hash));
  rdb.close();
  db.close();
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // =========================================================================
  // F7 — live flow: code returned ONCE, never stored or re-displayed
  // =========================================================================
  let r = await req('anon', 'GET', '/api/health');
  check('F7 health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('F7 setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');

  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Closure Shop', email: 'closure-shop@blancoo.dz', phone: '0550111222', password: 'Closure@2026',
    trade_name: 'Closure SARL', shop_name: 'Closure', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('F7 register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'closure-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'closure-shop@blancoo.dz', 'Closure@2026');
  await authed('shop');

  const orderBody = {
    customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1500,
  };
  r = await req('shop', 'POST', '/api/orders', orderBody);
  // 31 Dec 2026 (Stage 5 — code, not photo): the create response
  // carries the real 4-digit delivery code (once — no view ever
  // re-displays it, see below).
  const orderCode = r.data.delivery_code;
  check('F7 create order returns a 4-digit delivery code', r.status === 200 && typeof orderCode === 'string' && /^\d{4}$/.test(orderCode), JSON.stringify(r.data.delivery_code));
  const orderId = r.data.id;
  const cols = dbAll('PRAGMA table_info(orders)').map(x => x.name);
  check('F7 live DB has no delivery_code_plain column', !cols.includes('delivery_code_plain'));
  const row = dbGet('SELECT delivery_code_hash FROM orders WHERE id=?', orderId);
  check('F7 stored hash verifies the returned code, no guessed code', !!row?.delivery_code_hash && verifyCode(orderCode, row.delivery_code_hash) && !verifyCode('0000', row.delivery_code_hash) && !verifyCode('1234', row.delivery_code_hash));
  const single = await req('shop', 'GET', `/api/orders/${orderId}`);
  check('F7 shop order detail does NOT re-display the code', single.status === 200 && !('delivery_code' in (single.data.order || {})));
  const board = await req('shop', 'GET', '/api/shop/board');
  check('F7 shop board does NOT re-display the code', (board.data.orders || []).every(o => !('delivery_code' in o)));
  const adminView = await req('admin', 'GET', `/api/admin/orders/${orderId}`);
  check('F7 admin order detail does NOT re-display the code', adminView.status === 200 && !('delivery_code' in (adminView.data.order || {})));
  // Idempotency replay: same key returns the original order WITHOUT the code.
  const replay = await req('shop', 'POST', '/api/orders', { ...orderBody, idempotency_key: 'closure-f7-key-1', customer_phone: '0661234599' });
  const replay2 = await req('shop', 'POST', '/api/orders', { ...orderBody, idempotency_key: 'closure-f7-key-1', customer_phone: '0661234599' });
  check('F7 idempotency replay returns the same order with no code', replay2.status === 200 && replay2.data.replayed === true
    && replay2.data.id === replay.data.id && replay2.data.delivery_code === null, JSON.stringify(replay2.data));

  // Full delivery with the code: a wrong code is refused, the right
  // code delivers; a second order refuses no-code, then delivers with
  // its own code; a repeat deliver is WRONG_STAGE.
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Closure Livreur', email: 'closure-courier@blancoo.dz', phone: '0550333555', password: 'Closure@2026',
    vehicle: 'motorbike', documents: courierDocs(),
  }, { captcha: true });
  check('F7 register courier', r.status === 200, JSON.stringify(r.data));
  const courierUser = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'closure-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${courierUser.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'closure-courier@blancoo.dz', 'Closure@2026');
  await authed('courier');
  // (auto-dispatch: the order is searching at creation — no admin approval)
  await req('courier', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
  await req('courier', 'POST', '/api/courier/online', { online: true });
  await req('courier', 'POST', `/api/courier/orders/${orderId}/accept`);
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — the stage calls
  // carry the position: at the shop for arrived_shop, at the customer
  // for arrived_customer.
  for (const [stage, gps] of [['arrived_shop', { lat: 35.6969, lng: -0.6331 }], ['picked_up', { lat: 35.6969, lng: -0.6331 }], ['arrived_customer', { lat: 35.6892, lng: -0.5843 }]]) {
    await req('courier', 'POST', `/api/courier/orders/${orderId}/stage`, { stage, lat: gps.lat, lng: gps.lng });
  }
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/deliver`, { code: '0000' });
  check('F7 wrong code refused (WRONG_CODE)', r.status === 400 && r.data.error === 'WRONG_CODE', JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/deliver`, { code: orderCode });
  check('F7 right code delivers', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  // A second order refuses no-code, then delivers with its own code.
  const o2 = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234568' });
  const order2Code = o2.data.delivery_code;
  // (auto-dispatch: the second order is searching at creation too)
  await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/accept`);
  for (const [stage, gps] of [['arrived_shop', { lat: 35.6969, lng: -0.6331 }], ['picked_up', { lat: 35.6969, lng: -0.6331 }], ['arrived_customer', { lat: 35.6892, lng: -0.5843 }]]) {
    await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/stage`, { stage, lat: gps.lat, lng: gps.lng });
  }
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, {});
  check('F7 deliver with no code refused (CODE_REQUIRED)', r.status === 400 && r.data.error === 'CODE_REQUIRED', JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, { code: order2Code });
  check('F7 second order delivers with the right code', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, { code: '9999' });
  check('F7 second deliver is WRONG_STAGE, not a lockout', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));

  // =========================================================================
  // A6 — rolling sessions: sliding expiry + token rotation
  // =========================================================================
  {
    // (a) Sliding expiry: shrink the shop session to 1h, use it, expiry
    // must slide back out to ~7 days.
    const shopId = dbGet('SELECT id FROM users WHERE email=?', 'closure-shop@blancoo.dz').id;
    dbRun('UPDATE sessions SET expires_at=? WHERE user_id=?', Date.now() + 3600 * 1000, shopId);
    const before = dbGet('SELECT expires_at FROM sessions WHERE user_id=?', shopId).expires_at;
    r = await req('shop', 'GET', '/api/me');
    check('A6 active session still works', r.status === 200, JSON.stringify(r.data));
    const after = dbGet('SELECT expires_at FROM sessions WHERE user_id=?', shopId).expires_at;
    check('A6 expiry slides with activity (1h -> ~7d)', after > before && after > Date.now() + 6 * 86400 * 1000, `before=${before} after=${after}`);
    // (b) No rotation before the half-life: a fresh token is untouched.
    const hashBefore = dbGet('SELECT token_hash FROM sessions WHERE user_id=?', shopId).token_hash;
    await req('shop', 'GET', '/api/me');
    check('A6 no rotation before half-life', dbGet('SELECT token_hash FROM sessions WHERE user_id=?', shopId).token_hash === hashBefore);
    // (c) Rotation after the half-life: age the session 4 days, use it.
    const oldCookie = jars.get('shop').cookie;
    const oldCsrf = jars.get('shop').csrf;
    dbRun('UPDATE sessions SET rotated_at=?, created_at=? WHERE user_id=?', Date.now() - 4 * 86400 * 1000, Date.now() - 4 * 86400 * 1000, shopId);
    r = await req('shop', 'GET', '/api/me');
    check('A6 rotation: request after half-life succeeds', r.status === 200, JSON.stringify(r.data));
    const newCookie = jars.get('shop').cookie;
    check('A6 rotation: a new token cookie is issued', !!r.setCookie && newCookie !== oldCookie, `set-cookie=${!!r.setCookie}`);
    check('A6 rotation: token hash changed in DB', dbGet('SELECT token_hash FROM sessions WHERE user_id=?', shopId).token_hash !== hashBefore);
    check('A6 rotation: CSRF still valid (same session id)', r.data?.user?.csrf === oldCsrf, `csrf same=${r.data?.user?.csrf === oldCsrf}`);
    r = await req('shop', 'GET', '/api/me', null, { rawCookie: oldCookie });
    check('A6 rotation: old token is rejected', r.status === 401, JSON.stringify(r.data));
    r = await req('shop', 'GET', '/api/me');
    check('A6 rotation: new token works', r.status === 200, JSON.stringify(r.data));
    // (d) Idle sessions still expire: push expiry into the past.
    dbRun('UPDATE sessions SET expires_at=? WHERE user_id=?', Date.now() - 1000, shopId);
    r = await req('shop', 'GET', '/api/me');
    check('A6 idle session expires (7 days without use)', r.status === 401, JSON.stringify(r.data));
    await loginAs('shop', 'closure-shop@blancoo.dz', 'Closure@2026');
    await authed('shop');
  }

  // =========================================================================
  // A7 — email verification via Resend (log driver on scratch)
  // =========================================================================
  {
    // Register a merchant: a verification mail must go out.
    r = await req('anon', 'POST', '/api/register', {
      role: 'merchant', name: 'Verify Shop', email: 'verify-shop@blancoo.dz', phone: '0550111333', password: 'Verify@2026',
      trade_name: 'Verify SARL', shop_name: 'Verify', street: 'Rue Z, Oran', commune: 'Oran',
    }, { captcha: true });
    check('A7 register merchant still succeeds', r.status === 200, JSON.stringify(r.data));
    // PR #35 (26 Dec 2026): the verification mail is queued (message
    // queue, async) — it lands in the outbox a few ms AFTER the register
    // response, so a synchronous read races and usually misses it (and
    // the next line dereferences null). Poll briefly (up to 5 s) for the
    // mail instead; the assertion is unchanged (the mail IS sent), only
    // the timing accounts for async delivery.
    let mail = null;
    for (let i = 0; i < 50 && !mail; i++) {
      mail = readMailTo('verify-shop@blancoo.dz', 'vérifiez');
      if (!mail) await new Promise(res => setTimeout(res, 100));
    }
    check('A7 verification mail sent at registration', !!mail && /\/api\/verify-email\?token=[0-9a-f]{48}/.test(mail.text || ''), mail ? mail.subject : 'no mail');
    const token = mail.text.match(/token=([0-9a-f]{48})/)[1];
    check('A7 verification mail is NOT a gate: account pending, unverified', dbGet('SELECT email_verified_at FROM users WHERE email=?', 'verify-shop@blancoo.dz').email_verified_at === null);
    // Click the link (GET, HTML page).
    let vr = await fetch(`${BASE}/api/verify-email?token=${token}`);
    const vhtml = await vr.text();
    check('A7 verify link (GET) returns a success page', vr.status === 200 && /vérifié/.test(vhtml), `status=${vr.status}`);
    check('A7 email_verified_at recorded', dbGet('SELECT email_verified_at FROM users WHERE email=?', 'verify-shop@blancoo.dz').email_verified_at !== null);
    // Single-use: the same token again fails (POST JSON form).
    r = await req('anon', 'POST', '/api/verify-email', { token });
    check('A7 used token rejected on second use', r.status === 400 && r.data.error === 'INVALID_TOKEN', JSON.stringify(r.data));
    r = await req('anon', 'POST', '/api/verify-email', { token: 'zz' });
    check('A7 garbage token rejected', r.status === 400 && r.data.error === 'INVALID_TOKEN', JSON.stringify(r.data));
    // Expired token: mint one directly, aged past 24 h.
    const { tokenHash } = await import('../src/util.js');
    const expiredToken = 'bb'.repeat(24);
    const expUser = dbGet('SELECT id FROM users WHERE email=?', 'verify-shop@blancoo.dz').id;
    dbRun('INSERT INTO email_verifications (id, user_id, token_hash, expires_at, created_at) VALUES (?,?,?,?,?)',
      'ev_test_expired', expUser, tokenHash(expiredToken), Date.now() - 1000, Date.now() - 25 * 3600 * 1000);
    vr = await fetch(`${BASE}/api/verify-email?token=${expiredToken}`);
    check('A7 expired token rejected', vr.status === 400 && /expiré/.test(await vr.text()), `status=${vr.status}`);
    // Admin panel shows the status; /api/me shows it too.
    const vShop = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'verify-shop@blancoo.dz');
    check('A7 admin accounts list shows email_verified_at', !!vShop && vShop.email_verified_at !== null && vShop.email_verified_at !== undefined, JSON.stringify(vShop && { email_verified_at: vShop.email_verified_at }));
    await req('admin', 'POST', `/api/admin/accounts/${vShop.id}/decide`, { action: 'approve' });
    await loginAs('verify-shop', 'verify-shop@blancoo.dz', 'Verify@2026');
    const me = await req('verify-shop', 'GET', '/api/me');
    check('A7 /me shows email_verified_at', me.status === 200 && me.data?.user?.email_verified_at !== null, JSON.stringify(me.data?.user));
    // Unverified users can still log in after approval (approval is the gate).
    r = await req('anon', 'POST', '/api/register', {
      role: 'merchant', name: 'No Verify Two', email: 'noverify2@blancoo.dz', phone: '0550111444', password: 'NoVer2@2026',
      trade_name: 'NV2 SARL', shop_name: 'NV2', street: 'Rue Y, Oran', commune: 'Oran',
    }, { captcha: true });
    check('A7 second merchant registers', r.status === 200, JSON.stringify(r.data));
    const nvShop = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'noverify2@blancoo.dz');
    check('A7 admin list shows unverified status (null)', !!nvShop && nvShop.email_verified_at === null, JSON.stringify(nvShop && { email_verified_at: nvShop.email_verified_at }));
    await req('admin', 'POST', `/api/admin/accounts/${nvShop.id}/decide`, { action: 'approve' });
    await loginAs('noverify2', 'noverify2@blancoo.dz', 'NoVer2@2026');
    await authed('noverify2');
    // Resend: age the registration mail past the 1-minute window, then
    // a fresh link is sent; an immediate second resend is rate-limited.
    const nvId = dbGet('SELECT id FROM users WHERE email=?', 'noverify2@blancoo.dz').id;
    dbRun('UPDATE email_verifications SET created_at=? WHERE user_id=?', Date.now() - 120 * 1000, nvId);
    r = await req('noverify2', 'POST', '/api/resend-verification', {});
    check('A7 resend-verification sends a fresh link', r.status === 200 && r.data.sent === true, JSON.stringify(r.data));
    r = await req('noverify2', 'POST', '/api/resend-verification', {});
    check('A7 resend rate-limited to 1/minute', r.status === 429 && r.data.error === 'TOO_FAST', JSON.stringify(r.data));
    // FAIL-OPEN: break the mail outbox (log driver cannot write) — the
    // registration must still succeed and the account must exist.
    fs.rmSync('./data/outbox', { recursive: true, force: true });
    fs.writeFileSync('./data/outbox', 'not-a-directory');
    r = await req('anon', 'POST', '/api/register', {
      role: 'merchant', name: 'Mail Broken', email: 'mailbroken@blancoo.dz', phone: '0550111555', password: 'MailBr@2026',
      trade_name: 'MB SARL', shop_name: 'MB', street: 'Rue W, Oran', commune: 'Oran',
    }, { captcha: true });
    check('A7 registration succeeds even when mail sending fails (fail-open)', r.status === 200, JSON.stringify(r.data));
    const mb = dbGet('SELECT id, email_verified_at FROM users WHERE email=?', 'mailbroken@blancoo.dz');
    check('A7 fail-open account exists, verification pending (null)', !!mb && mb.email_verified_at === null);
    fs.unlinkSync('./data/outbox');
    fs.mkdirSync('./data/outbox', { recursive: true });
  }

  // =========================================================================
  // Referral — ONCE per user (2000 DZD, first referred friend only).
  // The rule was implemented in Phase 13 (alreadyPaid check + partial
  // UNIQUE index); this section PROVES it end-to-end. No code change is
  // expected unless a gap shows up.
  // =========================================================================
  {
    const referralRewards = (courierId) => dbAll("SELECT * FROM rewards WHERE courier_id=? AND kind='referral'", courierId);
    // Inviter.
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: 'Referral Inviter', email: 'ref-inviter@blancoo.dz', phone: '0550400001', password: 'RefInv@2026',
      vehicle: 'motorbike', documents: courierDocs(),
    }, { captcha: true });
    check('Referral register inviter', r.status === 200, JSON.stringify(r.data));
    const inviter = dbGet('SELECT id, referral_code FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?)', 'ref-inviter@blancoo.dz');
    check('Referral inviter has a code', !!inviter?.referral_code, JSON.stringify(inviter));
    check('Referral inviter starts with no reward', referralRewards(inviter.id).length === 0);
    // Friend 1 uses the code -> reward granted, exactly once, 2000 DZD.
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: 'Referral Friend One', email: 'ref-friend1@blancoo.dz', phone: '0550400002', password: 'RefFr1@2026',
      vehicle: 'motorbike', referred_by: inviter.referral_code, documents: courierDocs(),
    }, { captcha: true });
    check('Referral register friend 1', r.status === 200, JSON.stringify(r.data));
    let rows = referralRewards(inviter.id);
    check('Referral friend 1 earns the inviter 2000 DZD once', rows.length === 1 && rows[0].amount === 2000, JSON.stringify(rows));
    // Friend 2 uses the SAME code -> NO second reward.
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: 'Referral Friend Two', email: 'ref-friend2@blancoo.dz', phone: '0550400003', password: 'RefFr2@2026',
      vehicle: 'motorbike', referred_by: inviter.referral_code, documents: courierDocs(),
    }, { captcha: true });
    check('Referral register friend 2', r.status === 200, JSON.stringify(r.data));
    rows = referralRewards(inviter.id);
    check('Referral friend 2 earns NO second reward', rows.length === 1 && rows[0].amount === 2000, JSON.stringify(rows));
    // Friend 3, same code again -> still exactly one reward.
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: 'Referral Friend Three', email: 'ref-friend3@blancoo.dz', phone: '0550400004', password: 'RefFr3@2026',
      vehicle: 'motorbike', referred_by: inviter.referral_code, documents: courierDocs(),
    }, { captcha: true });
    check('Referral register friend 3', r.status === 200, JSON.stringify(r.data));
    rows = referralRewards(inviter.id);
    check('Referral friend 3 earns NO third reward', rows.length === 1, JSON.stringify(rows));
    // Self-referral: a courier referring his OWN future code pays nothing.
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: 'Self Referrer', email: 'ref-self@blancoo.dz', phone: '0550400005', password: 'RefSelf@2026',
      vehicle: 'motorbike', referred_by: 'BLANCOO-0005', documents: courierDocs(),
    }, { captcha: true });
    check('Referral register self-referrer', r.status === 200, JSON.stringify(r.data));
    const selfRow = dbGet('SELECT id, referral_code FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?)', 'ref-self@blancoo.dz');
    check('Referral self-referral pays nothing', selfRow?.referral_code === 'BLANCOO-0005' && referralRewards(selfRow.id).length === 0,
      JSON.stringify(selfRow));
    // A second, independent inviter earns his own one reward (per-user, not global).
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: 'Second Inviter', email: 'ref-inviter2@blancoo.dz', phone: '0550400006', password: 'RefInv2@2026',
      vehicle: 'motorbike', documents: courierDocs(),
    }, { captcha: true });
    check('Referral register second inviter', r.status === 200, JSON.stringify(r.data));
    const inviter2 = dbGet('SELECT id, referral_code FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?)', 'ref-inviter2@blancoo.dz');
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: 'Second Friend', email: 'ref-friend4@blancoo.dz', phone: '0550400007', password: 'RefFr4@2026',
      vehicle: 'motorbike', referred_by: inviter2.referral_code, documents: courierDocs(),
    }, { captcha: true });
    check('Referral register second inviter friend', r.status === 200, JSON.stringify(r.data));
    check('Referral second inviter earns his own one reward', referralRewards(inviter2.id).length === 1
      && referralRewards(inviter.id).length === 1, `inviter1=${referralRewards(inviter.id).length} inviter2=${referralRewards(inviter2.id).length}`);
  }
} catch (e) {
  failures++;
  console.error('FAIL  closure-1 threw:', e);
}

console.log(`\nclosure-1: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
