// Blancoo admin delivery prices (22 Dec 2026) — GET/POST /api/admin/prices:
// admin-only endpoint for the delivery price (55 DZD/km, minimum 250 DZD
// by default). Full flow against a throwaway DB on a random port (same
// pattern as test/notes-30-server.mjs). Run: npm test. Exits non-zero on
// the first failure.
//   GET  /api/admin/prices            → {ok, per_km, min_fee} (defaults
//                                        55/250 when nothing was saved)
//   POST /api/admin/prices {per_km, min_fee} → validates (per_km a number
//        > 0, max 1000; min_fee a number >= 0, max 10000; missing /
//        non-number / out of range → 400 INVALID_PRICE), saves, audits
//        'admin_price_change' (old → new), returns the new values.
//   New orders use the saved price; existing orders keep the price they
//   were created with. Non-admin → 403, unauthenticated → 401.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-prices-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3469;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-admin-prices-9f2c4a7e1b5d8a3c6e0f4a2b8d';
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

const SHOP_GPS = { lat: 35.6969, lng: -0.6331 }; // shop GPS at registration
// Far customer (~9.5 km from the shop, still inside Oran): the fee is well
// above the 250 minimum, so a per_km change moves the fee visibly.
const CUSTOMER = { lat: 35.7500, lng: -0.5500 };
const orderBody = (phone) => ({
  customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: phone,
  customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
  customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1500,
  items: ['sandwich', 'pizza'], prep_minutes: 20,
});
// Independent haversine + the documented formula
// (max(min_fee, round(round(distance_km, 1) * per_km))) — the test
// recomputes the expected fee from the GPS points, it does not copy the
// server's number.
function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function expectedFee(perKm, minFee) {
  const d = haversineKm(SHOP_GPS.lat, SHOP_GPS.lng, CUSTOMER.lat, CUSTOMER.lng);
  return Math.max(minFee, Math.round(Math.round(d * 10) / 10 * perKm));
}
function dbRead(sql, ...args) {
  const db = new DatabaseSync(DB, { readOnly: true });
  try { return db.prepare(sql).all(...args); }
  finally { db.close(); }
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 1. health + setup admin
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'prices-admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'PricesAdmin1!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'prices-admin@blancoo.dz', 'PricesAdmin1!');
  await authed('admin');

  // 2. GET defaults + gating (before any price was ever saved)
  r = await req('anon', 'GET', '/api/admin/prices');
  check('GET prices unauthenticated → 401', r.status === 401 && r.data.error === 'UNAUTHORIZED', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/admin/prices');
  check('GET prices defaults 55/250', r.status === 200 && r.data.ok === true && r.data.per_km === 55 && r.data.min_fee === 250, JSON.stringify(r.data));

  // 3. register + approve one shop (needed to create orders)
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Prices Shop', email: 'prices-shop@blancoo.dz', phone: '0550111666', password: 'PricesShop1@',
    trade_name: 'Prices SARL', shop_name: 'Prices', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-1122335', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'prices-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'prices-shop@blancoo.dz', 'PricesShop1@');
  await authed('shop');

  r = await req('shop', 'GET', '/api/admin/prices');
  check('GET prices non-admin (shop) → 403', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));

  // 4. Order A at the default price — the fee must match the formula.
  const feeDefault = expectedFee(55, 250);
  check('sanity: default fee is above the minimum (per_km visible)', feeDefault > 250, `fee=${feeDefault}`);
  r = await req('shop', 'POST', '/api/orders', orderBody('0661234801'));
  check('create order A at default price', r.status === 200 && r.data.delivery_amount === feeDefault, JSON.stringify(r.data));
  const orderA = r.data.id;
  const orderRow = (id) => dbRead('SELECT * FROM orders WHERE id=?', id)[0];
  check('order A stored with the default fee', orderRow(orderA).delivery_amount === feeDefault, JSON.stringify(orderRow(orderA)));

  // 5. POST validation errors — every one is 400 INVALID_PRICE and the
  //    saved price stays at the defaults afterwards.
  const badPosts = [
    ['negative per_km', { per_km: -1, min_fee: 250 }],
    ['zero per_km', { per_km: 0, min_fee: 250 }],
    ['missing min_fee', { per_km: 60 }],
    ['missing per_km', { min_fee: 300 }],
    ['string per_km', { per_km: '60', min_fee: 300 }],
    ['string min_fee', { per_km: 60, min_fee: '300' }],
    ['negative min_fee', { per_km: 60, min_fee: -5 }],
    ['per_km over cap', { per_km: 1001, min_fee: 250 }],
    ['min_fee over cap', { per_km: 55, min_fee: 10001 }],
    ['empty body', {}],
  ];
  for (const [name, body] of badPosts) {
    r = await req('admin', 'POST', '/api/admin/prices', body);
    check(`POST prices ${name} → 400 INVALID_PRICE`, r.status === 400 && r.data.error === 'INVALID_PRICE', JSON.stringify(r.data));
  }
  r = await req('admin', 'GET', '/api/admin/prices');
  check('price still 55/250 after all rejected POSTs', r.status === 200 && r.data.per_km === 55 && r.data.min_fee === 250, JSON.stringify(r.data));

  // 6. POST gating: non-admin and unauthenticated are rejected.
  r = await req('shop', 'POST', '/api/admin/prices', { per_km: 60, min_fee: 300 });
  check('POST prices non-admin (shop) → 403', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));
  r = await req('anon', 'POST', '/api/admin/prices', { per_km: 60, min_fee: 300 });
  check('POST prices unauthenticated → 401', r.status === 401 && r.data.error === 'UNAUTHORIZED', JSON.stringify(r.data));

  // 7. POST success: new values are saved, returned, and persisted.
  r = await req('admin', 'POST', '/api/admin/prices', { per_km: 60, min_fee: 300 });
  check('POST prices 60/300 → 200 with new values', r.status === 200 && r.data.ok === true && r.data.per_km === 60 && r.data.min_fee === 300, JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/admin/prices');
  check('GET prices persists 60/300', r.status === 200 && r.data.per_km === 60 && r.data.min_fee === 300, JSON.stringify(r.data));
  const auditRows = dbRead("SELECT * FROM audit_logs WHERE action='admin_price_change' ORDER BY at");
  check('audit entry written for the price change', auditRows.length === 1, JSON.stringify(auditRows));
  check('audit entry records old → new', auditRows.length === 1 && auditRows[0].details.includes('55') && auditRows[0].details.includes('60')
    && auditRows[0].details.includes('250') && auditRows[0].details.includes('300'), JSON.stringify(auditRows[0]?.details));

  // 8. New order uses the new price; the old order keeps its old price.
  const feeNew = expectedFee(60, 300);
  check('sanity: new fee differs from the default fee', feeNew !== feeDefault, `new=${feeNew} old=${feeDefault}`);
  r = await req('shop', 'POST', '/api/orders', orderBody('0661234802'));
  check('create order B at the new price', r.status === 200 && r.data.delivery_amount === feeNew, JSON.stringify(r.data));
  const orderB = r.data.id;
  check('order B stored with the new fee', orderRow(orderB).delivery_amount === feeNew, JSON.stringify(orderRow(orderB)));
  check('order A still keeps its original fee', orderRow(orderA).delivery_amount === feeDefault, JSON.stringify(orderRow(orderA)));

  // 9. A second change works and is audited too; restoring the defaults
  //    proves repeated saves (the admin UI will POST again after a change).
  r = await req('admin', 'POST', '/api/admin/prices', { per_km: 55, min_fee: 250 });
  check('POST prices back to 55/250 → 200', r.status === 200 && r.data.per_km === 55 && r.data.min_fee === 250, JSON.stringify(r.data));
  const auditRows2 = dbRead("SELECT * FROM audit_logs WHERE action='admin_price_change' ORDER BY at");
  check('second price change is audited too', auditRows2.length === 2, JSON.stringify(auditRows2));
  check('second audit entry records 60 → 55', auditRows2.length === 2 && auditRows2[1].details.includes('60') && auditRows2[1].details.includes('55'), JSON.stringify(auditRows2[1]?.details));
  r = await req('admin', 'GET', '/api/admin/prices');
  check('GET prices back to defaults after restore', r.status === 200 && r.data.per_km === 55 && r.data.min_fee === 250, JSON.stringify(r.data));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL ADMIN-PRICES CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
