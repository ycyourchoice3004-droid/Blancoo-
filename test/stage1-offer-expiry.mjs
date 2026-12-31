// Stage 1 — 40 s offer expiry (D-18, Option A): the server expires the
// offer too, recording a "miss" in its own table — NEVER the declines
// table (which would corrupt acceptance_rate).
// Full flow against a throwaway DB on a random port (same pattern as
// test/auto-dispatch.mjs). Run: npm test. Exits non-zero on the first failure.
//   offer-missed → 200; the order disappears from THAT courier's board
//        and available-orders, but stays offered to the other courier,
//        who can still accept it.
//   offer-missed twice → 200 both times, exactly one offer_misses row.
//   offer-missed on a taken order or a nonexistent order → 404.
//   a miss does NOT touch acceptance_rate / declined_count (declines
//        table stays empty); a real decline still counts once.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-stage1-miss-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3494;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-stage1-miss-9d2f4b6a8c1e3a5f7b0d4e6a8c2f1b3';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// tiny cookie jar
const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  const jar = jars.get(role);
  if (jar?.cookie) h.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') h['x-csrf-token'] = jar.csrf;
  const res = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  const data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const c = await (await fetch(BASE + '/api/captcha')).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, headers });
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
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));
const orderBody = {
  customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
  customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
  customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1200, prep_minutes: 20,
};
function dbRows(sql, ...args) {
  const db = new DatabaseSync(DB, { readOnly: true });
  const rows = db.prepare(sql).all(...args);
  db.close();
  return rows;
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // ---- setup: admin + shop + two couriers, all approved, online ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Miss Shop', email: 'miss-shop@blancoo.dz', phone: '0550111222', password: 'MissShop1@',
    trade_name: 'Miss SARL', shop_name: 'Miss', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'miss-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'miss-shop@blancoo.dz', 'MissShop1@');
  await authed('shop');
  for (const [suffix, name] of [['a', 'A'], ['b', 'B']]) {
    const role = 'courier' + suffix.toUpperCase();
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: `Miss Livreur ${name}`, email: `miss-courier-${suffix}@blancoo.dz`, phone: `05503335${suffix === 'a' ? '55' : '66'}`, password: 'MissCour1@', vehicle: 'motorbike', documents: docs,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === `miss-courier-${suffix}@blancoo.dz`);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, `miss-courier-${suffix}@blancoo.dz`, 'MissCour1@');
    await authed(role);
    await req(role, 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
    r = await req(role, 'POST', '/api/courier/online', { online: true });
    check(`${role} goes online`, r.status === 200 && r.data.online === true);
  }

  // ---- order 1: A sees it, misses it, it disappears for A only ----
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234701' });
  check('order 1 created searching', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const o1 = r.data.id;
  r = await req('courierA', 'GET', '/api/courier/board');
  check('A board shows order 1 in offers', r.status === 200 && r.data.offers.some(o => o.id === o1), JSON.stringify(r.data.offers));
  r = await req('courierA', 'GET', '/api/courier/available-orders');
  check('A available-orders shows order 1', r.status === 200 && r.data.items.some(o => o.id === o1), JSON.stringify(r.data.items));
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/offer-missed`, {});
  check('A offer-missed → 200', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));
  r = await req('courierA', 'GET', '/api/courier/board');
  check('A board no longer shows order 1', r.status === 200 && !r.data.offers.some(o => o.id === o1), JSON.stringify(r.data.offers));
  r = await req('courierA', 'GET', '/api/courier/available-orders');
  check('A available-orders no longer shows order 1', r.status === 200 && !r.data.items.some(o => o.id === o1), JSON.stringify(r.data.items));
  r = await req('courierB', 'GET', '/api/courier/board');
  check('B board still shows order 1', r.status === 200 && r.data.offers.some(o => o.id === o1), JSON.stringify(r.data.offers));

  // ---- dedupe: a second report is the same miss ----
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/offer-missed`, {});
  check('A offer-missed again → 200', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));
  const misses = dbRows(`SELECT COUNT(*) AS c FROM offer_misses WHERE order_id=?`, o1);
  check('exactly one offer_misses row for order 1', misses[0].c === 1, JSON.stringify(misses));
  const declines = dbRows(`SELECT COUNT(*) AS c FROM declines WHERE order_id=?`, o1);
  check('declines table untouched by the miss', declines[0].c === 0, JSON.stringify(declines));
  const statsA = await req('courierA', 'GET', '/api/courier/stats');
  check('A acceptance_rate still 100 after a miss', statsA.data.acceptance_rate === 100 && statsA.data.courier.declined_count === 0, JSON.stringify(statsA.data));

  // ---- B can still accept the missed order; then it is gone for everyone ----
  r = await req('courierB', 'POST', `/api/courier/orders/${o1}/accept`, {});
  check('B accepts order 1 (missed by A only) → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/offer-missed`, {});
  check('offer-missed on a taken order → 404 NOT_FOUND', r.status === 404 && r.data.error === 'NOT_FOUND', JSON.stringify(r.data));
  r = await req('courierA', 'POST', '/api/courier/orders/o_does_not_exist/offer-missed', {});
  check('offer-missed on a nonexistent order → 404 NOT_FOUND', r.status === 404 && r.data.error === 'NOT_FOUND', JSON.stringify(r.data));

  // ---- a real decline still counts once (misses and declines stay separate) ----
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234702' });
  check('order 2 created searching', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const o2 = r.data.id;
  r = await req('courierA', 'POST', `/api/courier/orders/${o2}/decline`, {});
  check('A declines order 2 → 200', r.status === 200, JSON.stringify(r.data));
  const statsA2 = await req('courierA', 'GET', '/api/courier/stats');
  check('A acceptance_rate drops after a real decline (miss did not)', statsA2.data.courier.declined_count === 1 && statsA2.data.acceptance_rate < 100, JSON.stringify(statsA2.data));
  const misses2 = dbRows(`SELECT COUNT(*) AS c FROM offer_misses WHERE order_id=?`, o2);
  check('no offer_misses row for the declined order 2', misses2[0].c === 0, JSON.stringify(misses2));

  // ---- test script wiring ----
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends stage1-offer-expiry', pkg.scripts.test.includes('node test/stage1-offer-expiry.mjs'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL STAGE1-OFFER-EXPIRY CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
