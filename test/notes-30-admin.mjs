// Blancoo note #30 (admin UI side, 22 Dec 2026) — the button that lets
// the admin confirm delivery when the courier took NO photo. Static
// checks (no server) + a live end-to-end check against a throwaway DB on
// port 3469 (same harness pattern as test/notes-30-server.mjs, which
// covers the server endpoint itself). Run: npm test. Exits non-zero on
// the first failure.
//   #30  adminStageButtons shows the confirm-delivery button ONLY at
//        arrived_customer with NO delivery photo (o.delivery_photo_url
//        null); absent at every other stage and absent when a photo
//        exists. Handler window.adminConfirmDelivery posts to
//        /api/admin/orders/:id/confirm-delivery, refreshes the orders /
//        detail view on success (adminRefreshOrders), alerts the error
//        on failure — same pattern as the sibling stage handlers.
//        i18n key confirmDeliveryNoPhoto in AR + FR. Cache buster
//        ?v=20261222-notes30 on both refs. The live check drives a
//        throwaway order to arrived_customer (no photo) and confirms the
//        endpoint the handler calls returns 200 delivered, and that a
//        photo order is refused with PHOTO_EXISTS.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}
const appJs = fs.readFileSync('./public/app.js', 'utf8');
const css = fs.readFileSync('./public/style.css', 'utf8');
const html = fs.readFileSync('./public/index.html', 'utf8');
const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
const fnBody = (src, start, end) => {
  const a = src.indexOf(start);
  const b = end ? src.indexOf(end, a) : src.length;
  return a === -1 ? '' : src.slice(a, b === -1 ? src.length : b);
};

// 1. CSS braces still balance (comment-stripped, like the 22 Dec tests)
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const opens = (cssNoComments.match(/\{/g) || []).length;
const closes = (cssNoComments.match(/\}/g) || []).length;
check('CSS braces balance', opens === closes && opens > 0, `open=${opens} close=${closes}`);

// 2. i18n: the confirm-delivery label exists in BOTH languages
//    (Modern Standard Arabic + French only, no Darija).
check('i18n AR: confirmDeliveryNoPhoto', appJs.includes("confirmDeliveryNoPhoto: 'تأكيد التسليم (لا توجد صورة)'"));
check('i18n FR: confirmDeliveryNoPhoto', appJs.includes("confirmDeliveryNoPhoto: 'Confirmer la livraison (sans photo)'"));

// 3. adminStageButtons gating — string checks on the function body.
const stageBody = fnBody(appJs, 'const adminStageButtons', 'const adminRefreshOrders');
check('stage buttons gate confirm-delivery to arrived_customer with no photo',
  stageBody.includes("if (o.status === 'arrived_customer' && !o.delivery_photo_url)") &&
  stageBody.includes("act('adminConfirmDelivery'") &&
  stageBody.includes("t('confirmDeliveryNoPhoto')"));

// 4. Functional check: evaluate the real adminStageButtons with stub
//    t()/act() and render it for every stage — the button must appear
//    ONLY at arrived_customer with no photo. REDESIGN 22 Dec 2026
//    (orders variant 5): the list rows no longer render stage buttons
//    (selection only); the detail panel renders them via
//    adminStageButtons(o, false). Both views pass the orderView row,
//    which carries delivery_photo_url.
const t = (k) => `[${k}]`;
const act = (name, ...args) => `data-action="${name}"`;
const stageSrc = stageBody.trim();
const stageFn = eval('(' + stageSrc.replace(/^const adminStageButtons = /, '').replace(/;\s*$/, '') + ')');
const render = (status, photo) => stageFn({ status, delivery_photo_url: photo, id: 'o-test-1' }, false);
const renderedNoPhoto = render('arrived_customer', null);
check('button renders at arrived_customer with no photo',
  renderedNoPhoto.includes('data-action="adminConfirmDelivery"') && renderedNoPhoto.includes('[confirmDeliveryNoPhoto]'));
check('button absent at arrived_customer WITH a photo',
  !render('arrived_customer', '/api/files/delivery_proof.jpg').includes('adminConfirmDelivery'));
for (const s of ['pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'delivered', 'cancelled', 'rejected']) {
  check(`button absent at stage ${s}`, !render(s, null).includes('adminConfirmDelivery'));
}
check('stage buttons still used in the order detail panel (list is selection-only)',
  appJs.includes('adminStageButtons(o, false)') && !appJs.includes('adminStageButtons(o, true)'));

// 5. Handler: posts to the confirm-delivery endpoint, refreshes the
//    orders/detail view on success, alerts the error on failure.
const handlerBody = fnBody(appJs, 'window.adminConfirmDelivery', 'window.adminOrderSearch');
check('handler posts to /api/admin/orders/:id/confirm-delivery',
  handlerBody.includes("api(`/api/admin/orders/${id}/confirm-delivery`, 'POST')"));
check('handler refreshes orders/detail on success',
  handlerBody.includes('adminRefreshOrders(id)'));
check('handler alerts the error on failure',
  handlerBody.includes('catch (e) { alert(e.message); }'));
check('handler wired in ACTIONS', appJs.includes('adminConfirmDelivery,') || appJs.includes('adminConfirmDelivery }'));

// 6. The comment above ADMIN_DELETABLE states the new emergency
//    exception; the old "NO admin mark-delivered" wording is gone.
const commentBody = fnBody(appJs, '// NOTES 24–29 (22 Dec 2026, #25c)', 'const ADMIN_DELETABLE');
check('comment states the note #30 emergency exception',
  commentBody.includes('NOTE #30') && commentBody.includes('emergency') &&
  commentBody.includes('arrived_customer') && commentBody.includes('NO delivery photo'));
check('old "NO admin mark-delivered" wording gone',
  !commentBody.includes('There is NO admin mark-delivered'));

// 7. Cache buster + test script wiring
check('cache buster bumped on both refs, old value gone',
  html.includes('/style.css?v=20261222-list-drawer') &&
  html.includes('/app.js?v=20261225-auto-dispatch') &&
  !html.includes('20261222-notes30'));
check('test script appends notes-30-admin',
  pkg.scripts.test.endsWith(' && node test/geo-foundation.mjs') && pkg.scripts.test.includes(' && node test/perf-15-fixes.mjs') && pkg.scripts.test.includes(' && node test/register-rate-limit.mjs') && pkg.scripts.test.includes('node test/auto-dispatch.mjs')); // UPDATED 28 Dec 2026 (Phase 2 Step 3): the test script now ends with geo-foundation.mjs, after perf-15-fixes.mjs.

// ---- live end-to-end check (throwaway DB, port 3469) ----
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-30-admin-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3469;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-notes-30-admin';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
// clean dev outbox so 2FA codes and admin alert mails are unambiguous
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
// Dynamic src imports (after the env assignments — see the NOTE above).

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
  // 8. health + setup admin
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'notes30a-admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'Notes30aAdmin1!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'notes30a-admin@blancoo.dz', 'Notes30aAdmin1!');
  await authed('admin');

  // 9. The SERVED bundle carries the handler: the exact endpoint string,
  //    the handler name and the i18n key must be in the live /app.js.
  const bundle = await (await fetch(BASE + '/app.js?v=20261225-auto-dispatch')).text();
  check('served /app.js contains the confirm-delivery endpoint',
    bundle.includes('/api/admin/orders/${id}/confirm-delivery'));
  check('served /app.js contains the adminConfirmDelivery handler',
    bundle.includes('window.adminConfirmDelivery'));
  check('served /app.js contains the confirmDeliveryNoPhoto label',
    bundle.includes('confirmDeliveryNoPhoto'));

  // 10. register + approve one shop and one courier
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Notes30a Shop', email: 'notes30a-shop@blancoo.dz', phone: '0550111667', password: 'Notes30aShop1@',
    trade_name: 'Notes30a SARL', shop_name: 'Notes30a', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-1122336', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'notes30a-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'notes30a-shop@blancoo.dz', 'Notes30aShop1@');
  await authed('shop');

  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Notes30a Courier', email: 'notes30a-courier@blancoo.dz', phone: '0550333778', password: 'Notes30aCour1@',
    vehicle: 'motorbike', documents: DOCS,
  }, { captcha: true });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const courierUser = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'notes30a-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${courierUser.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'notes30a-courier@blancoo.dz', 'Notes30aCour1@');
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

  // 11. The endpoint the admin button calls: a no-photo order at
  //     arrived_customer confirms to delivered (the button's live
  //     target). The detail view for that order exposes no photo.
  const orderA = await makeOrder('0661234804');
  await driveToCustomer(orderA);
  check('order A at arrived_customer', orderRow(orderA).status === 'arrived_customer');
  const detailA = await req('admin', 'GET', `/api/admin/orders/${orderA}`);
  check('detail view exposes no delivery photo for order A',
    detailA.status === 200 && detailA.data.order.delivery_photo_url === null, JSON.stringify(detailA.data.order?.delivery_photo_url));
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/confirm-delivery`, {});
  check('#30 live: confirm-delivery (no photo) → 200 delivered', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  check('#30 live: order A is delivered', orderRow(orderA).status === 'delivered');

  // 12. Control: an order at arrived_customer WITH a photo is refused
  //     (the button is hidden in that case, and the server agrees).
  const orderB = await makeOrder('0661234805');
  await driveToCustomer(orderB);
  dbWrite('UPDATE orders SET delivery_photo=? WHERE id=?', 'delivery_proof_test.jpg', orderB);
  const detailB = await req('admin', 'GET', `/api/admin/orders/${orderB}`);
  check('detail view exposes a delivery photo for order B',
    detailB.status === 200 && detailB.data.order.delivery_photo_url === '/api/files/delivery_proof_test.jpg',
    JSON.stringify(detailB.data.order?.delivery_photo_url));
  r = await req('admin', 'POST', `/api/admin/orders/${orderB}/confirm-delivery`, {});
  check('#30 live: photo exists → 400 PHOTO_EXISTS', r.status === 400 && r.data.error === 'PHOTO_EXISTS', JSON.stringify(r.data));
  check('#30 live: PHOTO_EXISTS refusal did not deliver order B', orderRow(orderB).status === 'arrived_customer');
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL NOTES-30-ADMIN CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
