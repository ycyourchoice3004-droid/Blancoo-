// Blancoo gaps fix 21 Dec 2026 — admin gaps found in the live check
// (~21:34 CET): orders-tab filtering, support-thread bubbles, route
// visibility. Full flow against a throwaway DB on a random port (same
// pattern as test/notes-21dec-admin.mjs). Run: npm test. Exits non-zero
// on the first failure.
//   #8  scope=courier excludes unassigned orders (live shape: searching
//       + rejected orders with courier_id NULL, like live #1002/#1003/#1008);
//       scope=shop (and no scope) lists everything. Client bundle carries
//       the stale-response guard + client-side scope filter.
//   #7  support thread renders as WhatsApp-style chat bubbles (client
//       bundle + CSS assertions — a headless check; on-screen proof needs
//       a logged-in admin session).
//   #9  while a courier route is drawn the couriers list panel is hidden
//       (client bundle + CSS assertions); the polyline itself was already
//       drawn by drawCourierRoute.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-21dec-gaps-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3465;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-gaps-secret-1234567890';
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
// 1x1 transparent PNG (valid PNG bytes, used as the delivery photo)
const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const CUSTOMER = { lat: 35.6892, lng: -0.5843 }; // customer coords for every order
const SHOP_GPS = { lat: 35.6969, lng: -0.6331 }; // shop GPS at registration

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 1. health + setup admin
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'gaps-admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'GapsAdmin1!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'gaps-admin@blancoo.dz', 'GapsAdmin1!');
  await authed('admin');

  // 2. register + approve one shop and one courier
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Gaps Shop', email: 'gaps-shop@blancoo.dz', phone: '0550111333', password: 'GapsShop1@',
    trade_name: 'Gaps SARL', shop_name: 'Gaps', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-2233445', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'gaps-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'gaps-shop@blancoo.dz', 'GapsShop1@');
  await authed('shop');
  const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
    .map(kind => ({ kind, data: jpegB64 }));
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Gaps Livreur', email: 'gaps-courier@blancoo.dz', phone: '0550333661', password: 'GapsCour1@', vehicle: 'motorbike', documents: docs,
  }, { captcha: true });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'gaps-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'gaps-courier@blancoo.dz', 'GapsCour1@');
  await authed('courier');

  const orderBody = {
    customer_name: 'زبون الاختبار', customer_surname: '', customer_phone: '0661234601',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1200, prep_minutes: 20,
  };

  // 3. #8 — three orders mirroring the LIVE shape: one searching
  // (never assigned), one rejected, one delivered by a courier.
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234601' });
  check('create order P (searching)', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const orderP = r.data.id;
  // 25 Dec 2026 (auto-dispatch): new orders are 'searching' and skip
  // /decide — the rejected order R is a legacy 'pending_admin' order
  // inserted directly (pre-deploy shape).
  let orderR;
  {
    const wdb = new DatabaseSync(DB);
    const shopRow = wdb.prepare('SELECT id FROM shops WHERE user_id=?').get(shopUser.id);
    wdb.prepare(`INSERT INTO orders (id, number, shop_id, customer_name, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount, delivery_code_hash, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run('o_legacy_reject', 9001, shopRow.id, 'Amine', '0661234602', 'Rue 12, Bir El Djir', 'Bir El Djir', 35.6892, -0.5843, 5.0, 1200, 275, 1475, 'h', 'pending_admin', Date.now(), Date.now());
    wdb.close();
    orderR = 'o_legacy_reject';
  }
  r = await req('admin', 'POST', `/api/admin/orders/${orderR}/decide`, { approve: false, reason: 'Test rejection' });
  check('reject order R', r.status === 200, JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234603' });
  const orderD = r.data.id;
  // (auto-dispatch: order D is searching at creation — no admin approval)
  await req('courier', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  await req('courier', 'POST', '/api/courier/online', { online: true });
  r = await req('courier', 'POST', `/api/courier/orders/${orderD}/accept`);
  check('courier accepts order D', r.status === 200, JSON.stringify(r.data));
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — at the shop.
  for (const stage of ['arrived_shop', 'picked_up']) {
    await req('courier', 'POST', `/api/courier/orders/${orderD}/stage`, { stage, lat: SHOP_GPS.lat, lng: SHOP_GPS.lng });
  }
  await req('courier', 'POST', `/api/courier/orders/${orderD}/stage`, { stage: 'arrived_customer', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  r = await req('courier', 'POST', `/api/courier/orders/${orderD}/deliver-photo`, { dataBase64: pngB64 });
  check('order D delivered with photo', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // scope=courier lists ONLY the courier order — never the unassigned ones
  r = await req('admin', 'GET', '/api/admin/orders?scope=courier');
  check('#8 scope=courier excludes unassigned orders (live #1002/#1003/#1008 shape)',
    r.status === 200 && r.data.items.length === 1 && r.data.items[0].id === orderD && r.data.items.every(o => o.courier_id),
    JSON.stringify(r.data.items.map(o => o.number)));
  check('#8 scope=courier total counts only courier orders', r.status === 200 && r.data.total === 1, JSON.stringify(r.data.total));
  // scope=shop (and no scope) lists everything
  r = await req('admin', 'GET', '/api/admin/orders?scope=shop');
  check('#8 scope=shop lists all three orders',
    r.status === 200 && [orderP, orderR, orderD].every(id => r.data.items.some(o => o.id === id)), JSON.stringify(r.data.items.map(o => o.number)));
  r = await req('admin', 'GET', '/api/admin/orders');
  check('#8 no scope (default) lists all three orders',
    r.status === 200 && [orderP, orderR, orderD].every(id => r.data.items.some(o => o.id === id)), JSON.stringify(r.data.items.map(o => o.number)));

  // 4. client bundle + CSS assertions (headless; on-screen proof needs a
  // logged-in admin session in a browser)
  const appJs = fs.readFileSync('./public/app.js', 'utf8');
  const css = fs.readFileSync('./public/style.css', 'utf8');
  check('#8 client: stale-response guard + client-side scope filter in app.js',
    appJs.includes('ADMIN_ORDERS_SEQ') && appJs.includes('seq !== ADMIN_ORDERS_SEQ') && appJs.includes('filter(o => o.courier_id)'));
  check('#7 client: chat bubbles in app.js (chatIsMe, me/them, assistant label)',
    appJs.includes('chatIsMe') && appJs.includes('chat-msg me') && appJs.includes('chat-msg them') && appJs.includes("assistant: 'المساعد'") && appJs.includes("assistant: 'Assistant'"));
  check('#7 CSS: chat bubble styles', css.includes('.chat-thread') && css.includes('.chat-msg.me') && css.includes('.chat-msg.them'));
  check('#9 client: route hides the couriers list (route-on + show-list action)',
    appJs.includes("classList.add('route-on')") && appJs.includes("classList.remove('route-on')") && appJs.includes('mapShowList'));
  check('#9 CSS: route-on panel rule', css.includes('.map-wrap.route-on .map-panel') && css.includes('.map-show-list'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL NOTES-21DEC-GAPS CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
