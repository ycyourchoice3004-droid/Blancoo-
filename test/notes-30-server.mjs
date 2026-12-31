// Blancoo note #30 (server side, 22 Dec 2026) — admin confirm-delivery:
// the emergency fallback when the courier took NO photo. Full flow
// against a throwaway DB on a random port (same pattern as
// test/notes-24-29-server.mjs). Run: npm test. Exits non-zero on the
// first failure.
//   #30  POST /api/admin/orders/:id/confirm-delivery (admin-only):
//        arrived_customer + no delivery photo → 200 delivered, settlement
//        row exists, kept_blancoo = the delivery fee (automatic profit),
//        audit entries 'deliver_order' + 'admin_confirm_delivery',
//        shop + courier notified (courier message says the admin confirmed
//        because no photo was taken). Gating: wrong stage → 400
//        WRONG_STAGE; photo exists → 400 PHOTO_EXISTS; missing order →
//        404; non-admin → 403; unauthenticated → 401.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-30-server-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3468;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-notes-24-29-server';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
// clean dev outbox so 2FA codes and admin alert mails are unambiguous
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
// Dynamic src imports (after the env assignments — see the NOTE above).
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// tiny cookie jar
const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, forwardedFor = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  let res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  let data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const h2 = {};
    if (forwardedFor) h2['X-Forwarded-For'] = forwardedFor;
    const c = await (await fetch(BASE + '/api/captcha', { headers: h2 })).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, forwardedFor });
  }
  return { status: res.status, data };
}
// Brute-force a 5-digit CAPTCHA answer from its salted hash (see smoke.mjs).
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
async function authed(role) {
  const me = await req(role, 'GET', '/api/me');
  if (me.data?.user?.csrf) jars.set(role, { ...jars.get(role), csrf: me.data.user.csrf });
  return me;
}
// minimal JPEG bytes (magic bytes only — the server checks bytes, not pixels)
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const DOCS = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));

const CUSTOMER = { lat: 35.6892, lng: -0.5843 }; // customer coords for every order
const SHOP_GPS = { lat: 35.6969, lng: -0.6331 }; // shop GPS at registration
const orderBody = (phone) => ({
  customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: phone,
  customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
  customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1500,
  items: ['sandwich', 'pizza'], prep_minutes: 20,
});
function dbRead(sql, ...args) {
  const db = new DatabaseSync(DB, { readOnly: true });
  try { return db.prepare(sql).all(...args); }
  finally { db.close(); }
}
function dbWrite(sql, ...args) {
  const db = new DatabaseSync(DB);
  try { return db.prepare(sql).run(...args); }
  finally { db.close(); }
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 1. health + setup admin
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'notes30-admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'Notes30Admin1!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'notes30-admin@blancoo.dz', 'Notes30Admin1!');
  await authed('admin');

  // 2. register + approve one shop and one courier
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Notes30 Shop', email: 'notes30-shop@blancoo.dz', phone: '0550111666', password: 'Notes30Shop1@',
    trade_name: 'Notes30 SARL', shop_name: 'Notes30', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-1122335', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'notes30-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'notes30-shop@blancoo.dz', 'Notes30Shop1@');
  await authed('shop');

  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Notes30 Courier', email: 'notes30-courier@blancoo.dz', phone: '0550333777', password: 'Notes30Cour1@',
    vehicle: 'motorbike', documents: DOCS,
  }, { captcha: true });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const courierUser = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'notes30-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${courierUser.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'notes30-courier@blancoo.dz', 'Notes30Cour1@');
  const meC = await authed('courier');
  const courierId = meC.data.courier.id;
  await req('courier', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  r = await req('courier', 'POST', '/api/courier/online', { online: true });
  check('courier goes online', r.status === 200 && r.data.online === true, JSON.stringify(r.data));

  // helpers: drive an order to arrived_customer through the admin
  // on-behalf stage endpoints (notes #25).
  async function makeOrder(phone) {
    const c = await req('shop', 'POST', '/api/orders', orderBody(phone));
    if (c.status !== 200) throw new Error('create order failed: ' + JSON.stringify(c.data));
    return c.data.id;
  }
  async function driveToCustomer(id) {
    // (auto-dispatch: the order is searching at creation — no admin approval)
    const a = await req('admin', 'POST', `/api/admin/orders/${id}/assign`, { courierId });
    if (a.status !== 200) throw new Error('admin assign failed: ' + JSON.stringify(a.data));
    for (const stage of ['arrived-shop', 'picked-up', 'arrived-customer']) {
      const s = await req('admin', 'POST', `/api/admin/orders/${id}/${stage}`, {});
      if (s.status !== 200) throw new Error(`admin ${stage} failed: ` + JSON.stringify(s.data));
    }
  }
  const orderRow = (id) => dbRead('SELECT * FROM orders WHERE id=?', id)[0];

  // 3. Order A: at arrived_customer, no photo — auth checks first, then
  //    the happy path.
  const orderA = await makeOrder('0661234801');
  await driveToCustomer(orderA);
  check('order A at arrived_customer', orderRow(orderA).status === 'arrived_customer');

  r = await req('anon', 'POST', `/api/admin/orders/${orderA}/confirm-delivery`, {});
  check('#30 unauthenticated → 401', r.status === 401 && r.data.error === 'UNAUTHORIZED', JSON.stringify(r.data));
  r = await req('shop', 'POST', `/api/admin/orders/${orderA}/confirm-delivery`, {});
  check('#30 non-admin (shop) → 403', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/admin/orders/${orderA}/confirm-delivery`, {});
  check('#30 non-admin (courier) → 403', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));
  r = await req('admin', 'POST', '/api/admin/orders/o_does_not_exist/confirm-delivery', {});
  check('#30 missing order → 404', r.status === 404 && r.data.error === 'NOT_FOUND', JSON.stringify(r.data));

  // 4. Happy path: admin confirms delivery with no photo.
  const feeA = orderRow(orderA).delivery_amount;
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/confirm-delivery`, {});
  check('#30 confirm-delivery (no photo) → 200 delivered', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  const afterA = orderRow(orderA);
  check('#30 order A is delivered with delivered_at set', afterA.status === 'delivered' && afterA.delivered_at > 0, JSON.stringify(afterA));
  const stA = dbRead('SELECT * FROM settlements WHERE order_id=?', orderA);
  check('#30 settlement row exists for order A', stA.length === 1, JSON.stringify(stA));
  check('#30 automatic profit: kept_blancoo = the delivery fee', stA.length === 1 && stA[0].kept_blancoo === feeA, `kept=${stA[0]?.kept_blancoo} fee=${feeA}`);
  const auditA = dbRead("SELECT action FROM audit_logs WHERE target='#1001'").map(x => x.action);
  check('#30 audit log records deliver_order', auditA.includes('deliver_order'), JSON.stringify(auditA));
  check('#30 audit log records admin_confirm_delivery', auditA.includes('admin_confirm_delivery'), JSON.stringify(auditA));
  const auditDetail = dbRead("SELECT details FROM audit_logs WHERE action='admin_confirm_delivery' AND target='#1001'")[0];
  check('#30 admin_confirm_delivery audit notes "no photo"', auditDetail && auditDetail.details === 'no photo', JSON.stringify(auditDetail));
  const evA = dbRead("SELECT note FROM order_events WHERE order_id=? AND status='delivered' ORDER BY at DESC LIMIT 1", orderA)[0];
  check('#30 delivered event notes the admin confirmed (no photo)', evA && evA.note.includes('confirmed by admin (no photo)'), JSON.stringify(evA));
  const shopNotifs = await req('shop', 'GET', '/api/notifications');
  check('#30 shop is notified the order was delivered', shopNotifs.data.items.some(n => n.title === 'Order delivered' && n.body.includes('#1001')), JSON.stringify(shopNotifs.data.items.map(n => n.title)));
  const courierNotifs = await req('courier', 'GET', '/api/notifications');
  const cn = courierNotifs.data.items.find(n => n.title === 'Delivery confirmed by the admin');
  check('#30 courier is notified the admin confirmed the delivery', !!cn, JSON.stringify(courierNotifs.data.items.map(n => n.title)));
  check('#30 courier message says no photo was taken', !!cn && cn.body.includes('no photo was taken'), JSON.stringify(cn && cn.body));

  // 5. Wrong stage: already-delivered order A, plus orders at earlier
  //    stages.
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/confirm-delivery`, {});
  check('#30 already-delivered order → 400 WRONG_STAGE', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));
  const orderB = await makeOrder('0661234802');
  // (auto-dispatch: order B is searching at creation — no admin approval)
  await req('admin', 'POST', `/api/admin/orders/${orderB}/assign`, { courierId });
  r = await req('admin', 'POST', `/api/admin/orders/${orderB}/confirm-delivery`, {});
  check('#30 assigned order → 400 WRONG_STAGE', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));
  await req('admin', 'POST', `/api/admin/orders/${orderB}/arrived-shop`, {});
  await req('admin', 'POST', `/api/admin/orders/${orderB}/picked-up`, {});
  r = await req('admin', 'POST', `/api/admin/orders/${orderB}/confirm-delivery`, {});
  check('#30 picked_up order → 400 WRONG_STAGE', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));
  check('#30 wrong-stage attempts did not deliver order B', orderRow(orderB).status === 'picked_up');
  // Stage 1 (D-17, COURIER_BUSY): order B still occupies the courier —
  // finish it so order C can be assigned to the same courier below.
  await req('admin', 'POST', `/api/admin/orders/${orderB}/arrived-customer`, {});
  r = await req('admin', 'POST', `/api/admin/orders/${orderB}/confirm-delivery`, {});
  check('order B finished (frees the courier for order C)', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // 6. Photo exists: order C at arrived_customer with a delivery photo
  //    recorded (set directly — no API path produces photo + arrived
  //    state together, since deliver-photo marks delivered at once).
  //    The server-side guard must refuse even though the stage is right.
  const orderC = await makeOrder('0661234803');
  await driveToCustomer(orderC);
  dbWrite('UPDATE orders SET delivery_photo=? WHERE id=?', 'delivery_proof_test.jpg', orderC);
  r = await req('admin', 'POST', `/api/admin/orders/${orderC}/confirm-delivery`, {});
  check('#30 photo exists → 400 PHOTO_EXISTS', r.status === 400 && r.data.error === 'PHOTO_EXISTS', JSON.stringify(r.data));
  check('#30 PHOTO_EXISTS refusal did not deliver order C', orderRow(orderC).status === 'arrived_customer');
  // control: clearing the photo lets the same order confirm normally.
  // (delivery_photo is NOT NULL — empty string clears it.)
  dbWrite("UPDATE orders SET delivery_photo='' WHERE id=?", orderC);
  r = await req('admin', 'POST', `/api/admin/orders/${orderC}/confirm-delivery`, {});
  check('#30 control: photo cleared → confirm-delivery succeeds', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL NOTES-30-SERVER CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
