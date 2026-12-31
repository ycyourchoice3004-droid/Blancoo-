// Stage 1 — shop-arrival GPS gate (D-05): same as the customer gate
// (150 m demo / 200 m server) — "arrived at the shop" only when the
// courier is actually at the shop.
// Full flow against a throwaway DB on a random port (same pattern as
// test/auto-dispatch.mjs). Run: npm test. Exits non-zero on the first failure.
//   arrived_shop far from the shop → 400 TOO_FAR_FROM_SHOP (+ distance_m).
//   arrived_shop at the shop → 200.
//   no GPS anywhere → 400 GPS_REQUIRED; body coords work without any
//        last GPS; a stale (> 5 min) last GPS is not used; a fresh last
//        GPS is used when no body coords are given.
//   the customer gate is unchanged (TOO_FAR_FROM_CUSTOMER far, 200 at
//        the customer).
//   the gate measures from the order's pickup snapshot, falling back
//        to the shop's current GPS when the snapshot is NULL, and
//        fail-open when neither exists.
//   the admin arrived-shop on-behalf endpoint stays UNGATED by design.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-stage1-shopgate-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3496;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-stage1-shopgate-2c8e4a6b0d1f3a5c7e9b1d3f5a7c9e1';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
const SHOP = { lat: 35.6969, lng: -0.6331 };
const CUSTOMER = { lat: 35.6892, lng: -0.5843 }; // ~4.5 km from the shop
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// tiny cookie jar
const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  const jar = jars.get(role);
  if (jar?.cookie) h.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') h['x-csrf-token'] = jar.csrf;
  const res = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  const data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const c = await (await fetch(BASE + '/api/captcha')).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, headers });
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
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));
const orderBody = {
  customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
  customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
  customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1200, prep_minutes: 20,
};
function dbRows(sql, ...args) {
  const db = new DatabaseSync(DB, { readOnly: true });
  const rows = db.prepare(sql).all(...args);
  db.close();
  return rows;
}
function dbWrite(sql, ...args) {
  const db = new DatabaseSync(DB);
  const r = db.prepare(sql).run(...args);
  db.close();
  return r;
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // ---- setup: admin + shop + two couriers ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Gate Shop', email: 'gate-shop@blancoo.dz', phone: '0550111222', password: 'GateShop1@',
    trade_name: 'Gate SARL', shop_name: 'Gate', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP.lat, lng: SHOP.lng, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'gate-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'gate-shop@blancoo.dz', 'GateShop1@');
  await authed('shop');
  const shopId = dbRows(`SELECT id FROM shops WHERE user_id=?`, shopUser.id)[0].id;
  const courierIds = {};
  for (const [suffix, name] of [['a', 'A'], ['b', 'B']]) {
    const role = 'courier' + suffix.toUpperCase();
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: `Gate Livreur ${name}`, email: `gate-courier-${suffix}@blancoo.dz`, phone: `05503335${suffix === 'a' ? '55' : '66'}`, password: 'GateCour1@', vehicle: 'motorbike', documents: docs,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === `gate-courier-${suffix}@blancoo.dz`);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, `gate-courier-${suffix}@blancoo.dz`, 'GateCour1@');
    await authed(role);
    courierIds[role] = dbRows(`SELECT id FROM couriers WHERE user_id=?`, cu.id)[0].id;
  }
  // A posts GPS at the shop and goes online; B never posts GPS at all.
  await req('courierA', 'POST', '/api/courier/gps', { lat: SHOP.lat, lng: SHOP.lng });
  r = await req('courierA', 'POST', '/api/courier/online', { online: true });
  check('A goes online (GPS at shop)', r.status === 200 && r.data.online === true);
  // Stage 5 (delivery code): the create response carries the 4-digit
  // code ONCE — keep it per order; /deliver requires it.
  const orderCodes = new Map();
  async function newOrder(phone, extra = {}) {
    const rr = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: phone, ...extra });
    check(`order created (${phone})`, rr.status === 200 && rr.data.status === 'searching', JSON.stringify(rr.data));
    orderCodes.set(rr.data.id, rr.data.delivery_code);
    return rr.data.id;
  }

  // Stage 1 (D-17, COURIER_BUSY): one active order per courier — finish
  // each order before the next accept, or the accept fails COURIER_BUSY.
  async function finishOrder(role, orderId) {
    let rr = await req(role, 'POST', `/api/courier/orders/${orderId}/stage`, { stage: 'picked_up' });
    check(`finish ${orderId}: picked_up → 200`, rr.status === 200, JSON.stringify(rr.data));
    rr = await req(role, 'POST', `/api/courier/orders/${orderId}/stage`, { stage: 'arrived_customer', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
    check(`finish ${orderId}: arrived_customer → 200`, rr.status === 200, JSON.stringify(rr.data));
    rr = await req(role, 'POST', `/api/courier/orders/${orderId}/deliver`, { code: orderCodes.get(orderId) });
    check(`finish ${orderId}: deliver → 200 (courier free)`, rr.status === 200 && rr.data.status === 'delivered', JSON.stringify(rr.data));
  }

  // ---- 1-2. far from the shop → 400; at the shop → 200 ----
  const o1 = await newOrder('0661234701');
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/accept`, {});
  check('A accepts order 1 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/stage`, { stage: 'arrived_shop', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  check('arrived_shop 4.5 km away → 400 TOO_FAR_FROM_SHOP + distance_m', r.status === 400 && r.data.error === 'TOO_FAR_FROM_SHOP' && typeof r.data.distance_m === 'number' && r.data.distance_m > 4000, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/stage`, { stage: 'arrived_shop', lat: SHOP.lat, lng: SHOP.lng });
  check('arrived_shop at the shop → 200', r.status === 200 && r.data.status === 'arrived_shop', JSON.stringify(r.data));
  await finishOrder('courierA', o1);

  // ---- 3-4. no GPS anywhere → 400; body coords work without last GPS ----
  const o2 = await newOrder('0661234702');
  r = await req('courierB', 'POST', `/api/courier/orders/${o2}/accept`, {});
  check('B accepts order 2 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierB', 'POST', `/api/courier/orders/${o2}/stage`, { stage: 'arrived_shop' });
  check('arrived_shop with no GPS anywhere → 400 GPS_REQUIRED', r.status === 400 && r.data.error === 'GPS_REQUIRED', JSON.stringify(r.data));
  r = await req('courierB', 'POST', `/api/courier/orders/${o2}/stage`, { stage: 'arrived_shop', lat: SHOP.lat, lng: SHOP.lng });
  check('arrived_shop with body coords only → 200', r.status === 200, JSON.stringify(r.data));
  await finishOrder('courierB', o2);

  // ---- 5-6. stale last GPS not used; fresh last GPS used ----
  const o3 = await newOrder('0661234703');
  r = await req('courierA', 'POST', `/api/courier/orders/${o3}/accept`, {});
  check('A accepts order 3 → 200', r.status === 200, JSON.stringify(r.data));
  dbWrite(`UPDATE couriers SET last_gps_at=? WHERE id=?`, Date.now() - 6 * 60 * 1000, courierIds.courierA);
  r = await req('courierA', 'POST', `/api/courier/orders/${o3}/stage`, { stage: 'arrived_shop' });
  check('arrived_shop with stale (> 5 min) last GPS, no body coords → 400 GPS_REQUIRED', r.status === 400 && r.data.error === 'GPS_REQUIRED', JSON.stringify(r.data));
  await req('courierA', 'POST', '/api/courier/gps', { lat: SHOP.lat, lng: SHOP.lng });
  r = await req('courierA', 'POST', `/api/courier/orders/${o3}/stage`, { stage: 'arrived_shop' });
  check('arrived_shop with fresh last GPS at shop, no body coords → 200', r.status === 200, JSON.stringify(r.data));

  // ---- 7. customer gate unchanged ----
  r = await req('courierA', 'POST', `/api/courier/orders/${o3}/stage`, { stage: 'picked_up' });
  check('A picked_up order 3 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o3}/stage`, { stage: 'arrived_customer', lat: SHOP.lat, lng: SHOP.lng });
  check('arrived_customer at the shop → 400 TOO_FAR_FROM_CUSTOMER', r.status === 400 && r.data.error === 'TOO_FAR_FROM_CUSTOMER', JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o3}/stage`, { stage: 'arrived_customer', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  check('arrived_customer at the customer → 200', r.status === 200, JSON.stringify(r.data));
  // o3 is already at arrived_customer — deliver it so A is free again.
  r = await req('courierA', 'POST', `/api/courier/orders/${o3}/deliver`, { code: orderCodes.get(o3) });
  check('A delivers order 3 → 200 (A free again)', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // ---- 8. gate measures from the pickup snapshot, not the shop's GPS ----
  const o5 = await newOrder('0661234705', { pickup_lat: CUSTOMER.lat, pickup_lng: CUSTOMER.lng });
  r = await req('courierA', 'POST', `/api/courier/orders/${o5}/accept`, {});
  check('A accepts order 5 (pickup snapshot at customer) → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o5}/stage`, { stage: 'arrived_shop', lat: SHOP.lat, lng: SHOP.lng });
  check('arrived_shop at the shop but snapshot is 4.5 km away → 400 TOO_FAR_FROM_SHOP', r.status === 400 && r.data.error === 'TOO_FAR_FROM_SHOP', JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o5}/stage`, { stage: 'arrived_shop', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  check('arrived_shop at the pickup snapshot → 200', r.status === 200, JSON.stringify(r.data));
  await finishOrder('courierA', o5);

  // ---- 9. fallback: pickup snapshot NULL → shop's current GPS ----
  const o7 = await newOrder('0661234707');
  dbWrite(`UPDATE orders SET pickup_lat=NULL, pickup_lng=NULL WHERE id=?`, o7);
  r = await req('courierA', 'POST', `/api/courier/orders/${o7}/accept`, {});
  check('A accepts order 7 (snapshot nulled) → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o7}/stage`, { stage: 'arrived_shop', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  check('arrived_shop far, snapshot NULL → falls back to shop GPS → 400', r.status === 400 && r.data.error === 'TOO_FAR_FROM_SHOP', JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o7}/stage`, { stage: 'arrived_shop', lat: SHOP.lat, lng: SHOP.lng });
  check('arrived_shop at the shop (fallback) → 200', r.status === 200, JSON.stringify(r.data));
  await finishOrder('courierA', o7);

  // ---- 10. fail-open: no snapshot AND no shop GPS → 200 ----
  const o6 = await newOrder('0661234706');
  r = await req('courierA', 'POST', `/api/courier/orders/${o6}/accept`, {});
  check('A accepts order 6 → 200', r.status === 200, JSON.stringify(r.data));
  dbWrite(`UPDATE orders SET pickup_lat=NULL, pickup_lng=NULL WHERE id=?`, o6);
  dbWrite(`UPDATE shops SET lat=NULL, lng=NULL WHERE id=?`, shopId);
  r = await req('courierA', 'POST', `/api/courier/orders/${o6}/stage`, { stage: 'arrived_shop', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  check('arrived_shop with no shop position anywhere → 200 (fail-open)', r.status === 200, JSON.stringify(r.data));
  dbWrite(`UPDATE shops SET lat=?, lng=? WHERE id=?`, SHOP.lat, SHOP.lng, shopId);
  await finishOrder('courierA', o6);

  // ---- 11. admin arrived-shop stays UNGATED by design ----
  // B never posted GPS, so he cannot go online via the API; mark him
  // online directly in the throwaway DB so the admin can assign to him
  // — then the admin arrived-shop must still succeed with a courier
  // who has no GPS position at all.
  const o4 = await newOrder('0661234704');
  dbWrite(`UPDATE couriers SET online=1 WHERE id=?`, courierIds.courierB);
  r = await req('admin', 'POST', `/api/admin/orders/${o4}/assign`, { courierId: courierIds.courierB });
  check('admin assigns order 4 to B → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${o4}/arrived-shop`, {});
  check('admin arrived-shop (B has no GPS at all) → 200, ungated by design', r.status === 200 && r.data.status === 'arrived_shop', JSON.stringify(r.data));

  // ---- test script wiring ----
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends stage1-shop-gate', pkg.scripts.test.includes('node test/stage1-shop-gate.mjs'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL STAGE1-SHOP-GATE CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
