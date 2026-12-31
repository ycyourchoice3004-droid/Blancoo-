// Blancoo notes-21dec-admin-map — admin map notes #6 and #9 (21 Dec 2026).
// Full flow against a throwaway DB on a random port (same pattern as
// test/notes-21dec-admin.mjs). Run: npm test. Exits non-zero on the first failure.
//   #6  CARTO Voyager tiles (not Positron) served by /api/map-tiles.js
//   #9  /api/admin/map courier popup data: contact, order stage timeline,
//       route points (courier / shop / customer), declined flag — plus the
//       /api/admin/route geometry (OSRM road, straight segments fallback)
//       and the absent cases (no current order, shop GPS never saved).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-21dec-map-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3464;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-admin-map-secret-must-be-long-enough';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
process.env.CARTO_API_KEY = 'testkey-map123';
// clean dev outbox so 2FA codes are unambiguous
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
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
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'adminmap@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminMapPass!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'adminmap@blancoo.dz', 'AdminMapPass!');
  await authed('admin');

  // 2. #6 — Voyager tiles served when a CARTO key is set
  {
    const res = await fetch(BASE + '/api/map-tiles.js');
    const js = await res.text();
    check('#6 map-tiles.js serves CARTO Voyager with the key', res.status === 200 && js.includes('"provider":"carto"') && js.includes('"style":"voyager"') && js.includes('rastertiles/voyager/') && js.includes('key=testkey-map123') && !js.includes('light_all'), js.slice(0, 200));
    check('#6 map-tiles.js still sets window.BLANC00_TILES', js.startsWith('window.BLANC00_TILES = '));
  }

  // 3. register + approve a shop (with GPS) and two couriers
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Map Shop', email: 'adminmap-shop@blancoo.dz', phone: '0550111333', password: 'AdminMapShop@',
    trade_name: 'Map SARL', shop_name: 'MapShop', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-2233445', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'adminmap-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'adminmap-shop@blancoo.dz', 'AdminMapShop@');
  await authed('shop');
  const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
    .map(kind => ({ kind, data: jpegB64 }));
  for (const [role, email, name, phone] of [
    ['courier1', 'adminmap-courier1@blancoo.dz', 'Map Livreur Un', '0550333661'],
    ['courier2', 'adminmap-courier2@blancoo.dz', 'Map Livreur Deux', '0550333662'],
  ]) {
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name, email, phone, password: 'AdminMapCour@', vehicle: 'motorbike', documents: docs,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === email);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, email, 'AdminMapCour@');
    await authed(role);
  }
  // both couriers online with real GPS (courier1 near the shop, courier2 at the customer)
  await req('courier1', 'POST', '/api/courier/gps', { lat: SHOP_GPS.lat, lng: SHOP_GPS.lng });
  await req('courier1', 'POST', '/api/courier/online', { online: true });
  await req('courier2', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  await req('courier2', 'POST', '/api/courier/online', { online: true });

  // 4. shop order (searching at creation, auto-dispatch) -> courier2 accepts -> stages to arrived_customer
  r = await req('shop', 'POST', '/api/orders', {
    customer_name: 'زبون الخريطة', customer_surname: '', customer_phone: '0661234601',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1200, prep_minutes: 20,
  });
  check('shop creates order (no pickup coords -> shop GPS fallback)', r.status === 200 && r.data.status === 'searching' && r.data.pickup_lat === SHOP_GPS.lat && r.data.pickup_lng === SHOP_GPS.lng, JSON.stringify(r.data));
  const orderId = r.data.id;
  r = await req('courier2', 'POST', `/api/courier/orders/${orderId}/accept`);
  check('courier2 accepts order', r.status === 200, JSON.stringify(r.data));
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — courier2's
  // last shared GPS is at the customer, so the shop position is sent
  // with the stage call.
  for (const stage of ['arrived_shop', 'picked_up']) {
    r = await req('courier2', 'POST', `/api/courier/orders/${orderId}/stage`, { stage, lat: SHOP_GPS.lat, lng: SHOP_GPS.lng });
    check(`courier2 stage ${stage}`, r.status === 200, JSON.stringify(r.data));
  }
  r = await req('courier2', 'POST', `/api/courier/orders/${orderId}/stage`, { stage: 'arrived_customer', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  check('courier2 stage arrived_customer (GPS-gated, at the customer)', r.status === 200, JSON.stringify(r.data));

  // 5. #9 — /api/admin/map: full popup data for the courier with an order
  r = await req('admin', 'GET', '/api/admin/map');
  check('#9 GET /api/admin/map as admin', r.status === 200 && Array.isArray(r.data.couriers), JSON.stringify(r.data).slice(0, 200));
  const c2 = r.data.couriers.find(c => c.phone === '0550333662');
  check('#9 courier2 is blue (in an order)', !!c2 && c2.color === 'blue', JSON.stringify(c2));
  check('#9 courier2 contact: email + phone + vehicle', !!c2 && c2.email === 'adminmap-courier2@blancoo.dz' && c2.phone === '0550333662' && c2.vehicle === 'motorbike', JSON.stringify(c2));
  const o = c2 && c2.current_order;
  check('#9 current order: number + status arrived_customer', !!o && o.status === 'arrived_customer' && typeof o.number === 'string' && o.number.startsWith('#'), JSON.stringify(o));
  check('#9 stage timeline: assigned/arrived_shop/picked_up/arrived_customer set, delivered null',
    !!o && typeof o.stage_at.assigned === 'number' && typeof o.stage_at.arrived_shop === 'number'
    && typeof o.stage_at.picked_up === 'number' && typeof o.stage_at.arrived_customer === 'number'
    && o.stage_at.delivered === null && o.stage_at.assigned <= o.stage_at.arrived_shop
    && o.stage_at.arrived_shop <= o.stage_at.picked_up && o.stage_at.picked_up <= o.stage_at.arrived_customer,
    JSON.stringify(o && o.stage_at));
  check('#9 declined flag is false for the assigned order', !!o && o.declined === false, JSON.stringify(o && o.declined));
  check('#9 route points: shop GPS + pickup + customer GPS all present',
    !!o && o.shop && o.shop.lat === SHOP_GPS.lat && o.shop.lng === SHOP_GPS.lng
    && o.pickup && o.pickup.lat === SHOP_GPS.lat && o.pickup.lng === SHOP_GPS.lng
    && o.customer && o.customer.lat === CUSTOMER.lat && o.customer.lng === CUSTOMER.lng
    && o.customer.commune === 'Bir El Djir', JSON.stringify(o && { shop: o.shop, pickup: o.pickup, customer: o.customer }));
  // absent case 1: courier1 is online with GPS but has NO current order
  const c1 = r.data.couriers.find(c => c.phone === '0550333661');
  check('#9 courier1 (no order): current_order is null, GPS still shown', !!c1 && c1.current_order === null && c1.lat === SHOP_GPS.lat && c1.lng === SHOP_GPS.lng, JSON.stringify(c1));
  // admin-only
  r = await req('courier1', 'GET', '/api/admin/map');
  check('#9 /api/admin/map is admin-only', r.status === 403, JSON.stringify(r.data));

  // 6. #9 — /api/admin/route: road geometry, or straight segments if OSRM is down
  {
    const pts = `${CUSTOMER.lat},${CUSTOMER.lng};${SHOP_GPS.lat},${SHOP_GPS.lng};${CUSTOMER.lat},${CUSTOMER.lng}`;
    r = await req('admin', 'GET', `/api/admin/route?points=${encodeURIComponent(pts)}`);
    const coords = r.data.coordinates || [];
    const inOran = coords.every(([la, ln]) => typeof la === 'number' && typeof ln === 'number' && la > 35 && la < 36 && ln > -1 && ln < 0);
    check('#9 route: 200, kind road|direct, polyline of real points in Oran',
      r.status === 200 && (r.data.kind === 'road' || r.data.kind === 'direct') && coords.length >= 2 && inOran,
      JSON.stringify(r.data).slice(0, 300));
    if (r.data.kind === 'direct') {
      check('#9 route direct fallback: endpoints are exactly the input points',
        coords[0][0] === CUSTOMER.lat && coords[0][1] === CUSTOMER.lng
        && coords[coords.length - 1][0] === CUSTOMER.lat && coords[coords.length - 1][1] === CUSTOMER.lng,
        JSON.stringify(coords));
    } else {
      check('#9 route road: endpoints near the input points (OSRM snaps to roads)',
        Math.abs(coords[0][0] - CUSTOMER.lat) < 0.01 && Math.abs(coords[0][1] - CUSTOMER.lng) < 0.01
        && Math.abs(coords[coords.length - 1][0] - CUSTOMER.lat) < 0.01 && Math.abs(coords[coords.length - 1][1] - CUSTOMER.lng) < 0.01,
        JSON.stringify(coords.slice(0, 2)) + ' ... ' + JSON.stringify(coords.slice(-2)));
    }
    r = await req('admin', 'GET', '/api/admin/route?points=35.69,-0.58');
    check('#9 route: 1 point -> 400', r.status === 400, JSON.stringify(r.data));
    r = await req('admin', 'GET', '/api/admin/route?points=abc,def;35.69,-0.58');
    check('#9 route: bad numbers -> 400', r.status === 400, JSON.stringify(r.data));
    r = await req('courier1', 'GET', `/api/admin/route?points=${encodeURIComponent(pts)}`);
    check('#9 /api/admin/route is admin-only', r.status === 403, JSON.stringify(r.data));
  }

  // 7. #9 absent case 2: shop GPS never saved — order row inserted directly
  // (registration cannot produce this; the live Gdyel shop has lat/lng NULL
  // in the production DB, and migrateShops makes the columns nullable).
  {
    const db = new DatabaseSync(DB);
    const courier1 = db.prepare("SELECT id FROM couriers WHERE user_id=(SELECT id FROM users WHERE email='adminmap-courier1@blancoo.dz')").get();
    db.prepare("INSERT INTO users (id, role, email, name, phone, password_hash, status, twofa_enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run('u_nogps', 'merchant', 'adminmap-nogps@blancoo.dz', 'No GPS Shop', '0550111999', 'x', 'active', 0, Date.now());
    db.prepare("INSERT INTO shops (id, user_id, trade_name, shop_name, phone, street, commune, lat, lng, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run('sh_nogps', 'u_nogps', 'NoGPS SARL', 'NoGPS', '0550111999', 'Rue Sans GPS', 'Gdyel', null, null, 'approved', Date.now());
    const now = Date.now();
    db.prepare("INSERT INTO orders (id, number, shop_id, courier_id, customer_name, customer_surname, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, pickup_lat, pickup_lng, distance_km, food_amount, delivery_amount, total_amount, items, notes, prep_minutes, status, delivery_code_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run('o_nogps', 9991, 'sh_nogps', courier1.id, 'زبون بلا موقع', '', '0661234699', 'Rue X, Gdyel', 'Gdyel', CUSTOMER.lat, CUSTOMER.lng, null, null, 7.0, 1200, 385, 1585, '[]', '', 20, 'picked_up', 'hash-unused', now, now);
    for (const [ev, s] of [['ev_nogps_1', 'assigned'], ['ev_nogps_2', 'arrived_shop'], ['ev_nogps_3', 'picked_up']]) {
      db.prepare('INSERT INTO order_events (id, order_id, status, note, at) VALUES (?,?,?,?,?)').run(ev, 'o_nogps', s, 'test', now);
    }
    db.close();
    r = await req('admin', 'GET', '/api/admin/map');
    const cn = r.data.couriers.find(c => c.phone === '0550333661');
    const on = cn && cn.current_order;
    check('#9 shop GPS missing: shop + pickup are null, customer + stages still present',
      !!on && on.status === 'picked_up' && on.shop && on.shop.lat === null && on.shop.lng === null
      && on.pickup && on.pickup.lat === null && on.pickup.lng === null
      && on.customer && on.customer.lat === CUSTOMER.lat && on.customer.lng === CUSTOMER.lng
      && typeof on.stage_at.assigned === 'number' && typeof on.stage_at.picked_up === 'number'
      && on.stage_at.arrived_customer === null && on.stage_at.delivered === null,
      JSON.stringify(on));
    check('#9 shop with no GPS is still listed in the shops map data (lat null)',
      r.data.shops.some(s => s.trade_name === 'NoGPS SARL' && s.lat === null), JSON.stringify(r.data.shops.map(s => s.trade_name)));
  }

  // 8. #6/#9 — the deployed admin bundle carries the new client code
  {
    const appJs = fs.readFileSync('./public/app.js', 'utf8');
    const css = fs.readFileSync('./public/style.css', 'utf8');
    check('#9 client: drawCourierRoute + route note + stage list in app.js',
      appJs.includes('drawCourierRoute') && appJs.includes('route-note') && appJs.includes('stage-list') && appJs.includes('/api/admin/route?points='));
    check('#6 client: cleaner map pins + popup styles in CSS', css.includes('.map-pin') && css.includes('.leaflet-popup-content-wrapper'));
    check('#6/#9 client: i18n keys for the popup + route (ar + fr)',
      appJs.includes('routeTitle') && appJs.includes('orderStages') && appJs.includes('positionMissing') && appJs.includes('Itinéraire de la commande'));
  }
} catch (e) {
  failures++;
  console.error('ERROR', e);
} finally {
  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}
