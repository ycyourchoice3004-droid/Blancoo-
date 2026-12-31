// Blancoo FINAL Phase 13 — failure-case + auth + known-gap verification suite.
// Run: node test/final-phase13.mjs  (from a SCRATCH copy of the repo, never prod)
// Port 3471 (unique — parallel workers use 3457/3459). Exits non-zero on ANY
// failed check. This is the MERGED suite (Phase 13 fixes, 20 Dec 2026): the
// 13 fixed gaps assert the fixed behaviour and must PASS. The A6
// (session rotation) and A7 (email verification) gaps were closed by
// CLOSURE 1 (20 Dec 2026): their checks now assert the fixed behaviour. F3 asserts the
// idempotency-key fix (both submits carry the same key) plus backward
// compatibility (no key -> two orders, as before). `verify()` checks confirm
// a stated fact (PASS = the claim is true). The original Worker 9 file is
// kept untouched at hidden_files/master-program/test-final-phase13.mjs.
// Evidence for every check is printed inline; the report consumes this output.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-final13-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3471;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-123';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
fs.rmSync('./data/outbox', { recursive: true, force: true });
// NOTE: src/util.js freezes process.env into `config` at import time and
// static imports run before this module body sets the test env — so util
// is imported dynamically, AFTER the env above.
const { verifyCode } = await import('../src/util.js');

const BASE = `http://localhost:${PORT}`;
let failures = 0;
let passes = 0;
function check(name, cond, extra = '') {
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}
function verify(name, cond, extra = '') {
  if (cond) { passes++; console.log(`PASS  [verify] ${name}`); }
  else { failures++; console.error(`FAIL  [verify] ${name} ${extra}`); }
}
function note(name, extra = '') { console.log(`NOTE  ${name} ${extra}`); }

const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, forwardedFor = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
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
function openDb(ro = true) { return new DatabaseSync(DB, { readOnly: ro }); }
function dbGet(sql, ...args) { const db = openDb(); try { return db.prepare(sql).get(...args); } finally { db.close(); } }
function dbAll(sql, ...args) { const db = openDb(); try { return db.prepare(sql).all(...args); } finally { db.close(); } }
function dbRun(sql, ...args) { const db = openDb(false); try { return db.prepare(sql).run(...args); } finally { db.close(); } }

const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const allDocs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));
const orderBody = {
  customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
  customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
  customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1500,
  items: ['sandwich', 'pizza'], prep_minutes: 20,
};
async function makeOrder(role = 'shop', overrides = {}) {
  return req(role, 'POST', '/api/orders', { ...orderBody, ...overrides });
}
// 25 Dec 2026 (auto-dispatch): new orders are 'searching' at creation —
// no admin approval step. approveOrder now just verifies the broadcast
// state (kept as a helper so the call sites read unchanged).
async function approveOrder(id) {
  const d = await req('admin', 'GET', `/api/admin/orders/${id}`);
  if (d.data?.order?.status !== 'searching') throw new Error('order not searching after create: ' + JSON.stringify(d.data));
  return d;
}
async function deliverFlow(orderId, courierRole = 'courier', code = null) {
  await req(courierRole, 'POST', `/api/courier/orders/${orderId}/accept`);
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — the stage calls
  // carry the position: at the shop for arrived_shop, at the customer
  // for arrived_customer.
  for (const [stage, gps] of [['arrived_shop', { lat: 35.6969, lng: -0.6331 }], ['picked_up', { lat: 35.6969, lng: -0.6331 }], ['arrived_customer', { lat: 35.6892, lng: -0.5843 }]]) {
    await req(courierRole, 'POST', `/api/courier/orders/${orderId}/stage`, { stage, lat: gps.lat, lng: gps.lng });
  }
  // 31 Dec 2026 (Stage 5): the real per-order code verifies the delivery.
  return req(courierRole, 'POST', `/api/courier/orders/${orderId}/deliver`, { code });
}

await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // ---------- setup: admin + shop A (GPS) + shop B (no GPS) + couriers A/B ----------
  let r = await req('anon', 'GET', '/api/health');
  check('F0 health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('F0 setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');

  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Boutique A', email: 'shop-a@blancoo.dz', phone: '0550111222', password: 'ShopA@2026',
    trade_name: 'Boutique A', shop_name: 'Shop A', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('F0 register shop A (GPS)', r.status === 200, JSON.stringify(r.data));
  // Shop B registers WITHOUT GPS (allowed at registration now)
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Boutique B', email: 'shop-b@blancoo.dz', phone: '0550111333', password: 'ShopB@2026',
    trade_name: 'Boutique B', shop_name: 'Shop B', street: 'Rue X, Oran', commune: 'Oran',
    register_number: '16/00-9999999', specialty: 'fastfood',
  }, { captcha: true });
  check('F0 register shop B (no GPS)', r.status === 200, JSON.stringify(r.data));
  const accts = await req('admin', 'GET', '/api/admin/accounts?role=merchant');
  for (const u of accts.data.items.filter(u => u.email.endsWith('@blancoo.dz'))) {
    await req('admin', 'POST', `/api/admin/accounts/${u.id}/decide`, { action: 'approve' });
  }
  await loginAs('shop', 'shop-a@blancoo.dz', 'ShopA@2026');
  await authed('shop');
  await loginAs('shopB', 'shop-b@blancoo.dz', 'ShopB@2026');
  await authed('shopB');

  async function registerCourier(role, email, phone, extra = {}) {
    const res = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: 'Livreur ' + role, email, phone, password: 'Cour@2026!',
      vehicle: 'motorbike', documents: allDocs, ...extra,
    }, { captcha: true });
    return res;
  }
  r = await registerCourier('courier', 'courier-a@blancoo.dz', '0550333555');
  check('F0 register courier A', r.status === 200, JSON.stringify(r.data));
  r = await registerCourier('courier2', 'courier-b@blancoo.dz', '0550333666');
  check('F0 register courier B', r.status === 200, JSON.stringify(r.data));
  const cAccts = await req('admin', 'GET', '/api/admin/accounts?role=courier');
  for (const u of cAccts.data.items.filter(u => u.email.endsWith('@blancoo.dz'))) {
    await req('admin', 'POST', `/api/admin/accounts/${u.id}/decide`, { action: 'approve' });
  }
  await loginAs('courier', 'courier-a@blancoo.dz', 'Cour@2026!');
  await authed('courier');
  await loginAs('courier2', 'courier-b@blancoo.dz', 'Cour@2026!');
  await authed('courier2');
  await req('courier', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
  await req('courier', 'POST', '/api/courier/online', { online: true });
  await req('courier2', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
  await req('courier2', 'POST', '/api/courier/online', { online: true });

  // ---------- F1 slow network: drip-fed body still completes ----------
  {
    const body = JSON.stringify({ ...orderBody, customer_phone: '0661000001' });
    const res = await new Promise((resolve, reject) => {
      const q = http.request({ host: 'localhost', port: PORT, path: '/api/orders', method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: jars.get('shop').cookie, 'x-csrf-token': jars.get('shop').csrf } },
        (resp) => { let d = ''; resp.on('data', c => d += c); resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(d || '{}') })); });
      q.on('error', reject);
      const parts = [body.slice(0, 60), body.slice(60, 140), body.slice(140)];
      let i = 0;
      const tick = () => { if (i < parts.length) { q.write(parts[i++]); setTimeout(tick, 300); } else q.end(); };
      tick();
    });
    check('F1 slow network: drip-fed body (300ms/chunk) still creates order', res.status === 200 && !!res.data.id, JSON.stringify(res.data).slice(0, 200));
  }

  // ---------- F2 internet cut mid-request: server survives, no partial order ----------
  {
    const before = dbGet('SELECT COUNT(*) AS c FROM orders').c;
    await new Promise((resolve) => {
      const q = http.request({ host: 'localhost', port: PORT, path: '/api/orders', method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: jars.get('shop').cookie, 'x-csrf-token': jars.get('shop').csrf } });
      q.on('error', () => resolve());
      q.write('{"customer_name": "Cu');
      setTimeout(() => { q.destroy(); resolve(); }, 150);
    });
    await new Promise(r2 => setTimeout(r2, 400));
    const h = await req('anon', 'GET', '/api/health');
    const after = dbGet('SELECT COUNT(*) AS c FROM orders').c;
    check('F2 cut mid-request: server still answers health', h.status === 200 && h.data.ok);
    check('F2 cut mid-request: no partial order created', after === before, `before=${before} after=${after}`);
  }

  // ---------- F3 duplicate submit: same idempotency key twice ----------
  // Phase 13 fix: a client-supplied idempotency key makes the repeat return
  // the ORIGINAL order (same id + number), not a second order. The key is
  // optional — without it, two identical submits still create two orders
  // (backward compatibility, checked right after).
  {
    const before = dbGet('SELECT COUNT(*) AS c FROM orders WHERE shop_id=(SELECT id FROM shops WHERE user_id=(SELECT id FROM users WHERE email=?))', 'shop-a@blancoo.dz').c;
    const [a, b] = await Promise.all([
      makeOrder('shop', { customer_phone: '0661000002', idempotency_key: 'f3-double-submit-1' }),
      makeOrder('shop', { customer_phone: '0661000002', idempotency_key: 'f3-double-submit-1' }),
    ]);
    const after = dbGet('SELECT COUNT(*) AS c FROM orders WHERE shop_id=(SELECT id FROM shops WHERE user_id=(SELECT id FROM users WHERE email=?))', 'shop-a@blancoo.dz').c;
    check('F3 duplicate submit with same idempotency key creates one order only', after === before + 1 && a.status === 200 && b.status === 200 && a.data.id === b.data.id && a.data.number === b.data.number, `statuses=${a.status},${b.status} numbers=${a.data.number},${b.data.number} count ${before}->${after}`);
    // PR #35 (26 Dec 2026): the no-key double-submit fallback CHANGED
    // this behaviour on purpose — two identical submits without a key,
    // within 60 s, now replay the ORIGINAL order (one order, not two),
    // so 5 fast taps cannot create 5 orders. The old "backward
    // compatible" expectation (two orders) is superseded; the check now
    // asserts the new intended behaviour. The protection stays untouched.
    const before2 = dbGet('SELECT COUNT(*) AS c FROM orders WHERE shop_id=(SELECT id FROM shops WHERE user_id=(SELECT id FROM users WHERE email=?))', 'shop-a@blancoo.dz').c;
    const [c1, c2] = await Promise.all([makeOrder('shop', { customer_phone: '0661000005' }), makeOrder('shop', { customer_phone: '0661000005' })]);
    const after2 = dbGet('SELECT COUNT(*) AS c FROM orders WHERE shop_id=(SELECT id FROM shops WHERE user_id=(SELECT id FROM users WHERE email=?))', 'shop-a@blancoo.dz').c;
    check('F3 no idempotency key: two identical submits within 60 s create one order (replayed, PR #35)', after2 === before2 + 1 && c1.data.id === c2.data.id, `count ${before2}->${after2} numbers=${c1.data.number},${c2.data.number}`);
  }

  // ---------- F4 session expiry: expired + forged tokens -> 401 ----------
  {
    const { makeToken, tokenHash } = await import('../src/util.js');
    const adminId = dbGet("SELECT id FROM users WHERE email='admin@blancoo.dz'").id;
    const expiredToken = makeToken();
    dbRun('INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?,?)',
      'se_expired', tokenHash(expiredToken), adminId, Date.now() - 1000, Date.now() - 8 * 86400 * 1000);
    const res = await fetch(BASE + '/api/me', { headers: { Cookie: `blancoo_session=${expiredToken}` } });
    check('F4 expired session cookie -> 401', res.status === 401, `status=${res.status}`);
    const goodToken = makeToken();
    const forged = goodToken.slice(0, -1) + (goodToken.slice(-1) === 'a' ? 'b' : 'a');
    const res2 = await fetch(BASE + '/api/me', { headers: { Cookie: `blancoo_session=${forged}` } });
    check('F4 forged session signature -> 401', res2.status === 401, `status=${res2.status}`);
    const res3 = await fetch(BASE + '/api/me', { headers: { Cookie: 'blancoo_session=not-a-token' } });
    check('F4 malformed session token -> 401', res3.status === 401, `status=${res3.status}`);
    dbRun('DELETE FROM sessions WHERE id=?', 'se_expired');
  }

  // ---------- F5 GPS unavailable: no customer GPS -> error, no invented price ----------
  {
    const before = dbGet('SELECT COUNT(*) AS c FROM orders').c;
    r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661000003', customer_lat: undefined, customer_lng: undefined });
    check('F5 order without customer GPS -> 400 GPS_OUT_OF_ORAN', r.status === 400 && r.data.error === 'GPS_OUT_OF_ORAN', JSON.stringify(r.data));
    r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661000003', customer_lat: 35.6892, customer_lng: undefined });
    check('F5 order with lat but no lng -> 400', r.status === 400, JSON.stringify(r.data));
    const after = dbGet('SELECT COUNT(*) AS c FROM orders').c;
    check('F5 no order row created without GPS (no invented price)', after === before, `before=${before} after=${after}`);
    r = await makeOrder('shopB', { customer_phone: '0661000004' });
    check('F5 shop without GPS cannot create order -> 400 SHOP_GPS_REQUIRED', r.status === 400 && r.data.error === 'SHOP_GPS_REQUIRED', JSON.stringify(r.data));
  }

  // ---------- F6 order cancel: merchant + admin, with reason ----------
  {
    const o1 = await makeOrder('shop', { customer_phone: '0661000011' });
    r = await req('shop', 'POST', `/api/orders/${o1.data.id}/cancel`, { reason: 'customer changed mind' });
    const v1 = await req('shop', 'GET', `/api/orders/${o1.data.id}`);
    check('F6 merchant cancels searching order', r.status === 200 && v1.data.order.status === 'cancelled', JSON.stringify(v1.data.order?.status));
    const o2 = await makeOrder('shop', { customer_phone: '0661000012' });
    await approveOrder(o2.data.id);
    r = await req('shop', 'POST', `/api/orders/${o2.data.id}/cancel`, { reason: 'too slow' });
    check('F6 merchant cancels searching order', r.status === 200, JSON.stringify(r.data));
    const o3 = await makeOrder('shop', { customer_phone: '0661000013' });
    await approveOrder(o3.data.id);
    await deliverFlow(o3.data.id, 'courier', o3.data.delivery_code);
    r = await req('shop', 'POST', `/api/orders/${o3.data.id}/cancel`, {});
    check('F6 merchant cannot cancel delivered order -> 400', r.status === 400 && r.data.error === 'CANNOT_CANCEL', JSON.stringify(r.data));
    const o4 = await makeOrder('shop', { customer_phone: '0661000014' });
    r = await req('admin', 'POST', `/api/admin/orders/${o4.data.id}/cancel`, { reason: 'No courier available' });
    const v4 = await req('admin', 'GET', `/api/admin/orders/${o4.data.id}`);
    const evNote = (v4.data.order.events || []).find(e => e.status === 'cancelled')?.note || '';
    check('F6 admin cancels with reason, reason stored on event', r.status === 200 && evNote.includes('No courier available'), `event note=${evNote}`);
    const notifs = await req('shop', 'GET', '/api/notifications');
    const n = (notifs.data.items || []).find(x => x.title === 'Order cancelled' && x.body.includes('No courier available'));
    check('F6 admin cancel reason reaches shop notification', !!n, `found=${!!n}`);
  }

  // ---------- F7 courier reject/decline ----------
  {
    const o = await makeOrder('shop', { customer_phone: '0661000021' });
    await approveOrder(o.data.id);
    r = await req('courier2', 'POST', `/api/courier/orders/${o.data.id}/decline`, {});
    const avail = await req('courier2', 'GET', '/api/courier/available-orders');
    const stillThere = (avail.data.items || []).some(x => x.id === o.data.id);
    check('F7 courier decline -> 200 and order leaves available list', r.status === 200 && !stillThere, `status=${r.status} stillThere=${stillThere}`);
    const dBefore = dbGet('SELECT COUNT(*) AS c FROM declines WHERE courier_id=(SELECT id FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?))', 'courier-b@blancoo.dz').c;
    r = await req('courier2', 'POST', `/api/courier/orders/${o.data.id}/decline`, {});
    const dAfter = dbGet('SELECT COUNT(*) AS c FROM declines WHERE courier_id=(SELECT id FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?))', 'courier-b@blancoo.dz').c;
    check('F7 repeat decline is deduped (no double count)', r.status === 200 && dAfter === dBefore, `declines ${dBefore}->${dAfter}`);
    // declined courier cannot be force-assigned by admin
    r = await req('admin', 'POST', `/api/admin/orders/${o.data.id}/assign`, { courierId: dbGet('SELECT id FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?)', 'courier-b@blancoo.dz').id });
    check('F7 admin cannot assign a courier who declined -> 400', r.status === 400 && r.data.error === 'COURIER_DECLINED', JSON.stringify(r.data));
  }

  // ---------- F8 server error path: 500 shape, server stays alive ----------
  {
    r = await req('anon', 'POST', '/api/login', { email: 'admin@blancoo.dz', password: 'x' }, { captcha: false });
    // invalid JSON body -> 400 BAD_JSON (not a crash)
    const bad = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid json' });
    const badData = await bad.json().catch(() => ({}));
    check('F8 invalid JSON body -> 400 BAD_JSON', bad.status === 400 && badData.error === 'BAD_JSON', `status=${bad.status} ${JSON.stringify(badData)}`);
    const unk = await req('admin', 'GET', '/api/no-such-route');
    check('F8 unknown route -> 404 NOT_FOUND', unk.status === 404 && unk.data.error === 'NOT_FOUND', JSON.stringify(unk.data));
    const h = await req('anon', 'GET', '/api/health');
    check('F8 server alive after bad requests', h.status === 200 && h.data.ok);
  }

  // ---------- A auth / authorisation ----------
  {
    const noAuth = await fetch(BASE + '/api/me');
    check('A1 unauthenticated /api/me -> 401', noAuth.status === 401, `status=${noAuth.status}`);
    const noAuthAdmin = await fetch(BASE + '/api/admin/stats');
    check('A1 unauthenticated admin route -> 401', noAuthAdmin.status === 401, `status=${noAuthAdmin.status}`);
    r = await req('shop', 'GET', '/api/admin/stats');
    check('A2 shop calling admin endpoint -> 403', r.status === 403, `status=${r.status}`);
    r = await req('shop', 'GET', '/api/courier/stats');
    check('A2 shop calling courier endpoint -> 403', r.status === 403, `status=${r.status}`);
    r = await req('courier', 'GET', '/api/orders');
    check('A2 courier calling shop endpoint -> 403', r.status === 403, `status=${r.status}`);
    r = await req('courier', 'GET', '/api/admin/orders');
    check('A2 courier calling admin endpoint -> 403', r.status === 403, `status=${r.status}`);
    r = await req('admin', 'GET', '/api/shop/stats');
    check('A2 admin calling shop endpoint -> 403', r.status === 403, `status=${r.status}`);
    // cross-user: shop B reads shop A's order
    const oA = await makeOrder('shop', { customer_phone: '0661000031' });
    r = await req('shopB', 'GET', `/api/orders/${oA.data.id}`);
    check('A3 shop B reading shop A order -> 404 (denied)', r.status === 404, `status=${r.status}`);
    // cross-courier: courier B delivers courier A's assigned order
    const oB = await makeOrder('shop', { customer_phone: '0661000032' });
    await approveOrder(oB.data.id);
    await req('courier', 'POST', `/api/courier/orders/${oB.data.id}/accept`);
    r = await req('courier2', 'POST', `/api/courier/orders/${oB.data.id}/deliver`, {});
    check('A3 courier B delivering courier A order -> 404 (denied)', r.status === 404, `status=${r.status}`);
    const listB = await req('courier2', 'GET', '/api/courier/orders');
    check('A3 courier B order list hides courier A order', !(listB.data.items || []).some(x => x.id === oB.data.id));
  }

  // ---------- A4 LIKE wildcards, A5 headers, A6 session rotation ----------
  {
    const total = dbGet('SELECT COUNT(*) AS c FROM orders').c;
    r = await req('admin', 'GET', '/api/admin/search?q=%');
    check('A4 admin search escapes LIKE wildcards [BUG: q=% returns everything]', (r.data.orders || []).length < total, `q=% returned ${(r.data.orders || []).length} of ${total} orders`);
    const hRes = await fetch(BASE + '/api/health');
    const headers = Object.fromEntries([...hRes.headers.entries()]);
    check('A5 Content-Security-Policy header present [GAP: no CSP]', !!headers['content-security-policy'], JSON.stringify(Object.keys(headers)));
    check('A5 Strict-Transport-Security header present [GAP: no HSTS]', !!headers['strict-transport-security']);
    verify('A5 no CORS headers (Pages proxy is the only path, by design)', !headers['access-control-allow-origin']);
    verify('A5 Referrer-Policy: no-referrer is set (OSM 403 factor)', headers['referrer-policy'] === 'no-referrer', `value=${headers['referrer-policy']}`);
    // CLOSURE 1 — A6 (20 Dec 2026): the gap is CLOSED — sessions are
    // rolling. Repeated use EXTENDS the expiry (sliding 7 days), and a
    // token older than half the lifetime is rotated on use.
    const sessBefore = dbGet('SELECT created_at, expires_at, token_hash FROM sessions WHERE user_id=(SELECT id FROM users WHERE email=?) ORDER BY created_at DESC LIMIT 1', 'shop-a@blancoo.dz');
    await req('shop', 'GET', '/api/me');
    await req('shop', 'GET', '/api/me');
    await req('shop', 'GET', '/api/me');
    const sessAfter = dbGet('SELECT created_at, expires_at, token_hash FROM sessions WHERE user_id=(SELECT id FROM users WHERE email=?) ORDER BY created_at DESC LIMIT 1', 'shop-a@blancoo.dz');
    check('A6 expiry slides with activity (rolling session)', sessAfter.expires_at > sessBefore.expires_at, `expires ${sessBefore.expires_at} -> ${sessAfter.expires_at}`);
    verify('A6 session lifetime is 7 days from last use', sessAfter.expires_at - Date.now() > 6 * 86400 * 1000 && sessAfter.expires_at - Date.now() <= 7 * 86400 * 1000, `expires in ${Math.round((sessAfter.expires_at - Date.now()) / 3600000)}h`);
    // Rotation: age the token past the 3.5-day half-life; the next use
    // must replace the token hash (same session row, new token).
    {
      const db = new DatabaseSync(DB);
      db.prepare('UPDATE sessions SET rotated_at=?, created_at=? WHERE user_id=(SELECT id FROM users WHERE email=?)').run(Date.now() - 4 * 86400 * 1000, Date.now() - 4 * 86400 * 1000, 'shop-a@blancoo.dz');
      db.close();
    }
    await req('shop', 'GET', '/api/me');
    const sessRotated = dbGet('SELECT token_hash FROM sessions WHERE user_id=(SELECT id FROM users WHERE email=?) ORDER BY created_at DESC LIMIT 1', 'shop-a@blancoo.dz');
    check('A6 token rotates after the half-life (3.5 days)', sessRotated.token_hash !== sessBefore.token_hash, 'token hash unchanged after aged use');
  }

  // ---------- A7 no email verification ----------
  {
    const mails0 = fs.existsSync('./data/outbox') ? fs.readdirSync('./data/outbox').length : 0;
    r = await req('anon', 'POST', '/api/register', {
      role: 'merchant', name: 'No Verify', email: 'noverify@blancoo.dz', phone: '0550111444', password: 'NoVer@2026',
      trade_name: 'No Verify', shop_name: 'NV', street: 'Rue Y, Oran', commune: 'Oran',
    }, { captcha: true });
    // PR #35 (26 Dec 2026): the verification mail is queued (message
    // queue, async) — it lands in the outbox a few ms AFTER the register
    // response, so a synchronous read races and usually misses it. Poll
    // briefly (up to 5 s) for the mail instead; the assertion is unchanged
    // (the mail IS sent), only the timing accounts for async delivery.
    let verifyMail = false;
    for (let i = 0; i < 50 && !verifyMail; i++) {
      const mails = fs.existsSync('./data/outbox') ? fs.readdirSync('./data/outbox').slice(mails0) : [];
      verifyMail = mails.some(f => { try { return JSON.parse(fs.readFileSync(path.join('./data/outbox', f), 'utf8')).to === 'noverify@blancoo.dz'; } catch { return false; } });
      if (!verifyMail) await new Promise(res => setTimeout(res, 100));
    }
    // CLOSURE 1 — A7 (20 Dec 2026): the gap is CLOSED — a verification
    // mail IS sent at registration (single-use link, 24 h). Registration
    // still succeeds and admin approval remains the only gate: the
    // account is pending and unverified until the owner clicks the link.
    check('A7 verification mail IS sent at registration', r.status === 200 && verifyMail, `register=${r.status} verification mail sent=${verifyMail}`);
    const nvRow = dbGet('SELECT email_verified_at FROM users WHERE email=?', 'noverify@blancoo.dz');
    verify('A7 new account is unverified until the link is clicked', nvRow && nvRow.email_verified_at === null, `email_verified_at=${nvRow?.email_verified_at}`);
  }

  // ---------- A8 referral gaps ----------
  {
    // self-referral: courier refers his OWN future code (BLANCOO-<last4 of own phone>)
    r = await registerCourier('courierSelf', 'self-ref@blancoo.dz', '0550444777', { referred_by: 'BLANCOO-4777' });
    check('A8 self-referral registration accepted', r.status === 200, JSON.stringify(r.data));
    const selfRow = dbGet('SELECT id FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?)', 'self-ref@blancoo.dz');
    const selfReward = dbGet('SELECT COUNT(*) AS c FROM rewards WHERE courier_id=? AND kind=?', selfRow?.id || '', 'referral').c;
    check('A8 self-referral grants no reward [BUG: courier rewarded himself]', selfReward === 0, `self referral rewards=${selfReward}`);
    // duplicate referral: two couriers refer the same inviter code
    const inviter = dbGet('SELECT id FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?)', 'courier-a@blancoo.dz');
    const inviterCode = dbGet('SELECT referral_code FROM couriers WHERE id=?', inviter.id).referral_code;
    const beforeDup = dbGet('SELECT COUNT(*) AS c FROM rewards WHERE courier_id=? AND kind=?', inviter.id, 'referral').c;
    await registerCourier('courierDup1', 'dup1@blancoo.dz', '0550555111', { referred_by: inviterCode });
    await registerCourier('courierDup2', 'dup2@blancoo.dz', '0550555222', { referred_by: inviterCode });
    const afterDup = dbGet('SELECT COUNT(*) AS c FROM rewards WHERE courier_id=? AND kind=?', inviter.id, 'referral').c;
    check('A8 duplicate referral: one code pays once only [GAP: unlimited 2000 DZD grants]', afterDup === beforeDup + 1, `referral rewards ${beforeDup}->${afterDup} (2 new referees)`);
    // referral-code collision: two phones sharing last 4 digits -> same code
    await registerCourier('courierCol1', 'col1@blancoo.dz', '0550111666');
    await registerCourier('courierCol2', 'col2@blancoo.dz', '06602221666'); // same last 4 digits: 1666
    const code1 = dbGet('SELECT referral_code FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?)', 'col1@blancoo.dz').referral_code;
    const code2 = dbGet('SELECT referral_code FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?)', 'col2@blancoo.dz').referral_code;
    check('A8 referral codes unique per courier [BUG: collision possible]', code1 !== code2, `codes: ${code1} vs ${code2}`);
  }

  // ---------- A9 shop stats revenue / A10 first-week rule / A11 price display ----------
  {
    // fresh shop B has only pending orders: revenue must be 0 if it counted delivered only
    const oB = await makeOrder('shopB', { customer_phone: '0661000041' }).catch(() => null);
    // shop B has no GPS — set it first so the order can be created
    await req('shopB', 'POST', '/api/shop/location', { lat: 35.6969, lng: -0.6331 });
    const oB2 = await makeOrder('shopB', { customer_phone: '0661000041' });
    check('A9 setup: shop B pending order created', oB2.status === 200, JSON.stringify(oB2.data));
    const stats = await req('shopB', 'GET', '/api/shop/stats');
    check('A9 shop stats revenue counts delivered orders only [BUG: pending included]', stats.data.revenue === 0, `revenue=${stats.data.revenue} (pending order total=${oB2.data.total_amount})`);
    // first-week rule counts by created_at, not delivery date.
    // Use a FRESH courier so firstWeekOrders is isolated (courier A already
    // has delivered orders from F6 that would pollute the count).
    r = await registerCourier('courier3', 'courier-c@blancoo.dz', '0550333777');
    check('A10 setup: courier C registered', r.status === 200, JSON.stringify(r.data));
    const cC = await req('admin', 'GET', '/api/admin/accounts?role=courier');
    const cUser = cC.data.items.find(u => u.email === 'courier-c@blancoo.dz');
    await req('admin', 'POST', `/api/admin/accounts/${cUser.id}/decide`, { action: 'approve' });
    await loginAs('courier3', 'courier-c@blancoo.dz', 'Cour@2026!');
    await authed('courier3');
    await req('courier3', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
    await req('courier3', 'POST', '/api/courier/online', { online: true });
    const oW = await makeOrder('shop', { customer_phone: '0661000042' });
    await approveOrder(oW.data.id);
    const delivered = await deliverFlow(oW.data.id, 'courier3', oW.data.delivery_code);
    check('A10 setup: order delivered', delivered.status === 200, JSON.stringify(delivered.data));
    const courierRow = dbGet('SELECT id, created_at FROM couriers WHERE user_id=(SELECT id FROM users WHERE email=?)', 'courier-c@blancoo.dz');
    dbRun('UPDATE orders SET created_at=? WHERE id=?', courierRow.created_at + 3600 * 1000, oW.data.id);
    dbRun("UPDATE order_events SET at=? WHERE order_id=? AND status='delivered'", courierRow.created_at + 30 * 86400 * 1000, oW.data.id);
    const st1 = await req('courier3', 'GET', '/api/courier/stats');
    check('A10 first-week counts by DELIVERY date [GAP: counts by created_at — created wk1, delivered day 30 still counts]', st1.data.firstWeekOrders === 0, `firstWeekOrders=${st1.data.firstWeekOrders} (delivered day 30)`);
    dbRun('UPDATE orders SET created_at=? WHERE id=?', courierRow.created_at + 30 * 86400 * 1000, oW.data.id);
    const st2 = await req('courier3', 'GET', '/api/courier/stats');
    check('A10 order created week 5 does not count as first-week', st2.data.firstWeekOrders === 0, `firstWeekOrders=${st2.data.firstWeekOrders}`);
    // price display mismatch: find coords where displayed (0.1km) price != charged price
    const { haversineKm, deliveryPrice } = await import('../src/util.js');
    let mismatch = null;
    for (let dLng = 0.001; dLng < 0.2 && !mismatch; dLng += 0.0005) {
      const dist = haversineKm(35.6969, -0.6331, 35.6969, -0.6331 + dLng);
      const charged = deliveryPrice(dist);
      const displayed = Math.round(dist * 10) / 10;
      const fromDisplayed = Math.max(250, Math.round(displayed * 55));
      if (charged !== fromDisplayed) mismatch = { dist, displayed, charged, fromDisplayed };
    }
    if (mismatch) {
      const oP = await makeOrder('shop', { customer_phone: '0661000043', customer_lat: 35.6969, customer_lng: -0.6331 + 0.05 });
      note('A11 price display', `dist=${mismatch.dist.toFixed(3)}km displayed=${mismatch.displayed} charged=${mismatch.charged} from-displayed=${mismatch.fromDisplayed} diff=${mismatch.charged - mismatch.fromDisplayed} DZD`);
      check('A11 displayed distance reproduces charged price [GAP: up to 3 DZD mismatch]', mismatch.charged === mismatch.fromDisplayed, `charged=${mismatch.charged} from-displayed=${mismatch.fromDisplayed}`);
    } else {
      note('A11 no mismatch found in scan range — NOT TESTABLE for these coords');
    }
    // Phase 13 fix: the price is charged on the DISPLAYED distance (0.1 km),
    // so the scan above must find no mismatch at all. This check asserts
    // that property directly (on unfixed code the scan finds one, e.g.
    // 4.560 km shown as 4.6: 251 vs 253 DZD, and this check FAILS).
    check('A11 no price-display mismatch anywhere in the scan range (charged == from-displayed)', !mismatch, mismatch ? `dist=${mismatch.dist.toFixed(3)} charged=${mismatch.charged} from-displayed=${mismatch.fromDisplayed}` : 'scan clean');
  }

  // ---------- A12-A15 remaining verifications ----------
  {
    const o = await makeOrder('shop', { customer_phone: '0661000051' });
    // 31 Dec 2026 (Stage 5 — code, not photo): the plain column is
    // gone, the hash verifies the real 4-digit code returned at
    // creation (and no guessed code), and no order view returns a code.
    const orderCols = dbAll('PRAGMA table_info(orders)').map(x => x.name);
    verify('A12 delivery_code_plain column is gone (F7 fixed)', !orderCols.includes('delivery_code_plain'), `columns=${orderCols.join(',')}`);
    const row = dbGet('SELECT delivery_code_hash FROM orders WHERE id=?', o.data.id);
    verify('A12 delivery code hash verifies the returned code, no guessed code', !!row?.delivery_code_hash && verifyCode(o.data.delivery_code, row.delivery_code_hash) && !verifyCode('0000', row.delivery_code_hash), `hash set=${!!row?.delivery_code_hash}`);
    const tables = dbAll("SELECT name FROM sqlite_master WHERE type='table'").map(x => x.name);
    // FINAL EXECUTION (20 Dec 2026): A13's gap is CLOSED — the settlement
    // ledger now exists (settlements + settlement_ops). The old check
    // asserted the gap; it now asserts the fix.
    verify('A13 settlement ledger tables exist (settlements + settlement_ops)', tables.includes('settlements') && tables.includes('settlement_ops'), `tables=${tables.join(',')}`);
    // PR #35 (26 Dec 2026): the auth bucket is 20/min per source, and
    // every anonymous auth call in this file shares the localhost source
    // (no cookie yet) — by this point the budget is spent, so this
    // register would be 429 RATE_LIMITED instead of 400 MISSING_DOCUMENT.
    // This is a distinct user (onedoc), so give it a distinct source via
    // X-Forwarded-For — the same pattern A15 below uses (10.8.8.8). The
    // limit itself stays untouched.
    const oneDoc = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: 'One Doc', email: 'onedoc@blancoo.dz', phone: '0550777888', password: 'OneDoc@2026',
      vehicle: 'motorbike', documents: [{ kind: 'id', data: jpegB64 }],
    }, { captcha: true, forwardedFor: '10.9.9.9' });
    check('A14 courier register with 1 of 9 documents -> 400 MISSING_DOCUMENT', oneDoc.status === 400 && oneDoc.data.error === 'MISSING_DOCUMENT', JSON.stringify(oneDoc.data));
    // password-reset: no per-source limit (10 different unknown emails, one source)
    let allOk = true; let statuses = [];
    for (let i = 0; i < 10; i++) {
      const rr = await req('anon', 'POST', '/api/request-reset', { email: `unknown${i}@example.dz` }, { forwardedFor: '10.8.8.8' });
      statuses.push(rr.status);
      if (rr.status !== 200) allOk = false;
    }
    check('A15 password-reset has a per-source limit [GAP: none — 10 requests, one source, all accepted]', !allOk, `statuses=${statuses.join(',')}`);
  }
  // ---------- F9/F10 backup restore failure cases (need a fresh restore code each) ----------
  async function restoreCode() {
    const rc = await req('admin', 'POST', '/api/admin/backups/restore/request-code', {});
    if (rc.status !== 200) throw new Error('request-code failed: ' + JSON.stringify(rc.data));
    return { id: rc.data.restoreTwofaId, code: readCodeFromOutbox('admin@blancoo.dz') };
  }
  // A restore that succeeds ends ALL sessions and forces a password reset.
  // Call after any restore attempt that may have returned 200.
  async function reloginAdminIfNeeded() {
    const me = await req('admin', 'GET', '/api/me');
    if (me.status !== 401) return;
    await req('anon', 'POST', '/api/request-reset', { email: 'admin@blancoo.dz' });
    const resetCode = readCodeFromOutbox('admin@blancoo.dz');
    const rr = await req('anon', 'POST', '/api/reset-password', { email: 'admin@blancoo.dz', code: resetCode, newPassword: 'AdminPass456!' });
    check('F9 admin resets password after restore', rr.status === 200, JSON.stringify(rr.data));
    await new Promise(r2 => setTimeout(r2, 6000)); // account-spacing gate
    await loginAs('admin', 'admin@blancoo.dz', 'AdminPass456!');
    await authed('admin');
  }
  {
    // take a good backup first
    r = await req('admin', 'POST', '/api/admin/backups', {});
    check('F9 manual backup created', r.status === 200 && !!r.data.backup?.filename, JSON.stringify(r.data).slice(0, 200));
    const fname = r.data.backup.filename;
    const full = path.join('./data/backups', fname);
    const snap = JSON.parse(fs.readFileSync(full, 'utf8'));
    const ordersBefore = dbGet('SELECT COUNT(*) AS c FROM orders').c;
    // F10a: unsupported snapshot version
    const v2 = { ...snap, version: 2 };
    let c = await restoreCode();
    r = await req('admin', 'POST', '/api/admin/backups/restore', { snapshot: v2, restoreTwofaId: c.id, code: c.code });
    check('F10 version:2 snapshot rejected -> 400 BACKUP_INVALID', r.status === 400 && r.data.error === 'BACKUP_INVALID', JSON.stringify(r.data));
    check('F10 target unchanged after version rejection', dbGet('SELECT COUNT(*) AS c FROM orders').c === ordersBefore);
    // F10b: snapshot carrying password hashes
    const withHash = JSON.parse(JSON.stringify(snap));
    withHash.tables.users[0].password_hash = 'scrypt$00$00';
    c = await restoreCode();
    r = await req('admin', 'POST', '/api/admin/backups/restore', { snapshot: withHash, restoreTwofaId: c.id, code: c.code });
    check('F10 snapshot with password_hash rejected -> 400', r.status === 400 && r.data.error === 'BACKUP_INVALID', JSON.stringify(r.data));
    // F9a: corrupt backup file (invalid JSON) restored by filename
    const fname2 = 'blancoo-corrupt-test.json';
    fs.writeFileSync(path.join('./data/backups', fname2), '{this is not json!!!');
    c = await restoreCode();
    r = await req('admin', 'POST', '/api/admin/backups/restore', { filename: fname2, restoreTwofaId: c.id, code: c.code });
    check('F9 corrupt backup file rejected with clean 400 [BUG: JSON.parse throws -> 500]', r.status === 400 && r.data.error === 'BACKUP_INVALID', `status=${r.status} error=${r.data.error}`);
    check('F9 target unchanged after corrupt restore attempt', dbGet('SELECT COUNT(*) AS c FROM orders').c === ordersBefore, `orders=${dbGet('SELECT COUNT(*) AS c FROM orders').c} before=${ordersBefore}`);
    fs.unlinkSync(path.join('./data/backups', fname2));
    // F8b: restore with a missing file -> 500 SERVER_ERROR shape
    c = await restoreCode();
    r = await req('admin', 'POST', '/api/admin/backups/restore', { filename: 'blancoo-does-not-exist.json', restoreTwofaId: c.id, code: c.code });
    check('F8 restore of missing file -> 500 SERVER_ERROR (shape)', r.status === 500 && r.data.error === 'SERVER_ERROR', `status=${r.status} ${JSON.stringify(r.data)}`);
    const h = await req('anon', 'GET', '/api/health');
    check('F8 server alive after failed restores', h.status === 200 && h.data.ok);
    // F9b: tampered-but-valid JSON backup: download must refuse (sha), restore must too.
    // Tamper the ACTUAL FILE of a registered backup row (not a side file):
    // create a second backup, flip bytes inside its file, then download its row.
    const rb2 = await req('admin', 'POST', '/api/admin/backups', {});
    check('F9 second backup created for tamper test', rb2.status === 200 && !!rb2.data.backup?.filename, JSON.stringify(rb2.data).slice(0, 160));
    const full2 = path.join('./data/backups', rb2.data.backup.filename);
    const orig2 = fs.readFileSync(full2, 'utf8');
    fs.writeFileSync(full2, orig2.slice(0, 60) + 'X' + orig2.slice(61)); // 1 byte flipped, JSON stays valid
    const row2 = dbGet('SELECT id FROM backups WHERE filename=?', rb2.data.backup.filename);
    const dl2 = await fetch(BASE + `/api/admin/backups/${row2.id}/download`, { headers: { Cookie: jars.get('admin').cookie, 'x-csrf-token': jars.get('admin').csrf } });
    check('F9 download of tampered backup file -> 409 BACKUP_CORRUPT', dl2.status === 409, `status=${dl2.status}`);
    const listAfter = await req('admin', 'GET', '/api/admin/backups');
    check('F9 tampered backup row is NOT silently deleted (no corrupt backup recorded as lost)', (listAfter.data.items || []).some(b => b.id === row2.id), `rows=${(listAfter.data.items || []).length}`);
    // restore-by-filename of that same tampered file: sha is NOT checked on restore.
    // Keep the JSON valid (only the created_at string changes) so a refusal
    // could only come from a checksum check, not from a parse error.
    const tampered = JSON.parse(fs.readFileSync(full2, 'utf8'));
    tampered.created_at = '2000-01-01T00:00:00.000Z';
    fs.writeFileSync(full2, JSON.stringify(tampered));
    const cT = await restoreCode();
    const rT = await req('admin', 'POST', '/api/admin/backups/restore', { filename: rb2.data.backup.filename, restoreTwofaId: cT.id, code: cT.code });
    check('F9 restore-by-filename of tampered file is refused [BUG if 200: sha not verified on restore]', rT.status !== 200, `restore status=${rT.status} error=${rT.data.error || ''}`);
    await reloginAdminIfNeeded(); // a successful restore ends all sessions
    const fname3 = 'blancoo-tamper-test.json';
    const snap3 = JSON.parse(JSON.stringify(snap));
    snap3.tables.shops[0].trade_name = 'TAMPERED-NAME';
    fs.writeFileSync(path.join('./data/backups', fname3), JSON.stringify(snap3));
    // restore the tampered snapshot inline: checksum is NOT verified on restore
    // (the download-409 case is covered above by the dl2 check on a real row)
    c = await restoreCode();
    r = await req('admin', 'POST', '/api/admin/backups/restore', { snapshot: snap3, restoreTwofaId: c.id, code: c.code });
    const landed = dbGet('SELECT trade_name FROM shops WHERE trade_name=?', 'TAMPERED-NAME');
    check('F9 restore verifies backup checksum [BUG: tampered JSON restores silently]', r.status !== 200, `restore status=${r.status} tampered name landed=${!!landed}`);
    // restore (success or fail) may have ended sessions — re-login admin if needed
    await reloginAdminIfNeeded();
    const me2 = await req('admin', 'GET', '/api/admin/stats');
    check('F9 admin works after restore flow', me2.status === 200, `status=${me2.status}`);
    fs.unlinkSync(path.join('./data/backups', fname3));
  }


} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? `\nALL FINAL-13 TESTS PASSED (${passes} checks)` : `\n${failures} FAILURE(S) out of ${passes + failures} checks (${passes} passed)`);
process.exit(failures === 0 ? 0 : 1);
