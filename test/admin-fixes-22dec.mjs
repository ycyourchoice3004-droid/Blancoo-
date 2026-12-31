// Blancoo admin fixes 22 Dec 2026 — 9 defects from the live admin check
// (21 Dec ~21:57 CET diagnosis). Full flow against a throwaway DB on a
// random port (same pattern as test/notes-21dec-admin-gaps.mjs).
// Run: npm test. Exits non-zero on the first failure.
//   #5  shop_address no longer embeds the trade name (server orderView).
//   #1  /api/admin/documents returns register_number; no thumbnails invented.
//   #9  /api/admin/map: stale GPS stays amber even with a current order;
//       stale flag exposed; popup age humanized (static).
//   #2  style.css braces balance (final depth 0); .table-scroll wrappers.
//   #3  overlay z-index 600 > panel/button 500.
//   #4  ticketOpen uses dtLtr; .chat-msg time nowrap.
//   #6  support cards clickable at card level.
//   #7  adminHome distinguishes map failure (loadFailed key + retry).
//   #8  narrow map panel is static, in a LATER @media block than the base rule.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-22dec-fixes-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3466;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-fixes22-secret-1234567890';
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

const CUSTOMER = { lat: 35.6892, lng: -0.5843 }; // customer coords for every order
const SHOP_GPS = { lat: 35.6969, lng: -0.6331 }; // shop GPS at registration

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 1. health + setup admin
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'fixes22-admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'Fixes22Admin1!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'fixes22-admin@blancoo.dz', 'Fixes22Admin1!');
  await authed('admin');

  // 2. register + approve one shop (with a register number, no uploads)
  // and one courier, then drive one order to arrived_customer (live #1005 shape)
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Fixes Shop', email: 'fixes22-shop@blancoo.dz', phone: '0550111444', password: 'Fixes22Shop1@',
    trade_name: 'Fixes SARL', shop_name: 'Fixes', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-9988776', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'fixes22-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'fixes22-shop@blancoo.dz', 'Fixes22Shop1@');
  await authed('shop');
  const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
    .map(kind => ({ kind, data: jpegB64 }));
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Fixes Livreur', email: 'fixes22-courier@blancoo.dz', phone: '0550333772', password: 'Fixes22Cour1@', vehicle: 'motorbike', documents: docs,
  }, { captcha: true });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'fixes22-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'fixes22-courier@blancoo.dz', 'Fixes22Cour1@');
  await authed('courier');

  const orderBody = {
    customer_name: 'زبون الاختبار', customer_surname: '', customer_phone: '0661234701',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1200, prep_minutes: 20,
  };
  r = await req('shop', 'POST', '/api/orders', orderBody);
  // 25 Dec 2026 (auto-dispatch): the order is 'searching' at creation.
  check('create order', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const orderId = r.data.id;
  await req('courier', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  await req('courier', 'POST', '/api/courier/online', { online: true });
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/accept`);
  check('courier accepts order', r.status === 200, JSON.stringify(r.data));
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — the stage calls
  // carry the position: at the shop for arrived_shop, at the customer
  // for arrived_customer (not the customer for every stage as before).
  for (const [stage, gps] of [['arrived_shop', SHOP_GPS], ['picked_up', SHOP_GPS], ['arrived_customer', CUSTOMER]]) {
    await req('courier', 'POST', `/api/courier/orders/${orderId}/stage`, { stage, lat: gps.lat, lng: gps.lng });
  }

  // 3. #5 — shop_address no longer embeds the trade name (list uses orderView)
  r = await req('admin', 'GET', '/api/admin/orders');
  const listed = (r.data.items || []).find(o => o.id === orderId);
  check('#5 shop_address has no trade name',
    r.status === 200 && !!listed && listed.shop_address === 'Rue des Frères, Akid Lotfi, Bir El Djir, Oran' && !listed.shop_address.includes('Fixes SARL'),
    JSON.stringify(listed?.shop_address));
  r = await req('admin', 'GET', `/api/admin/orders/${orderId}`);
  check('#5 detail shop_address has no trade name',
    r.status === 200 && r.data.order.shop_address === 'Rue des Frères, Akid Lotfi, Bir El Djir, Oran' && !r.data.order.shop_address.includes('Fixes SARL'),
    JSON.stringify(r.data?.order?.shop_address));

  // 4. #1 — /api/admin/documents returns the register number; nothing invented
  r = await req('admin', 'GET', '/api/admin/documents');
  const shopDoc = (r.data.shops || []).find(s => s.trade_name === 'Fixes SARL');
  check('#1 documents returns register_number',
    r.status === 200 && !!shopDoc && shopDoc.register_number === '16/00-9988776',
    JSON.stringify(shopDoc));
  check('#1 no thumbnail invented (no uploads)',
    !!shopDoc && shopDoc.register_document_url === null && shopDoc.logo_url === null,
    JSON.stringify({ reg: shopDoc?.register_document_url, logo: shopDoc?.logo_url }));
  const courierDoc = (r.data.couriers || []).find(c => c.name === 'Fixes Livreur');
  check('#1 courier documents still listed (9 docs)',
    !!courierDoc && (courierDoc.documents || []).length === 9,
    JSON.stringify(courierDoc?.documents?.length));

  // 5. #9 — fresh GPS + current order = blue, not stale; aged GPS + current order = amber + stale
  r = await req('admin', 'GET', '/api/admin/map');
  let mc = (r.data.couriers || []).find(c => c.name === 'Fixes Livreur');
  check('#9 fresh GPS + current order is blue, stale=false',
    r.status === 200 && !!mc && mc.color === 'blue' && mc.stale === false && !!mc.current_order,
    JSON.stringify({ color: mc?.color, stale: mc?.stale, order: !!mc?.current_order }));
  // age the GPS 25 h on the THROWAWAY test DB only (mirrors live Lamia ~24 h)
  const dbw = new DatabaseSync(DB);
  dbw.prepare('UPDATE couriers SET last_gps_at=? WHERE id=?').run(Date.now() - 25 * 3600 * 1000, mc.id);
  dbw.close();
  r = await req('admin', 'GET', '/api/admin/map');
  mc = (r.data.couriers || []).find(c => c.name === 'Fixes Livreur');
  check('#9 stale GPS + current order stays amber, stale=true (no blue override)',
    r.status === 200 && !!mc && mc.color === 'amber' && mc.stale === true && !!mc.current_order && (mc.gps_age_sec || 0) > 80000,
    JSON.stringify({ color: mc?.color, stale: mc?.stale, age: mc?.gps_age_sec, order: !!mc?.current_order }));

  // 6. static bundle + CSS assertions (headless; on-screen proof needs a
  // logged-in admin session in a browser)
  const appJs = fs.readFileSync('./public/app.js', 'utf8');
  const apiJs = fs.readFileSync('./src/api.js', 'utf8');
  const css = fs.readFileSync('./public/style.css', 'utf8');
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const opens = (cssNoComments.match(/\{/g) || []).length;
  const closes = (cssNoComments.match(/\}/g) || []).length;
  check('#2 CSS braces balance (final depth 0)', opens === closes && opens > 0, `open=${opens} close=${closes}`);
  check('#2 first 900px block is closed before the second one',
    css.includes('.date-chip { display: none; }\n}'));
  // REDESIGN 22 Dec 2026: was >= 6 — the dashboard + orders tables
  // were removed by design (variant 2 rows, variant 5 cards). The 5
  // remaining .table-scroll tables: rewards x2, finance breakdown,
  // settlements register, ops log.
  check('#2 .table-scroll rule + wrappers present',
    css.includes('.table-scroll { overflow-x: auto; }') &&
    (appJs.match(/<div class="table-scroll"><table>/g) || []).length >= 5);
  check('#2 no overflow-x hidden on body', !css.includes('overflow-x: hidden'));
  const overlayZ = /\.overlay \{[^}]*z-index:\s*(\d+)/.exec(css);
  const panelZ = /\.map-show-list \{[^}]*z-index:\s*(\d+)/.exec(css);
  check('#3 overlay z-index 600 beats panel/button 500',
    overlayZ && panelZ && Number(overlayZ[1]) === 600 && Number(panelZ[1]) === 500,
    `overlay=${overlayZ?.[1]} button=${panelZ?.[1]}`);
  const t0 = appJs.indexOf('window.ticketOpen');
  const t1 = appJs.indexOf('window.closeTicket');
  const ticketSlice = appJs.slice(t0, t1);
  check('#4 ticketOpen uses dtLtr (not raw dt)',
    t0 !== -1 && ticketSlice.includes('dtLtr(m.at)') && !ticketSlice.includes('dt(m.at)'));
  check('#4 .chat-msg time has white-space nowrap',
    css.includes('.chat-msg time { display: block; font-size: 11px; color: var(--muted); margin-top: 4px; text-align: end; white-space: nowrap; }'));
  check('#5 server: shop_address built without trade name',
    apiJs.includes("shop_address: shop ? `${shop.street}, ${shop.commune}, Oran` : ''"));
  check('#6 support cards carry card-level ticketOpen action',
    appJs.includes("act('ticketOpen', x.id)") &&
    appJs.slice(appJs.indexOf('class="card support-thread'), appJs.indexOf('class="card support-thread') + 200).includes("act('ticketOpen', x.id)") &&
    appJs.includes('<div class="card" ${act(\'ticketOpen\', x.id)}><b>${esc(x.subject)}</b>') &&
    css.includes('.support-thread { cursor: pointer; }'));
  check('#7 adminHome distinguishes map failure from empty',
    appJs.includes('mapFailed = true') && appJs.includes("t('loadFailed')") && appJs.includes("t('noOnlineCouriers')") && appJs.includes("act('go', 'home')"));
  const basePanelIdx = css.indexOf('.map-panel { position: absolute');
  const narrowPanelIdx = css.indexOf('.map-panel { position: static');
  check('#8 narrow map panel is static in a LATER block than the base rule',
    basePanelIdx !== -1 && narrowPanelIdx !== -1 && narrowPanelIdx > basePanelIdx &&
    css.includes('max-height: 320px'));
  check('#9 client: popup age humanized + stale badge',
    appJs.includes('gpsAgeFmt(c.gps_age_sec)') && !appJs.includes("c.gps_age_sec ?? '—'") &&
    appJs.includes('c.online && c.stale') && appJs.includes("t('gpsStale')"));
  check('#1 client: registerDocument keys + shop viewer registered',
    appJs.includes("registerDocument: 'وثيقة السجل التجاري'") &&
    appJs.includes("registerDocument: 'Document du registre de commerce'") &&
    appJs.includes("registerDocumentMissing: 'لا توجد وثيقة مرفوعة بعد'") &&
    appJs.includes('window.adminShopDocuments') &&
    appJs.includes("act('adminDocuments', c.user_id)") &&
    appJs.includes("act('adminShopDocuments', s.shop_id)"));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL ADMIN-FIXES-22DEC CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
