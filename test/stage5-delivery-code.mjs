// Stage 5 — real per-order delivery-code verification (user decision
// 31 Dec 2026: "5 كود و ليس صورة", code not photo).
// Full flow against a throwaway DB on a random port (same pattern as
// test/smoke.mjs). Run: npm test. Exits non-zero on the first failure.
//   create order -> a real 4-digit delivery_code, returned ONCE;
//     the stored hash verifies it, and NO view re-displays it
//     (shop detail / shop board / admin detail / courier offers).
//   idempotency replay of the create returns delivery_code: null.
//   deliver with no code -> 400 CODE_REQUIRED; wrong code ->
//     400 WRONG_CODE (+ attempts_left, code_attempts counted);
//     the right code -> 200 delivered, counters reset, settlement row.
//   5 wrong codes -> 429 CODE_LOCKED (locked_until set); the right
//     code is refused while locked; after the lock expires (moved in
//     the test DB) the right code delivers.
//   deliver at the wrong stage with the right code -> 400 WRONG_STAGE
//     (and no code attempt counted — the stage guard runs first).
//   admin confirm-delivery (emergency exception) and deliver-photo
//     still work without a code.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: src/util.js reads process.env at import time, so the import
// below is DYNAMIC (after the env assignments) — a static import would
// hoist above them (same trap as test/closure-1.mjs).

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-stage5-code-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3498;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'stage5-test-secret';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
fs.rmSync('./data/outbox', { recursive: true, force: true });

const { verifyCode } = await import('../src/util.js');

const BASE = `http://localhost:${PORT}`;
const SHOP = { lat: 35.6969, lng: -0.6331 };
const CUSTOMER = { lat: 35.6892, lng: -0.5843 };
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// tiny cookie jar
const jars = new Map();
async function req(role, method, p, body = null, { captcha = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  const res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  const data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const c = await (await fetch(BASE + '/api/captcha')).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false });
  }
  return { status: res.status, data };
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
function dbGet(sql, ...params) {
  const db = new DatabaseSync(DB, { readOnly: true });
  try { return db.prepare(sql).get(...params); } finally { db.close(); }
}
function dbRun(sql, ...params) {
  const db = new DatabaseSync(DB);
  try { return db.prepare(sql).run(...params); } finally { db.close(); }
}
// minimal JPEG bytes (magic bytes only — the server checks bytes, not pixels)
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');

const orderBody = {
  customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
  customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
  customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1500,
  items: ['sandwich'], prep_minutes: 20,
};
async function newOrder(phone, extra = {}) {
  const rr = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: phone, ...extra });
  check(`order created (${phone})`, rr.status === 200 && rr.data.status === 'searching', JSON.stringify(rr.data));
  return rr;
}
// A code that is certainly wrong for the given real code.
function wrongCode(real) { return real === '1000' ? '1001' : '1000'; }
async function driveToCustomer(id, role = 'courier') {
  let r = await req(role, 'POST', `/api/courier/orders/${id}/accept`);
  if (r.status !== 200) throw new Error('accept failed: ' + JSON.stringify(r.data));
  for (const [stage, gps] of [['arrived_shop', SHOP], ['picked_up', SHOP], ['arrived_customer', CUSTOMER]]) {
    r = await req(role, 'POST', `/api/courier/orders/${id}/stage`, { stage, lat: gps.lat, lng: gps.lng });
    if (r.status !== 200) throw new Error(`stage ${stage} failed: ` + JSON.stringify(r.data));
  }
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // ---- 1. health + admin ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');

  // ---- 2. shop (GPS in Oran) + courier, approved ----
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Boutique Code', email: 'code-shop@blancoo.dz', phone: '0550111222', password: 'CodeShop@2026',
    trade_name: 'Boutique Code', shop_name: 'Code', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP.lat, lng: SHOP.lng, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'code-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'code-shop@blancoo.dz', 'CodeShop@2026');
  await authed('shop');

  const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
    .map(kind => ({ kind, data: jpegB64 }));
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Code Livreur', email: 'code-courier@blancoo.dz', phone: '0550333555', password: 'CodeCour@2026',
    vehicle: 'motorbike', documents: docs,
  }, { captcha: true });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const courierUser = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'code-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${courierUser.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'code-courier@blancoo.dz', 'CodeCour@2026');
  await authed('courier');
  await req('courier', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  r = await req('courier', 'POST', '/api/courier/online', { online: true });
  check('courier goes online', r.status === 200 && r.data.online === true);

  // ---- 3. create: a real 4-digit code, returned ONCE ----
  const o1 = await newOrder('0661234701');
  const code1 = o1.data.delivery_code;
  check('create returns a 4-digit delivery code', typeof code1 === 'string' && /^\d{4}$/.test(code1), JSON.stringify(o1.data.delivery_code));
  const row1 = dbGet('SELECT delivery_code_hash, code_attempts, code_locked_until FROM orders WHERE id=?', o1.data.id);
  check('stored hash verifies the returned code', !!row1?.delivery_code_hash && verifyCode(code1, row1.delivery_code_hash));
  check('stored hash verifies NO guessed code', !verifyCode('0000', row1.delivery_code_hash) && !verifyCode(wrongCode(code1), row1.delivery_code_hash));
  check('counters start at zero', row1.code_attempts === 0 && row1.code_locked_until === 0, JSON.stringify(row1));

  // ---- 4. no view re-displays the code ----
  const detail = await req('shop', 'GET', `/api/orders/${o1.data.id}`);
  check('shop order detail does NOT re-display the code', detail.status === 200 && !('delivery_code' in (detail.data.order || {})));
  const board = await req('shop', 'GET', '/api/shop/board');
  check('shop board does NOT re-display the code', (board.data.orders || []).every(o => !('delivery_code' in o)));
  const adminView = await req('admin', 'GET', `/api/admin/orders/${o1.data.id}`);
  check('admin order detail does NOT re-display the code', adminView.status === 200 && !('delivery_code' in (adminView.data.order || {})));
  const avail = await req('courier', 'GET', '/api/courier/available-orders');
  const offer = (avail.data.items || []).find(o => o.id === o1.data.id);
  check('courier offer does NOT carry the code', !!offer && !('delivery_code' in offer));

  // ---- 5. idempotency replay returns the same order WITHOUT the code ----
  const first = await req('shop', 'POST', '/api/orders', { ...orderBody, idempotency_key: 'stage5-key-1', customer_phone: '0661234799' });
  const replay = await req('shop', 'POST', '/api/orders', { ...orderBody, idempotency_key: 'stage5-key-1', customer_phone: '0661234799' });
  check('idempotency replay returns the same order with no code', replay.status === 200 && replay.data.replayed === true
    && replay.data.id === first.data.id && replay.data.delivery_code === null, JSON.stringify(replay.data));

  // ---- 6. wrong stage first: the right code at 'assigned' -> WRONG_STAGE,
  //     and no code attempt is counted (stage guard runs before code check) ----
  r = await req('courier', 'POST', `/api/courier/orders/${o1.data.id}/accept`);
  check('courier accepts order 1', r.status === 200, JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/courier/orders/${o1.data.id}/deliver`, { code: code1 });
  check('deliver at assigned with the right code -> 400 WRONG_STAGE', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));
  check('WRONG_STAGE counted no code attempt', dbGet('SELECT code_attempts FROM orders WHERE id=?', o1.data.id).code_attempts === 0);

  // ---- 7. drive to the customer, then: no code / wrong code / right code ----
  for (const [stage, gps] of [['arrived_shop', SHOP], ['picked_up', SHOP], ['arrived_customer', CUSTOMER]]) {
    r = await req('courier', 'POST', `/api/courier/orders/${o1.data.id}/stage`, { stage, lat: gps.lat, lng: gps.lng });
    check(`order 1 stage ${stage}`, r.status === 200, JSON.stringify(r.data));
  }
  r = await req('courier', 'POST', `/api/courier/orders/${o1.data.id}/deliver`, {});
  check('deliver with no code -> 400 CODE_REQUIRED', r.status === 400 && r.data.error === 'CODE_REQUIRED', JSON.stringify(r.data));
  check('CODE_REQUIRED counted no attempt', dbGet('SELECT code_attempts FROM orders WHERE id=?', o1.data.id).code_attempts === 0);
  r = await req('courier', 'POST', `/api/courier/orders/${o1.data.id}/deliver`, { code: wrongCode(code1) });
  check('deliver with a wrong code -> 400 WRONG_CODE + attempts_left 4', r.status === 400 && r.data.error === 'WRONG_CODE' && r.data.attempts_left === 4, JSON.stringify(r.data));
  check('wrong code counted one attempt', dbGet('SELECT code_attempts FROM orders WHERE id=?', o1.data.id).code_attempts === 1);
  r = await req('courier', 'POST', `/api/courier/orders/${o1.data.id}/deliver`, { code: code1 });
  check('deliver with the right code -> 200 delivered', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  const after1 = dbGet('SELECT status, code_attempts, code_locked_until FROM orders WHERE id=?', o1.data.id);
  check('counters reset on success', after1.status === 'delivered' && after1.code_attempts === 0 && after1.code_locked_until === 0, JSON.stringify(after1));
  const st1 = dbGet('SELECT COUNT(*) AS c FROM settlements WHERE order_id=?', o1.data.id);
  check('settlement row booked on code delivery', st1.c === 1, JSON.stringify(st1));

  // ---- 8. lockout: 5 wrong codes -> CODE_LOCKED, right code refused ----
  const o2 = await newOrder('0661234702');
  const code2 = o2.data.delivery_code;
  await driveToCustomer(o2.data.id);
  for (let i = 1; i <= 4; i++) {
    r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, { code: wrongCode(code2) });
    check(`wrong code ${i}/5 -> 400 WRONG_CODE + attempts_left ${5 - i}`, r.status === 400 && r.data.error === 'WRONG_CODE' && r.data.attempts_left === 5 - i, JSON.stringify(r.data));
  }
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, { code: wrongCode(code2) });
  check('5th wrong code -> 429 CODE_LOCKED + locked_until', r.status === 429 && r.data.error === 'CODE_LOCKED' && typeof r.data.locked_until === 'number' && r.data.locked_until > Date.now(), JSON.stringify(r.data));
  const locked = dbGet('SELECT code_attempts, code_locked_until FROM orders WHERE id=?', o2.data.id);
  check('lock recorded in DB', locked.code_attempts === 5 && locked.code_locked_until > Date.now(), JSON.stringify(locked));
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, { code: code2 });
  check('right code while locked -> 429 CODE_LOCKED', r.status === 429 && r.data.error === 'CODE_LOCKED', JSON.stringify(r.data));
  check('locked attempt counted nothing more', dbGet('SELECT code_attempts FROM orders WHERE id=?', o2.data.id).code_attempts === 5);
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/stage`, { stage: 'picked_up' });
  check('locked order still arrived_customer', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));
  // Expire the lock in the test DB (no 15-minute wait) -> the right code works.
  dbRun('UPDATE orders SET code_locked_until=? WHERE id=?', Date.now() - 1000, o2.data.id);
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, { code: code2 });
  check('right code after lock expiry -> 200 delivered', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // ---- 9. admin confirm-delivery (emergency exception) needs no code ----
  const o3 = await newOrder('0661234703');
  await driveToCustomer(o3.data.id);
  r = await req('admin', 'POST', `/api/admin/orders/${o3.data.id}/confirm-delivery`, {});
  check('admin confirm-delivery without a code -> 200 delivered', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // ---- 10. deliver-photo (untouched endpoint) still works ----
  const o4 = await newOrder('0661234704');
  await driveToCustomer(o4.data.id);
  r = await req('courier', 'POST', `/api/courier/orders/${o4.data.id}/deliver-photo`, { dataBase64: jpegB64 });
  check('deliver-photo still delivers', r.status === 200 && r.data.status === 'delivered' && typeof r.data.delivery_photo_url === 'string', JSON.stringify(r.data));

  // ---- test script wiring ----
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends stage5-delivery-code before geo-foundation', pkg.scripts.test.includes('node test/stage5-delivery-code.mjs')
    && pkg.scripts.test.indexOf('stage5-delivery-code') < pkg.scripts.test.indexOf('geo-foundation'));
} catch (e) {
  failures++;
  console.error('ERROR', e);
} finally {
  if (failures > 0) { console.error(`${failures} FAILURES`); }
  else console.log('ALL STAGE5 DELIVERY-CODE CHECKS PASSED');
}
process.exit(failures > 0 ? 1 : 0);
