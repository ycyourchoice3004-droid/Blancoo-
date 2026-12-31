// Blancoo notes #24–#29 (server side, 22 Dec 2026) — full flow against a
// throwaway DB on a random port (same pattern as test/admin-fixes-22dec.mjs).
// Run: npm test. Exits non-zero on the first failure.
//   #24  support tickets enriched: requester name/phone, current order
//        (number + stage), kind, first message — on /api/support/tickets
//        (admin) and /api/admin/support.
//   #26  admin support contacts list + admin-created ticket on behalf of
//        a courier/shop (subject auto-derived, first message from admin);
//        courier/shop-initiated tickets unchanged.
//   #25  admin-on-behalf stage actions (accept-for-courier, arrived-shop,
//        picked-up, arrived-customer — NO GPS gate on arrived-customer),
//        wrong-state rejections, audit events, guarded delete (non-delivered
//        OK at every stage, delivered refused).
//   #27  GET /api/referral/:code validation; one referral reward per
//        inviter unchanged; registration with empty/unknown code succeeds.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-24-29-server-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3467;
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
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'notes24-admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'Notes24Admin1!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'notes24-admin@blancoo.dz', 'Notes24Admin1!');
  await authed('admin');

  // 2. register + approve one shop and courier1 (the inviter for #27)
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Notes Shop', email: 'notes24-shop@blancoo.dz', phone: '0550111555', password: 'Notes24Shop1@',
    trade_name: 'Notes SARL', shop_name: 'Notes', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-1122334', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'notes24-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'notes24-shop@blancoo.dz', 'Notes24Shop1@');
  await authed('shop');

  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Notes Courier', email: 'notes24-courier1@blancoo.dz', phone: '0550333666', password: 'Notes24Cour1@',
    vehicle: 'motorbike', documents: DOCS,
  }, { captcha: true });
  check('register courier1', r.status === 200, JSON.stringify(r.data));
  const courier1User = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'notes24-courier1@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${courier1User.id}/decide`, { action: 'approve' });
  await loginAs('courier1', 'notes24-courier1@blancoo.dz', 'Notes24Cour1@');
  const me1 = await authed('courier1');
  const courier1Id = me1.data.courier.id;
  const refCode = me1.data.courier.referral_code;
  check('courier1 has a referral code', typeof refCode === 'string' && refCode.startsWith('BLANCOO-'), refCode);
  await req('courier1', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  r = await req('courier1', 'POST', '/api/courier/online', { online: true });
  check('courier1 goes online', r.status === 200 && r.data.online === true, JSON.stringify(r.data));

  // 3. #27 — referral validation endpoint (public, no auth)
  r = await req('anon', 'GET', `/api/referral/${refCode}`);
  check('#27 valid code → valid:true + inviter name', r.status === 200 && r.data.valid === true && r.data.inviter_name === 'Notes Courier', JSON.stringify(r.data));
  r = await req('anon', 'GET', `/api/referral/${refCode.toLowerCase()}`);
  check('#27 code lookup is case-insensitive', r.status === 200 && r.data.valid === true, JSON.stringify(r.data));
  r = await req('anon', 'GET', '/api/referral/BLANCOO-0000');
  check('#27 unknown code → valid:false, no name', r.status === 200 && r.data.valid === false && r.data.inviter_name === null, JSON.stringify(r.data));
  const rewardsFor = () => dbRead("SELECT * FROM rewards WHERE kind='referral' AND courier_id=(SELECT id FROM couriers WHERE user_id=?)", courier1User.id);
  check('#27 no referral reward yet', rewardsFor().length === 0);
  // second courier registers with the code → inviter earns 2000 once
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Notes Courier 2', email: 'notes24-courier2@blancoo.dz', phone: '0550333667', password: 'Notes24Cour2@',
    vehicle: 'motorbike', documents: DOCS, referred_by: refCode,
  }, { captcha: true });
  check('#27 register with a valid code succeeds', r.status === 200, JSON.stringify(r.data));
  let rw = rewardsFor();
  check('#27 inviter earns one 2000 DZD referral reward', rw.length === 1 && rw[0].amount === 2000, JSON.stringify(rw));
  // third courier, same code → no second reward (one per inviter, unchanged)
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Notes Courier 3', email: 'notes24-courier3@blancoo.dz', phone: '0550333668', password: 'Notes24Cour3@',
    vehicle: 'motorbike', documents: DOCS, referred_by: refCode,
  }, { captcha: true });
  check('#27 second referee with the same code still registers', r.status === 200, JSON.stringify(r.data));
  check('#27 one referral reward per inviter (no second payout)', rewardsFor().length === 1);
  // empty code → registers fine, no reward
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Notes Courier 4', email: 'notes24-courier4@blancoo.dz', phone: '0550333669', password: 'Notes24Cour4@',
    vehicle: 'motorbike', documents: DOCS,
  }, { captcha: true });
  check('#27 register with no code succeeds', r.status === 200, JSON.stringify(r.data));
  check('#27 no code → no reward', rewardsFor().length === 1);
  // unknown code → registers fine, no reward
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Notes Courier 5', email: 'notes24-courier5@blancoo.dz', phone: '0550333670', password: 'Notes24Cour5@',
    vehicle: 'motorbike', documents: DOCS, referred_by: 'BLANCOO-0000',
  }, { captcha: true });
  check('#27 register with an unknown code succeeds (no reward)', r.status === 200, JSON.stringify(r.data));
  check('#27 unknown code → no reward', rewardsFor().length === 1);

  // 4. Order A: shop creates (searching at creation, auto-dispatch),
  //    admin accepts for courier1 (from 'searching' — the same state the
  //    courier's own accept makes).
  r = await req('shop', 'POST', '/api/orders', orderBody('0661234701'));
  check('create order A', r.status === 200, JSON.stringify(r.data));
  const orderA = r.data.id, orderACode = r.data.delivery_code;
  check('order A is #1001', r.data.number === '#1001', r.data.number);
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/accept-for-courier`, { courierId: courier1Id });
  check('#25 accept-for-courier from searching → assigned', r.status === 200 && r.data.status === 'assigned' && r.data.courier === 'Notes Courier', JSON.stringify(r.data));
  const acceptedCount = dbRead('SELECT accepted_count AS c FROM couriers WHERE id=?', courier1Id)[0].c;
  check('#25 accept-for-courier increments accepted_count like courier accept', acceptedCount === 1, String(acceptedCount));
  const evA = dbRead("SELECT note FROM order_events WHERE order_id=? AND status='assigned' ORDER BY at DESC LIMIT 1", orderA)[0];
  check('#25 accept event notes the admin acted on behalf', evA && evA.note.includes('on behalf of'), JSON.stringify(evA));

  // 5. #24 + #26 — while order A is assigned to courier1.
  r = await req('courier1', 'POST', '/api/support/tickets', { subject: 'Client injoignable', message: 'Le client ne répond pas au téléphone, que faire ?', kind: 'order', orderId: orderA });
  check('courier1 opens a ticket (flow unchanged)', r.status === 200 && r.data.id, JSON.stringify(r.data));
  const ticketId = r.data.id;
  r = await req('admin', 'GET', '/api/support/tickets');
  const tk = r.data.items.find(t => t.id === ticketId);
  check('#24 admin ticket list: requester name + phone', tk && tk.requester_name === 'Notes Courier' && tk.requester_phone === '0550333666', JSON.stringify(tk));
  check('#24 admin ticket list: current order number + stage', tk && tk.current_order_number === '#1001' && tk.current_order_status === 'assigned', JSON.stringify(tk));
  check('#24 admin ticket list: kind + first message excerpt', tk && tk.kind === 'order' && tk.first_message && tk.first_message.includes('ne répond pas'), JSON.stringify(tk));
  r = await req('admin', 'GET', '/api/admin/support');
  const tk2 = r.data.items.find(t => t.id === ticketId);
  check('#24 admin support threads enriched too', tk2 && tk2.requester_name === 'Notes Courier' && tk2.current_order_number === '#1001' && tk2.first_message && tk2.first_message.includes('ne répond pas'), JSON.stringify(tk2));
  r = await req('admin', 'GET', '/api/admin/support/contacts');
  const cc = r.data.items.find(c => c.user_id === courier1User.id);
  const sc = r.data.items.find(c => c.user_id === shopUser.id);
  check('#26 contacts: courier listed with role/phone/status/current order', cc && cc.role === 'courier' && cc.phone === '0550333666' && cc.status === 'approved' && cc.current_order_number === '#1001' && cc.current_order_status === 'assigned', JSON.stringify(cc));
  check('#26 contacts: shop listed with current order', sc && sc.role === 'shop' && sc.current_order_number === '#1001', JSON.stringify(sc));
  r = await req('admin', 'GET', '/api/admin/support/contacts?search=Courier');
  check('#26 contacts: search by name', r.status === 200 && r.data.items.length >= 1 && r.data.items.every(c => c.name.includes('Courier')), JSON.stringify(r.data.items.map(c => c.name)));
  r = await req('admin', 'GET', '/api/admin/support/contacts?search=0550333666');
  check('#26 contacts: search by phone', r.status === 200 && r.data.items.some(c => c.user_id === courier1User.id), JSON.stringify(r.data.items.map(c => c.name)));
  // admin opens a ticket ON BEHALF of courier1 — no subject given
  const adminMsg = 'Vous êtes en retard sur la commande #1001, tout va bien ?';
  r = await req('admin', 'POST', '/api/support/tickets', { user_id: courier1User.id, message: adminMsg });
  check('#26 admin creates a ticket for the courier (no subject)', r.status === 200 && r.data.id, JSON.stringify(r.data));
  const adminTicketId = r.data.id;
  r = await req('admin', 'GET', `/api/support/tickets/${adminTicketId}/messages`);
  check('#26 admin ticket: first message is from the admin', r.status === 200 && r.data.messages.length === 1 && r.data.messages[0].sender_role === 'admin' && r.data.messages[0].body === adminMsg, JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/support/tickets');
  const atk = r.data.items.find(t => t.id === adminTicketId);
  check('#26 admin ticket: subject auto-derived from the message', atk && atk.subject === adminMsg.slice(0, 80), JSON.stringify(atk && atk.subject));
  check('#26 admin ticket: kind is admin_message', atk && atk.kind === 'admin_message', JSON.stringify(atk && atk.kind));
  // admin creates via role + user_ref (email)
  r = await req('admin', 'POST', '/api/support/tickets', { role: 'courier', user_ref: 'notes24-courier1@blancoo.dz', message: 'Second message from the admin' });
  check('#26 admin creates a ticket via role + user_ref', r.status === 200 && r.data.id, JSON.stringify(r.data));
  r = await req('admin', 'POST', '/api/support/tickets', { user_id: 'u_does_not_exist', message: 'hello' });
  check('#26 admin ticket for an unknown user → 404', r.status === 404, JSON.stringify(r.data));
  r = await req('admin', 'POST', '/api/support/tickets', { user_id: courier1User.id, message: '   ' });
  check('#26 admin ticket with an empty message → 400', r.status === 400, JSON.stringify(r.data));
  r = await req('admin', 'POST', '/api/support/tickets', { user_id: (await req('admin', 'GET', '/api/me')).data.user.id, message: 'hello' });
  check('#26 admin ticket for an admin user → 400', r.status === 400, JSON.stringify(r.data));

  // 6. #25 — admin-on-behalf stage actions on order A.
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/accept-for-courier`, {});
  check('#25 accept-for-courier on an assigned order confirms (stays assigned)', r.status === 200 && r.data.status === 'assigned' && r.data.already_assigned === true, JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/arrived-shop`, {});
  check('#25 admin arrived-shop: assigned → arrived_shop', r.status === 200 && r.data.status === 'arrived_shop', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/arrived-shop`, {});
  check('#25 admin arrived-shop again → 400 WRONG_STAGE', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/accept-for-courier`, {});
  check('#25 accept-for-courier past assigned → 400 WRONG_STAGE', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/picked-up`, {});
  check('#25 admin picked-up: arrived_shop → picked_up', r.status === 200 && r.data.status === 'picked_up', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/picked-up`, {});
  check('#25 admin picked-up again → 400 WRONG_STAGE', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));
  // NO GPS gate: wipe the courier's GPS — the courier's own stage call
  // must now fail GPS_REQUIRED, while the admin call must still succeed.
  dbWrite('UPDATE couriers SET last_lat=NULL, last_lng=NULL, last_gps_at=NULL WHERE id=?', courier1Id);
  r = await req('courier1', 'POST', `/api/courier/orders/${orderA}/stage`, { stage: 'arrived_customer' });
  check('#25 control: courier arrived-customer without GPS → 400 GPS_REQUIRED', r.status === 400 && r.data.error === 'GPS_REQUIRED', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/arrived-customer`, {});
  check('#25 admin arrived-customer: picked_up → arrived_customer, no GPS gate', r.status === 200 && r.data.status === 'arrived_customer', JSON.stringify(r.data));
  const evArr = dbRead("SELECT note FROM order_events WHERE order_id=? AND status='arrived_customer' ORDER BY at DESC LIMIT 1", orderA)[0];
  check('#25 arrived-customer event notes the admin acted on behalf', evArr && evArr.note.includes('admin on behalf of'), JSON.stringify(evArr));
  const auditActions = dbRead("SELECT action FROM audit_logs WHERE target LIKE '#1001%'").map(x => x.action);
  for (const a of ['accept_order_for_courier', 'admin_arrived_shop', 'admin_picked_up', 'admin_arrived_customer']) {
    check(`#25 audit log records ${a}`, auditActions.includes(a), JSON.stringify(auditActions));
  }
  // deliver (courier, plain — photo delivery is covered elsewhere), then
  // the guarded delete must refuse a delivered order.
  r = await req('courier1', 'POST', `/api/courier/orders/${orderA}/deliver`, { code: orderACode });
  check('courier delivers order A', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/delete`, {});
  check('#25 delivered order CANNOT be deleted', r.status === 400 && r.data.error === 'CANNOT_DELETE', JSON.stringify(r.data));

  // 7. #25 — guarded delete at every non-delivered stage.
  async function makeOrder(phone) {
    const c = await req('shop', 'POST', '/api/orders', orderBody(phone));
    if (c.status !== 200) throw new Error('create order failed: ' + JSON.stringify(c.data));
    return c.data.id;
  }
  // 25 Dec 2026 (auto-dispatch): orders are 'searching' at creation —
  // approve() now just verifies the broadcast state.
  async function approve(id) {
    const d = await req('admin', 'GET', `/api/admin/orders/${id}`);
    if (d.data?.order?.status !== 'searching') throw new Error('order not searching after create: ' + JSON.stringify(d.data));
  }
  async function adminAssign(id) {
    const a = await req('admin', 'POST', `/api/admin/orders/${id}/assign`, { courierId: courier1Id });
    if (a.status !== 200) throw new Error('admin assign failed: ' + JSON.stringify(a.data));
  }
  async function deletedEverywhere(id, label) {
    const d = await req('admin', 'GET', `/api/admin/orders/${id}`);
    check(`${label}: gone from admin detail (404)`, d.status === 404, JSON.stringify(d.data));
    const own = await req('courier1', 'GET', '/api/courier/orders');
    check(`${label}: gone from the courier app`, own.status === 200 && !own.data.items.some(o => o.id === id));
    const so = await req('shop', 'GET', '/api/orders');
    check(`${label}: gone from the shop app`, so.status === 200 && !so.data.items.some(o => o.id === id));
  }
  // pending_admin (legacy — inserted directly, pre-deploy shape:
  // new orders are born 'searching' now)
  let oid = await makeOrder('0661234702');
  dbWrite("UPDATE orders SET status='pending_admin' WHERE id=?", oid);
  r = await req('admin', 'POST', `/api/admin/orders/${oid}/delete`, {});
  check('#25 delete pending_admin order', r.status === 200, JSON.stringify(r.data));
  await deletedEverywhere(oid, '#25 delete pending_admin');
  // searching
  oid = await makeOrder('0661234703');
  await approve(oid);
  r = await req('admin', 'POST', `/api/admin/orders/${oid}/delete`, {});
  check('#25 delete searching order', r.status === 200, JSON.stringify(r.data));
  await deletedEverywhere(oid, '#25 delete searching');
  // assigned
  oid = await makeOrder('0661234704');
  await approve(oid);
  await adminAssign(oid);
  r = await req('admin', 'POST', `/api/admin/orders/${oid}/delete`, {});
  check('#25 delete assigned order', r.status === 200, JSON.stringify(r.data));
  await deletedEverywhere(oid, '#25 delete assigned');
  // arrived_shop
  oid = await makeOrder('0661234705');
  await approve(oid);
  await adminAssign(oid);
  await req('admin', 'POST', `/api/admin/orders/${oid}/arrived-shop`, {});
  r = await req('admin', 'POST', `/api/admin/orders/${oid}/delete`, {});
  check('#25 delete arrived_shop order', r.status === 200, JSON.stringify(r.data));
  await deletedEverywhere(oid, '#25 delete arrived_shop');
  // picked_up
  oid = await makeOrder('0661234706');
  await approve(oid);
  await adminAssign(oid);
  await req('admin', 'POST', `/api/admin/orders/${oid}/arrived-shop`, {});
  await req('admin', 'POST', `/api/admin/orders/${oid}/picked-up`, {});
  r = await req('admin', 'POST', `/api/admin/orders/${oid}/delete`, {});
  check('#25 delete picked_up order', r.status === 200, JSON.stringify(r.data));
  await deletedEverywhere(oid, '#25 delete picked_up');
  // arrived_customer
  oid = await makeOrder('0661234707');
  await approve(oid);
  await adminAssign(oid);
  await req('admin', 'POST', `/api/admin/orders/${oid}/arrived-shop`, {});
  await req('admin', 'POST', `/api/admin/orders/${oid}/picked-up`, {});
  await req('admin', 'POST', `/api/admin/orders/${oid}/arrived-customer`, {});
  r = await req('admin', 'POST', `/api/admin/orders/${oid}/delete`, {});
  check('#25 delete arrived_customer order', r.status === 200, JSON.stringify(r.data));
  await deletedEverywhere(oid, '#25 delete arrived_customer');
  // cancelled
  oid = await makeOrder('0661234708');
  await approve(oid);
  await req('admin', 'POST', `/api/admin/orders/${oid}/cancel`, { reason: 'test cancel' });
  r = await req('admin', 'POST', `/api/admin/orders/${oid}/delete`, {});
  check('#25 delete cancelled order', r.status === 200, JSON.stringify(r.data));
  await deletedEverywhere(oid, '#25 delete cancelled');
  // audit + notifications for a delete
  const delAudits = dbRead("SELECT * FROM audit_logs WHERE action='admin_delete_order'");
  check('#25 audit log records the deletes', delAudits.length >= 7, String(delAudits.length));
  const shopNotifs = await req('shop', 'GET', '/api/notifications');
  check('#25 shop is notified of a delete', shopNotifs.data.items.some(n => n.title === 'Order deleted'), JSON.stringify(shopNotifs.data.items.map(n => n.title)));
  const courierNotifs = await req('courier1', 'GET', '/api/notifications');
  check('#25 courier is notified of a delete', courierNotifs.data.items.some(n => n.title === 'Order deleted'), JSON.stringify(courierNotifs.data.items.map(n => n.title)));
  // delete of a missing order → 404
  r = await req('admin', 'POST', '/api/admin/orders/o_does_not_exist/delete', {});
  check('#25 delete of a missing order → 404', r.status === 404, JSON.stringify(r.data));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL NOTES-24-29-SERVER CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
