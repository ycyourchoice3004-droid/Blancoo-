// Blancoo auto-dispatch test — point 4 (25 Dec 2026).
// A new order goes straight to the broadcast pool ('searching', no admin
// approval): it is offered to ALL online couriers, the FIRST courier to
// accept takes it (atomic — the loser gets ORDER_TAKEN), an order with no
// courier online stays pending and visible to the admin, and the accepting
// courier can cancel before pickup (back to the pool) but not after.
// Run: node test/auto-dispatch.mjs  (from a SCRATCH copy of the repo, never prod)
// Exits non-zero on the first failure; prints PASS lines otherwise.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-auto-dispatch-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3474;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-for-auto-dispatch-only';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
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
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));
const orderBody = {
  customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
  customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
  customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1200, prep_minutes: 20,
};

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // ---- setup: admin + shop + two couriers, all approved ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Dispatch Shop', email: 'dispatch-shop@blancoo.dz', phone: '0550111222', password: 'DispatchShop1@',
    trade_name: 'Dispatch SARL', shop_name: 'Dispatch', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'dispatch-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'dispatch-shop@blancoo.dz', 'DispatchShop1@');
  await authed('shop');
  for (const [role, name, email, phone] of [
    ['courierA', 'Dispatch Livreur A', 'dispatch-courier-a@blancoo.dz', '0550333555'],
    ['courierB', 'Dispatch Livreur B', 'dispatch-courier-b@blancoo.dz', '0550333666'],
  ]) {
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name, email, phone, password: 'DispatchCour1@', vehicle: 'motorbike', documents: docs,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === email);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, email, 'DispatchCour1@');
    await authed(role);
    await req(role, 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
    r = await req(role, 'POST', '/api/courier/online', { online: true });
    check(`${role} goes online`, r.status === 200 && r.data.online === true);
  }

  // ---- (b) NO courier online: the order stays pending and visible ----
  await req('courierA', 'POST', '/api/courier/online', { online: false });
  await req('courierB', 'POST', '/api/courier/online', { online: false });
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234700' });
  check('(b) order created with no courier online -> 200, status searching', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const lonelyId = r.data.id;
  r = await req('admin', 'GET', '/api/admin/orders?status=searching');
  check('(b) no-courier order stays pending and visible to the admin', r.status === 200 && r.data.items.some(o => o.id === lonelyId), JSON.stringify(r.data.items.map(o => o.id)));
  r = await req('admin', 'GET', '/api/admin/stats');
  check('(b) admin stats counts the waiting broadcast order', r.status === 200 && r.data.searchingOrders >= 1, JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${lonelyId}/decide`, { approve: true });
  check('(b) admin decide is not the path any more (searching -> 400 WRONG_STATE)', r.status === 400 && r.data.error === 'WRONG_STATE', JSON.stringify(r.data));
  const statsA0 = await req('courierA', 'GET', '/api/courier/stats');
  check('(b) no offer counted while nobody was online', statsA0.data.offered_count === 0, JSON.stringify(statsA0.data));
  // couriers come back online (GPS re-shared first — go-online needs fresh GPS)
  for (const role of ['courierA', 'courierB']) {
    await req(role, 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
    r = await req(role, 'POST', '/api/courier/online', { online: true });
    check(`${role} back online`, r.status === 200 && r.data.online === true);
  }

  // ---- (a) ACCEPT RACE: two couriers accept the same broadcast order ----
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234701' });
  check('(a) race order created searching', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const raceId = r.data.id;
  const statsA = await req('courierA', 'GET', '/api/courier/stats');
  const statsB = await req('courierB', 'GET', '/api/courier/stats');
  check('(a) broadcast: both online couriers were offered the order', statsA.data.offered_count === 1 && statsB.data.offered_count === 1, JSON.stringify({ a: statsA.data.offered_count, b: statsB.data.offered_count }));
  const [accA, accB] = await Promise.all([
    req('courierA', 'POST', `/api/courier/orders/${raceId}/accept`),
    req('courierB', 'POST', `/api/courier/orders/${raceId}/accept`),
  ]);
  const wins = [accA, accB].filter(x => x.status === 200).length;
  const losses = [accA, accB].filter(x => x.status === 409 && x.data.error === 'ORDER_TAKEN').length;
  check('(a) accept race: exactly one courier wins, the other gets ORDER_TAKEN', wins === 1 && losses === 1, JSON.stringify([accA.status, accB.status]));
  const winnerRole = accA.status === 200 ? 'courierA' : 'courierB';
  const loserRole = winnerRole === 'courierA' ? 'courierB' : 'courierA';
  const winnerName = winnerRole === 'courierA' ? 'Dispatch Livreur A' : 'Dispatch Livreur B';
  r = await req('admin', 'GET', `/api/admin/orders/${raceId}`);
  check('(a) order assigned to the winning courier only', r.status === 200 && r.data.order.status === 'assigned' && r.data.order.courier_name === winnerName, JSON.stringify(r.data.order));

  // ---- (c) CANCEL BEFORE PICKUP: back to the broadcast pool ----
  r = await req(winnerRole, 'POST', `/api/courier/orders/${raceId}/cancel`, {});
  check('(c) accepting courier cancels before pickup -> 200', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${raceId}`);
  check('(c) cancelled order is back in the broadcast pool (searching, unassigned)', r.status === 200 && r.data.order.status === 'searching' && r.data.order.courier_id === null, JSON.stringify(r.data.order));
  r = await req(loserRole, 'GET', '/api/courier/available-orders');
  check('(c) returned order is offered again to other couriers', r.status === 200 && r.data.items.some(o => o.id === raceId), JSON.stringify(r.data.items.map(o => o.id)));
  r = await req(loserRole, 'POST', `/api/courier/orders/${raceId}/accept`);
  check('(c) another courier can take the returned order', r.status === 200, JSON.stringify(r.data));

  // ---- (d) CANCEL AFTER PICKUP: refused ----
  r = await req(winnerRole, 'POST', `/api/courier/orders/${raceId}/cancel`, {});
  check('(d) a courier who does not hold the order cannot cancel it (404)', r.status === 404 && r.data.error === 'NOT_FOUND', JSON.stringify(r.data));
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — the loser's
  // last shared GPS is at the customer, so the shop position is sent
  // with the stage call.
  r = await req(loserRole, 'POST', `/api/courier/orders/${raceId}/stage`, { stage: 'arrived_shop', lat: 35.6969, lng: -0.6331 });
  check('(d) stage arrived_shop', r.status === 200, JSON.stringify(r.data));
  r = await req(loserRole, 'POST', `/api/courier/orders/${raceId}/stage`, { stage: 'picked_up' });
  check('(d) stage picked_up', r.status === 200, JSON.stringify(r.data));
  r = await req(loserRole, 'POST', `/api/courier/orders/${raceId}/cancel`, {});
  check('(d) cancel after pickup is refused', r.status === 400 && r.data.error === 'CANNOT_CANCEL', JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${raceId}`);
  check('(d) order still picked_up after refused cancel', r.status === 200 && r.data.order.status === 'picked_up', JSON.stringify(r.data.order?.status));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL AUTO-DISPATCH TESTS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
