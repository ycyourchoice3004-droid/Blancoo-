// Blancoo smoke test — full flow against a throwaway DB on a random port.
// Run: npm test   (from ~/workspace/blancoo-server)
// Exits non-zero on the first failure; prints PASS lines otherwise.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3457;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-for-smoke-test-only';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
// TRUST_PROXY=1: this test sends X-Forwarded-For to simulate distinct
// sources (rate-limit isolation). The server only honours that header
// behind a trusted proxy (p67-04), so the test must declare the trust.
process.env.TRUST_PROXY = '1';
// clean dev outbox so 2FA/reset codes are unambiguous
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// tiny cookie jar
const jars = new Map();
async function req(role, method, p, body = null, { forwardedFor = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  let res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  let data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
async function loginAs(role, email, password) {
  const r = await req(role, 'POST', '/api/login', { email, password });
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

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 1. health + setup
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'x@x.dz', name: 'X', password: 'AdminPass123!' });
  check('second admin blocked', r.status === 403 && r.data.error === 'ADMIN_EXISTS');

  // 2. admin login with 2FA (code from outbox)
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');

  // 3. register a shop (GPS in Oran), approve it
  const shopDocs = {};
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Boutique Flow', email: 'flow-shop@blancoo.dz', phone: '0550111222', password: 'FlowShop@2026',
    trade_name: 'Boutique Flow', shop_name: 'Flow', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
    document: { dataBase64: jpegB64 },
  });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  // 1 Jan 2027 (item 2): the RC photo sent at register must be stored
  // (shops.register_document) and visible to the admin — a pending
  // account cannot log in, so it can never be uploaded afterwards
  // via POST /api/documents. A non-image is rejected like courier docs.
  const badRcDoc = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'BadDoc', email: 'baddoc@blancoo.dz', phone: '0550111225', password: 'BadDocPass1!',
    trade_name: 'BadDoc Shop', shop_name: 'BD', street: 'Rue X', commune: 'Bir El Djir',
    document: { dataBase64: Buffer.from('not an image at all').toString('base64') },
  });
  check('non-image RC photo rejected', badRcDoc.status === 400 && badRcDoc.data.error === 'IMAGE_INVALID', JSON.stringify(badRcDoc.data));
  const noRcDoc = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'NoDoc', email: 'nodoc@blancoo.dz', phone: '0550111224', password: 'NoDocPass1!',
    trade_name: 'NoDoc Shop', shop_name: 'ND', street: 'Rue X', commune: 'Bir El Djir',
  });
  check('register shop without RC photo still accepted (UI enforces it)', noRcDoc.status === 200, JSON.stringify(noRcDoc.data));
  const adminDocs = await req('admin', 'GET', '/api/admin/documents?role=shop');
  const flowShopDoc = (adminDocs.data.shops || []).find(s => s.email === 'flow-shop@blancoo.dz');
  check('RC photo stored at register and visible to admin', !!flowShopDoc && !!flowShopDoc.register_document_url, JSON.stringify(flowShopDoc));
  r = await req('anon', 'POST', '/api/register', { role: 'merchant', name: 'Bad', email: 'bad@blancoo.dz', phone: '0550111223', password: 'BadPass123!', trade_name: 'Bad Shop', shop_name: 'X', street: 'Y', commune: 'Bir El Djir', lat: 48.85, lng: 2.35 });
  check('shop GPS outside Oran rejected', r.status === 400 && r.data.error === 'GPS_OUT_OF_ORAN');
  const accounts = await req('admin', 'GET', '/api/admin/accounts?role=merchant');
  const shopUser = accounts.data.items.find(u => u.email === 'flow-shop@blancoo.dz');
  check('shop pending in admin list', !!shopUser && shopUser.status === 'pending');
  r = await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  check('admin approves shop', r.status === 200 && r.data.status === 'active');
  await loginAs('shop', 'flow-shop@blancoo.dz', 'FlowShop@2026');
  await authed('shop');

  // item 1 — POST /api/shop/details persists tradeName + address
  // (PR merchant-shop-details-persist): the Merchant account page sends
  // tradeName/address and they used to revert on reload because the
  // handler ignored them. /api/me returns the raw shop row, so a re-read
  // proving the new trade_name / street proves persistence.
  r = await req('shop', 'POST', '/api/shop/details', { tradeName: 'Boutique El Bahia', address: '12 Rue des Frères Bouadou, Akid Lotfi' });
  check('shop details tradeName+address saved', r.status === 200, JSON.stringify(r.data));
  r = await req('shop', 'GET', '/api/me');
  check('tradeName persists on re-read', r.data.shop?.trade_name === 'Boutique El Bahia', JSON.stringify(r.data.shop));
  check('address persists as street on re-read', r.data.shop?.street === '12 Rue des Frères Bouadou, Akid Lotfi', JSON.stringify(r.data.shop));

  // item 1 — validation: 1-char tradeName and empty address are refused
  r = await req('shop', 'POST', '/api/shop/details', { tradeName: 'A' });
  check('1-char tradeName rejected (INVALID_INPUT)', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/shop/details', { address: '' });
  check('empty address rejected (INVALID_INPUT)', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));

  // item 1 — regression: isOpen / openingHours / commercialRegister still update
  r = await req('shop', 'POST', '/api/shop/details', { isOpen: true, openingHours: '08:00-23:00', commercialRegister: '16/00-7654321' });
  check('shop details sibling fields saved', r.status === 200, JSON.stringify(r.data));
  r = await req('shop', 'GET', '/api/me');
  check('isOpen persists on re-read', r.data.shop?.is_open === 1, JSON.stringify(r.data.shop));
  check('openingHours persists on re-read', r.data.shop?.open_hours === '08:00-23:00', JSON.stringify(r.data.shop));
  check('commercialRegister persists on re-read', r.data.shop?.register_number === '16/00-7654321', JSON.stringify(r.data.shop));
  check('tradeName/address still persisted after sibling update', r.data.shop?.trade_name === 'Boutique El Bahia' && r.data.shop?.street === '12 Rue des Frères Bouadou, Akid Lotfi', JSON.stringify(r.data.shop));
  // address_details — shop repère / courier directions (PR merchant-address-details):
  // the Merchant app sends the shop's precise finding details (entrance side,
  // main street, landmark) as addressDetails/address_details. It is stored as
  // its own shops.address_details column (never appended to street) and
  // returned to the courier in the order view as shop_address_details.
  r = await req('shop', 'POST', '/api/shop/details', { addressDetails: 'Entrée à droite, rue principale, à côté de la mosquée' });
  check('shop details addressDetails saved', r.status === 200, JSON.stringify(r.data));
  r = await req('shop', 'GET', '/api/me');
  check('address_details persists on re-read', r.data.shop?.address_details === 'Entrée à droite, rue principale, à côté de la mosquée', JSON.stringify(r.data.shop));
  // validation: a 2-char repère is refused, like the street rule
  r = await req('shop', 'POST', '/api/shop/details', { addressDetails: 'ab' });
  check('2-char addressDetails rejected (INVALID_INPUT)', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));
  // snake_case spelling is accepted too (registration sends address_details)
  r = await req('shop', 'POST', '/api/shop/details', { address_details: 'Entrée à gauche, à côté de la pharmacie' });
  check('snake_case address_details accepted', r.status === 200, JSON.stringify(r.data));
  r = await req('shop', 'GET', '/api/me');

  // 4. shop creates an order — price tampering attempt + server-side pricing
  const orderBody = {
    customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1500,
    delivery_amount: 1, total_amount: 1, // tampered prices — server must ignore them
    items: ['sandwich', 'pizza'], prep_minutes: 20,
  };
  r = await req('shop', 'POST', '/api/orders', orderBody);
  check('create order', r.status === 200, JSON.stringify(r.data));
  // 25 Dec 2026 (auto-dispatch, point 4): a new order goes straight to
  // the broadcast pool — 'searching', no admin approval step.
  check('new order is searching at creation (auto-dispatch)', r.data.status === 'searching', JSON.stringify(r.data));
  const dist = r.data.distance_km;
  const expectedDelivery = Math.max(250, Math.round(dist * 55));
  check('server-side delivery price (55/km, min 250)', r.data.delivery_amount === expectedDelivery && r.data.total_amount === 1500 + expectedDelivery, `got ${r.data.delivery_amount}, dist ${dist}`);
  check('order number format #1001+', /^#\d+$/.test(r.data.number));
  const orderId = r.data.id, orderNum = r.data.number;
  // 31 Dec 2026 (Stage 5 — code, not photo): the create response
  // carries the real 4-digit delivery code (once — no view ever
  // re-displays it, see section 6).
  const orderCode = r.data.delivery_code;
  check('create returns a 4-digit delivery code', typeof orderCode === 'string' && /^\d{4}$/.test(orderCode), JSON.stringify(r.data.delivery_code));

  // 5. register + approve a courier (documents validated as real images)
  const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
    .map(kind => ({ kind, data: jpegB64 }));
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Flow Livreur', email: 'flow-courier@blancoo.dz', phone: '0550333555', password: 'FlowCour@2026',
    vehicle: 'motorbike', documents: docs,
  });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const badDoc = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Bad', email: 'bad-c@blancoo.dz', phone: '0550333556', password: 'BadPass123!',
    vehicle: 'motorbike', documents: [{ kind: 'id', data: Buffer.from('not an image at all').toString('base64') }],
  });
  check('fake image document rejected', badDoc.status === 400, JSON.stringify(badDoc.data));
  const cAccounts = await req('admin', 'GET', '/api/admin/accounts?role=courier');
  const courierUser = cAccounts.data.items.find(u => u.email === 'flow-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${courierUser.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'flow-courier@blancoo.dz', 'FlowCour@2026');
  await authed('courier');

  // 6. the order is already searching (auto-dispatch at creation);
  // the courier sees it WITHOUT customer data
  r = await req('admin', 'GET', `/api/admin/orders/${orderId}`);
  check('order already searching, no admin approval needed', r.status === 200 && r.data.order.status === 'searching', JSON.stringify(r.data.order?.status));
  r = await req('courier', 'GET', '/api/courier/available-orders');
  const avail = r.data.items.find(o => o.id === orderId);
  check('courier sees searching order', !!avail);
  check('customer data hidden from courier before acceptance', avail && !avail.customer_phone && !avail.customer_address);
  check('delivery code hidden from courier', avail && !avail.delivery_code);

  // 7. courier GPS + go online + accept (guarded) -> customer data visible now
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — the courier posts
  // GPS at the shop here, then at the customer before arrived_customer.
  await req('courier', 'POST', '/api/courier/gps', { lat: 35.6969, lng: -0.6331 });
  r = await req('courier', 'POST', '/api/courier/online', { online: true });
  check('courier goes online', r.status === 200 && r.data.online === true);
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/accept`);
  check('courier accepts order', r.status === 200, JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/accept`);
  check('second accept rejected (guarded)', r.status === 409);
  r = await req('courier', 'GET', '/api/courier/orders');
  const mine = r.data.items.find(o => o.id === orderId);
  check('customer data visible after acceptance', mine && mine.customer_phone === '0661234567');
  check('delivery code STILL hidden from courier', mine && !mine.delivery_code);

  // 8. stages to delivery — 31 Dec 2026 (Stage 5): the delivery code
  // is verified — a wrong code is refused, the right code delivers.
  for (const [stage, label] of [['arrived_shop', 'arrived shop'], ['picked_up', 'picked up'], ['arrived_customer', 'arrived customer']]) {
    if (stage === 'arrived_customer') await req('courier', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
    r = await req('courier', 'POST', `/api/courier/orders/${orderId}/stage`, { stage });
    check(`stage: ${label}`, r.status === 200, JSON.stringify(r.data));
  }
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/deliver`, { code: '0000' });
  check('wrong code refused (WRONG_CODE)', r.status === 400 && r.data.error === 'WRONG_CODE', JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/deliver`, { code: orderCode });
  check('right code delivers', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // 9. a second order: no code is refused, the right code delivers,
  // and a repeat deliver is a plain WRONG_STAGE (not a lockout).
  const o2 = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234568' });
  const order2Code = o2.data.delivery_code;
  check('second order also carries a 4-digit code', typeof order2Code === 'string' && /^\d{4}$/.test(order2Code), JSON.stringify(o2.data.delivery_code));
  // (auto-dispatch: the second order is searching at creation too)
  await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/accept`);
  // Stage 1 (D-05): back at the shop for arrived_shop, then at the
  // customer for arrived_customer (see section 8 above).
  await req('courier', 'POST', '/api/courier/gps', { lat: 35.6969, lng: -0.6331 });
  await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/stage`, { stage: 'arrived_shop' });
  await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/stage`, { stage: 'picked_up' });
  await req('courier', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
  await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/stage`, { stage: 'arrived_customer' });
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, {});
  check('deliver with no code refused (CODE_REQUIRED)', r.status === 400 && r.data.error === 'CODE_REQUIRED', JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, { code: order2Code });
  check('second order delivers with the right code', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/courier/orders/${o2.data.id}/deliver`, { code: '9999' });
  check('second deliver rejected (already delivered)', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));

  // 10. role scoping: shop cannot use admin routes; courier cannot read another shop's order
  r = await req('shop', 'GET', '/api/admin/stats');
  check('shop blocked from admin stats', r.status === 403);
  r = await req('courier', 'GET', `/api/orders/${o2.data.id}`);
  check('courier cannot read shop order route', r.status === 404 || r.status === 403);

  // 11. rate limiting: 6 failed logins from one source get blocked (plain lockout, no puzzle any more)
  // Use a separate forwarded-for source so the block does not affect the other test logins.
  for (let i = 0; i < 6; i++) await req('anon', 'POST', '/api/login', { email: 'admin@blancoo.dz', password: 'wrong-password' }, { forwardedFor: '10.9.9.9' });
  r = await req('anon', 'POST', '/api/login', { email: 'admin@blancoo.dz', password: 'wrong-password' }, { forwardedFor: '10.9.9.9' });
  check('source blocked after 5 failed logins', r.status === 429 && r.data.error === 'SOURCE_BLOCKED', JSON.stringify(r.data));

  // 12. backup + restore (restore forces password reset; admin resets via emailed code)
  r = await req('admin', 'POST', '/api/admin/backups', {});
  check('manual backup created', r.status === 200 && r.data.backup?.filename, JSON.stringify(r.data));
  const snap = JSON.parse(fs.readFileSync(path.join('./data/backups', r.data.backup.filename), 'utf8'));
  check('backup has no password hashes', !JSON.stringify(snap).includes('password_hash'));
  // D9: a restore without a fresh 2FA code is rejected, even with a session.
  r = await req('admin', 'POST', '/api/admin/backups/restore', { snapshot: snap });
  check('restore without 2FA code rejected', r.status === 401 && r.data.error === 'CODE_EXPIRED', JSON.stringify(r.data));
  const rc = await req('admin', 'POST', '/api/admin/backups/restore/request-code', {});
  check('restore code requested', rc.status === 200 && rc.data.restoreTwofaId, JSON.stringify(rc.data));
  const restoreCode = readCodeFromOutbox('admin@blancoo.dz');
  r = await req('admin', 'POST', '/api/admin/backups/restore', { snapshot: snap, restoreTwofaId: rc.data.restoreTwofaId, code: restoreCode });
  check('restore succeeds', r.status === 200, JSON.stringify(r.data));
  // after restore, the admin session is gone and the password must be reset
  const meAfter = await req('admin', 'GET', '/api/me');
  check('sessions ended by restore', meAfter.status === 401);
  await req('anon', 'POST', '/api/request-reset', { email: 'admin@blancoo.dz' });
  const resetCode = readCodeFromOutbox('admin@blancoo.dz');
  r = await req('anon', 'POST', '/api/reset-password', { email: 'admin@blancoo.dz', code: resetCode, newPassword: 'AdminPass456!' });
  check('password reset after restore', r.status === 200, JSON.stringify(r.data));
  // The account-spacing gate (5s) applies to this email after the failed logins above — wait it out.
  await new Promise(r2 => setTimeout(r2, 6000));
  await loginAs('admin2', 'admin@blancoo.dz', 'AdminPass456!');
  r = await req('admin2', 'GET', '/api/admin/stats');
  check('admin works after restore', r.status === 200 && r.data.ordersToday >= 1, JSON.stringify(r.data));

  // 13. money: finance split — TWO orders delivered now (sections 8+9),
  // so food is 2x1500 and the fee is 2x the per-order delivery fee.
  const fin = await req('admin2', 'GET', '/api/admin/finance');
  check('finance totals (food 3000, fees 2x delivery)', fin.data.totals.food === 3000 && fin.data.totals.fees === 2 * expectedDelivery, JSON.stringify(fin.data.totals));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL SMOKE TESTS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
