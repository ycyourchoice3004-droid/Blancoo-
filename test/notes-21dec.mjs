// Blancoo notes-21dec — server-flow notes #3, #5, #16, #17/#18 (21 Dec 2026).
// Full flow against a throwaway DB on a random port (same pattern as
// test/smoke.mjs). Run: npm test. Exits non-zero on the first failure.
//   #3  CAPTCHA removed 31 Dec 2026 (owner order) — plain 5-fail lockout, no puzzle
//   #5  shop GPS snapshot at order time (pickup_lat/pickup_lng)
//   #16 GPS-gated arrived_customer (200 m gate, GPS_REQUIRED / TOO_FAR)
//   #17/#18 NO delivery code at all; photo delivery (deliver-photo)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-21dec-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3461;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-for-notes-21dec-only';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
// clean dev outbox so 2FA codes are unambiguous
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
// 1x1 transparent PNG (valid PNG bytes, used as the delivery photo)
const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const notImageB64 = Buffer.from('this is not an image at all, just plain text........').toString('base64');

const CUSTOMER = { lat: 35.6892, lng: -0.5843 }; // customer coords for every order
const SHOP_GPS = { lat: 35.6969, lng: -0.6331 }; // shop GPS at registration

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 1. health + setup admin
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin21@blancoo.dz', name: 'Mohamed Aissaoui', password: 'Admin21Pass!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));


  await loginAs('admin', 'admin21@blancoo.dz', 'Admin21Pass!');
  await authed('admin');

  // 2. register a shop (GPS in Oran), approve it
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Notes21 Shop', email: 'notes21-shop@blancoo.dz', phone: '0550111222', password: 'Notes21Shop@',
    trade_name: 'Notes21 SARL', shop_name: 'Notes21', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-1234567', specialty: 'fastfood',
  });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'notes21-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });

  // #3 (CAPTCHA removed 31 Dec 2026, owner order): no puzzle any more.
  // 3 failed logins from one source give plain 401s, never a challenge;
  // a correct login still works right after them; the 5th fail locks the
  // source for 15 minutes (429 SOURCE_BLOCKED); GET /api/captcha is gone.
  const CAP_SOURCE = '203.0.113.50';
  for (let i = 0; i < 3; i++) {
    r = await req('anon', 'POST', '/api/login', { email: 'nobody@blancoo.dz', password: 'wrong-password' }, { forwardedFor: CAP_SOURCE });
    check(`#3 failed login ${i + 1}/3 -> 401, no challenge`, r.status === 401 && r.data.error === 'BAD_CREDENTIALS', JSON.stringify(r.data));
  }
  r = await req('shop', 'POST', '/api/login', { email: 'notes21-shop@blancoo.dz', password: 'Notes21Shop@' }, { forwardedFor: CAP_SOURCE });
  check('#3 correct login after 3 fails still works (no captcha gate)', r.status === 200 && r.data.ok, JSON.stringify(r.data));
  for (let i = 0; i < 2; i++) {
    r = await req('anon', 'POST', '/api/login', { email: 'nobody@blancoo.dz', password: 'wrong-password' }, { forwardedFor: CAP_SOURCE });
    check(`#3 failed login ${i + 4}/5 -> 401`, r.status === 401, JSON.stringify(r.data));
  }
  r = await req('anon', 'POST', '/api/login', { email: 'notes21-shop@blancoo.dz', password: 'Notes21Shop@' }, { forwardedFor: CAP_SOURCE });
  check('#3 5 fails -> source locked 429 SOURCE_BLOCKED, try again in 15 minutes', r.status === 429 && r.data.error === 'SOURCE_BLOCKED' && String(r.data.message || '').includes('15 minutes'), JSON.stringify(r.data));
  r = await req('anon', 'GET', '/api/captcha');
  check('#3 GET /api/captcha is gone for anonymous (401 UNAUTHORIZED, like any unknown route)', r.status === 401 && r.data.error === 'UNAUTHORIZED', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/captcha');
  check('#3 GET /api/captcha is gone logged in (404 NOT_FOUND)', r.status === 404 && r.data.error === 'NOT_FOUND', JSON.stringify(r.data));
  await authed('shop');

  // 3. register + approve two couriers (documents validated as real images)
  const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
    .map(kind => ({ kind, data: jpegB64 }));
  for (const [role, email, name, phone] of [
    ['courier1', 'notes21-courier1@blancoo.dz', 'Notes Livreur Un', '0550333551'],
    ['courier2', 'notes21-courier2@blancoo.dz', 'Notes Livreur Deux', '0550333552'],
  ]) {
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name, email, phone, password: 'Notes21Cour@', vehicle: 'motorbike', documents: docs,
    });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === email);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, email, 'Notes21Cour@');
    await authed(role);
  }

  // 4. #5 — pickup GPS at order time
  const orderBody = {
    customer_name: 'زبون الاختبار', customer_surname: '', customer_phone: '0661234567',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1200, prep_minutes: 20,
  };
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, pickup_lat: 35.6960, pickup_lng: -0.6320 });
  check('#5 create with pickup GPS stores it', r.status === 200 && r.data.pickup_lat === 35.6960 && r.data.pickup_lng === -0.6320, JSON.stringify(r.data));
  check('#17/#18 create returns a 4-digit delivery code', typeof r.data.delivery_code === 'string' && /^\d{4}$/.test(r.data.delivery_code), JSON.stringify(r.data.delivery_code));
  const order1 = r.data.id, order1Code = r.data.delivery_code;
  const v1 = await req('shop', 'GET', `/api/orders/${order1}`);
  check('#5 order detail returns pickup GPS', v1.status === 200 && v1.data.order.pickup_lat === 35.6960 && v1.data.order.pickup_lng === -0.6320, JSON.stringify(v1.data.order));
  check('#17/#18 order detail has no delivery code, no photo yet', v1.data.order.delivery_photo_url === null && !('delivery_code' in v1.data.order));
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234568', pickup_lat: 48.85, pickup_lng: 2.35 });
  check('#5 out-of-Oran pickup GPS rejected', r.status === 400 && r.data.error === 'GPS_OUT_OF_ORAN', JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234569' });
  check('#5 absent pickup falls back to shop GPS', r.status === 200 && r.data.pickup_lat === SHOP_GPS.lat && r.data.pickup_lng === SHOP_GPS.lng, JSON.stringify(r.data));
  const order2 = r.data.id;
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234570', pickup_lat: 35.6960, pickup_lng: -0.6320 });
  check('#5 third order created', r.status === 200, JSON.stringify(r.data));
  const order3 = r.data.id;
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234571' });
  check('#5 fourth order created', r.status === 200, JSON.stringify(r.data));
  const order4 = r.data.id, order4Code = r.data.delivery_code;

  // 25 Dec 2026 (auto-dispatch): all four orders are 'searching' at
  // creation — no admin approval step any more.
  for (const id of [order1, order2, order3, order4]) {
    const v = await req('shop', 'GET', `/api/orders/${id}`);
    check(`order ${id.slice(0, 8)} is searching at creation (auto-dispatch)`, v.status === 200 && v.data.order.status === 'searching', JSON.stringify(v.data.order?.status));
  }

  // 5. #16 + #17/#18 — courier1: far GPS rejected, at-customer accepted,
  //     a wrong code is refused, the right code delivers.
  await req('courier1', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  r = await req('courier1', 'POST', '/api/courier/online', { online: true });
  check('courier1 goes online', r.status === 200 && r.data.online === true);
  r = await req('courier1', 'POST', `/api/courier/orders/${order1}/accept`);
  check('courier1 accepts order1', r.status === 200, JSON.stringify(r.data));
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — the stage calls
  // carry the position at the shop for arrived_shop / picked_up.
  for (const stage of ['arrived_shop', 'picked_up']) {
    r = await req('courier1', 'POST', `/api/courier/orders/${order1}/stage`, { stage, lat: SHOP_GPS.lat, lng: SHOP_GPS.lng });
    check(`order1 stage ${stage}`, r.status === 200, JSON.stringify(r.data));
  }
  r = await req('courier1', 'POST', `/api/courier/orders/${order1}/stage`, { stage: 'arrived_customer', lat: 35.75, lng: -0.60 });
  check('#16 far GPS (~7 km away) -> TOO_FAR_FROM_CUSTOMER', r.status === 400 && r.data.error === 'TOO_FAR_FROM_CUSTOMER' && typeof r.data.distance_m === 'number' && r.data.distance_m > 200, JSON.stringify(r.data));
  r = await req('courier1', 'POST', `/api/courier/orders/${order1}/stage`, { stage: 'arrived_customer', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  check('#16 body GPS at the customer -> 200', r.status === 200 && r.data.status === 'arrived_customer', JSON.stringify(r.data));
  r = await req('courier1', 'POST', `/api/courier/orders/${order1}/deliver`, { code: '9999' });
  check('#17/#18 wrong code refused (WRONG_CODE)', r.status === 400 && r.data.error === 'WRONG_CODE', JSON.stringify(r.data));
  r = await req('courier1', 'POST', `/api/courier/orders/${order1}/deliver`, { code: order1Code });
  check('#17/#18 right code delivers', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // 6. #16 + #17/#18 — courier2 (never shared GPS): no GPS -> 400,
  //     body GPS at the customer -> 200, photo delivery -> delivered.
  r = await req('courier2', 'POST', `/api/courier/orders/${order2}/accept`);
  check('courier2 accepts order2 (no GPS needed to accept)', r.status === 200, JSON.stringify(r.data));
  for (const stage of ['arrived_shop', 'picked_up']) {
    r = await req('courier2', 'POST', `/api/courier/orders/${order2}/stage`, { stage, lat: SHOP_GPS.lat, lng: SHOP_GPS.lng });
    check(`order2 stage ${stage}`, r.status === 200, JSON.stringify(r.data));
  }
  r = await req('courier2', 'POST', `/api/courier/orders/${order2}/stage`, { stage: 'arrived_customer' });
  check('#16 no GPS anywhere -> GPS_REQUIRED', r.status === 400 && r.data.error === 'GPS_REQUIRED', JSON.stringify(r.data));
  r = await req('courier2', 'POST', `/api/courier/orders/${order2}/stage`, { stage: 'arrived_customer', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  check('#16 body GPS at the customer (no stored GPS) -> 200', r.status === 200 && r.data.status === 'arrived_customer', JSON.stringify(r.data));
  r = await req('courier2', 'POST', `/api/courier/orders/${order2}/deliver-photo`, { dataBase64: pngB64 });
  check('#17/#18 deliver-photo with a valid PNG delivers', r.status === 200 && r.data.status === 'delivered' && typeof r.data.delivery_photo_url === 'string' && r.data.delivery_photo_url.startsWith('/api/files/'), JSON.stringify(r.data));
  const photoUrl = r.data.delivery_photo_url;
  {
    const jar2 = jars.get('courier2');
    const fres = await fetch(BASE + photoUrl, { headers: { Cookie: jar2.cookie } });
    check('#17/#18 delivery photo serves 200 via /api/files/ (courier)', fres.status === 200 && (fres.headers.get('content-type') || '').startsWith('image/'), `status=${fres.status} type=${fres.headers.get('content-type')}`);
    const jarShop = jars.get('shop');
    const fresShop = await fetch(BASE + photoUrl, { headers: { Cookie: jarShop.cookie } });
    check('#17/#18 delivery photo serves 200 to the owning shop', fresShop.status === 200, `status=${fresShop.status}`);
  }
  const v2 = await req('shop', 'GET', `/api/orders/${order2}`);
  check('#17/#18 order detail exposes delivery_photo_url', v2.status === 200 && v2.data.order.delivery_photo_url === photoUrl, JSON.stringify(v2.data.order));

  // 7. #17/#18 — deliver-photo at the wrong stage, then invalid image,
  //     then a valid photo delivers.
  r = await req('courier2', 'POST', `/api/courier/orders/${order3}/accept`);
  check('courier2 accepts order3', r.status === 200, JSON.stringify(r.data));
  r = await req('courier2', 'POST', `/api/courier/orders/${order3}/deliver-photo`, { dataBase64: pngB64 });
  check('#17/#18 deliver-photo at wrong stage -> WRONG_STAGE', r.status === 400 && r.data.error === 'WRONG_STAGE', JSON.stringify(r.data));
  for (const stage of ['arrived_shop', 'picked_up']) {
    await req('courier2', 'POST', `/api/courier/orders/${order3}/stage`, { stage, lat: SHOP_GPS.lat, lng: SHOP_GPS.lng });
  }
  r = await req('courier2', 'POST', `/api/courier/orders/${order3}/stage`, { stage: 'arrived_customer', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  check('order3 arrived_customer', r.status === 200, JSON.stringify(r.data));
  r = await req('courier2', 'POST', `/api/courier/orders/${order3}/deliver-photo`, { dataBase64: notImageB64 });
  check('#17/#18 deliver-photo with non-image -> IMAGE_INVALID', r.status === 400 && r.data.error === 'IMAGE_INVALID', JSON.stringify(r.data));
  r = await req('courier2', 'POST', `/api/courier/orders/${order3}/deliver-photo`, { dataBase64: pngB64 });
  check('#17/#18 deliver-photo with a valid PNG delivers order3', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // 8. #16 fallback — courier1's stored GPS (fresh, at the customer) gates
  //     arrival with no body coords at all; plain deliver with no body.
  r = await req('courier1', 'POST', `/api/courier/orders/${order4}/accept`);
  check('courier1 accepts order4', r.status === 200, JSON.stringify(r.data));
  for (const stage of ['arrived_shop', 'picked_up']) {
    await req('courier1', 'POST', `/api/courier/orders/${order4}/stage`, { stage, lat: SHOP_GPS.lat, lng: SHOP_GPS.lng });
  }
  await req('courier1', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  r = await req('courier1', 'POST', `/api/courier/orders/${order4}/stage`, { stage: 'arrived_customer' });
  check('#16 fresh stored GPS at the customer (no body coords) -> 200', r.status === 200 && r.data.status === 'arrived_customer', JSON.stringify(r.data));
  r = await req('courier1', 'POST', `/api/courier/orders/${order4}/deliver`, { code: order4Code });
  check('#17/#18 deliver with the right code', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // 9. settlement rows exist for the photo + plain deliveries alike.
  const st = await req('admin', 'GET', '/api/admin/settlements');
  check('settlements cover all 4 delivered orders', st.status === 200 && st.data.total === 4 && st.data.discrepancies.missing_settlements.length === 0, JSON.stringify(st.data.discrepancies));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL NOTES-21DEC CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
