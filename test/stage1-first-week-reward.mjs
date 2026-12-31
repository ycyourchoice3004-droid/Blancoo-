// Stage 1 — first-week reward credit (Q1–Q5, all the code's rule):
// once only, first week, delivered-only in the first 7 days after
// account creation, credited immediately at the 10th delivery
// (1,500 DA, one rewards row kind='first_week').
// Full flow against a throwaway DB on a random port (same pattern as
// test/auto-dispatch.mjs). Run: npm test. Exits non-zero on the first failure.
//   9 first-week deliveries → no reward row yet.
//   10th delivery (plain deliver, no photo) → exactly one first_week
//        row, 1500 DA; stats referralCredits 1500, firstWeekOrders 10.
//   11th delivery → still exactly one row (once only).
//   a courier whose account was created 8 days ago: 10 deliveries now
//        are AFTER his first week → no reward, firstWeekOrders 0.
//   the partial UNIQUE index exists.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-stage1-reward-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3495;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-stage1-reward-1b7e5a9c3f6d2a8e4c0b9d7f5a3c1e8';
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
function dbWrite(sql, ...args) {
  const db = new DatabaseSync(DB);
  const r = db.prepare(sql).run(...args);
  db.close();
  return r;
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

async function deliverOne(role, phone, viaPhoto) {
  const o = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: phone });
  if (o.status !== 200 || o.data.status !== 'searching') throw new Error('order create failed: ' + JSON.stringify(o.data));
  const id = o.data.id;
  const code = o.data.delivery_code; // Stage 5: /deliver requires the code the create returned once
  let r = await req(role, 'POST', `/api/courier/orders/${id}/accept`, {});
  if (r.status !== 200) throw new Error('accept failed: ' + JSON.stringify(r.data));
  r = await req(role, 'POST', `/api/courier/orders/${id}/stage`, { stage: 'arrived_shop', lat: 35.6969, lng: -0.6331 });
  if (r.status !== 200) throw new Error('arrived_shop failed: ' + JSON.stringify(r.data));
  r = await req(role, 'POST', `/api/courier/orders/${id}/stage`, { stage: 'picked_up' });
  if (r.status !== 200) throw new Error('picked_up failed: ' + JSON.stringify(r.data));
  r = await req(role, 'POST', `/api/courier/orders/${id}/stage`, { stage: 'arrived_customer', lat: 35.6892, lng: -0.5843 });
  if (r.status !== 200) throw new Error('arrived_customer failed: ' + JSON.stringify(r.data));
  r = viaPhoto
    ? await req(role, 'POST', `/api/courier/orders/${id}/deliver-photo`, { dataBase64: jpegB64 })
    : await req(role, 'POST', `/api/courier/orders/${id}/deliver`, { code });
  if (r.status !== 200 || r.data.status !== 'delivered') throw new Error('deliver failed: ' + JSON.stringify(r.data));
  return id;
}

try {
  // ---- setup: admin + shop + two couriers, all approved, online ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Reward Shop', email: 'reward-shop@blancoo.dz', phone: '0550111222', password: 'RewardShop1@',
    trade_name: 'Reward SARL', shop_name: 'Reward', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'reward-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'reward-shop@blancoo.dz', 'RewardShop1@');
  await authed('shop');
  const courierIds = {};
  for (const [suffix, name] of [['a', 'A'], ['b', 'B']]) {
    const role = 'courier' + suffix.toUpperCase();
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: `Reward Livreur ${name}`, email: `reward-courier-${suffix}@blancoo.dz`, phone: `05503335${suffix === 'a' ? '55' : '66'}`, password: 'RewardCour1@', vehicle: 'motorbike', documents: docs,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === `reward-courier-${suffix}@blancoo.dz`);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, `reward-courier-${suffix}@blancoo.dz`, 'RewardCour1@');
    await authed(role);
    await req(role, 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
    r = await req(role, 'POST', '/api/courier/online', { online: true });
    check(`${role} goes online`, r.status === 200 && r.data.online === true);
    courierIds[role] = dbRows(`SELECT id, created_at FROM couriers WHERE user_id=?`, cu.id)[0];
  }
  // Courier B's account is 8 days old: his first week is over, so
  // deliveries now must NOT count toward the reward.
  dbWrite(`UPDATE couriers SET created_at=? WHERE id=?`, Date.now() - 8 * 86400 * 1000, courierIds.courierB.id);

  // ---- courier A (fresh account): 9 deliveries → no reward yet ----
  for (let i = 1; i <= 9; i++) await deliverOne('courierA', `06612347${String(10 + i).padStart(2, '0')}`, true);
  let rows = dbRows(`SELECT * FROM rewards WHERE courier_id=? AND kind='first_week'`, courierIds.courierA.id);
  check('A after 9 deliveries: no first_week row yet', rows.length === 0, JSON.stringify(rows));
  let stats = await req('courierA', 'GET', '/api/courier/stats');
  check('A stats after 9: firstWeekOrders 9, referralCredits 0', stats.data.firstWeekOrders === 9 && stats.data.referralCredits === 0, JSON.stringify(stats.data));

  // ---- 10th delivery (plain deliver, no photo) → the 1,500 DA credit ----
  await deliverOne('courierA', '0661234720', false);
  rows = dbRows(`SELECT * FROM rewards WHERE courier_id=? AND kind='first_week'`, courierIds.courierA.id);
  check('A after 10th delivery: exactly one first_week row, 1500 DA', rows.length === 1 && rows[0].amount === 1500, JSON.stringify(rows));
  stats = await req('courierA', 'GET', '/api/courier/stats');
  check('A stats after 10: firstWeekOrders 10, referralCredits 1500', stats.data.firstWeekOrders === 10 && stats.data.referralCredits === 1500, JSON.stringify(stats.data));

  // ---- 11th delivery → still exactly one row (once only) ----
  await deliverOne('courierA', '0661234721', true);
  rows = dbRows(`SELECT * FROM rewards WHERE courier_id=? AND kind='first_week'`, courierIds.courierA.id);
  check('A after 11th delivery: still exactly one first_week row', rows.length === 1 && rows[0].amount === 1500, JSON.stringify(rows));

  // ---- courier B (account 8 days old): 10 deliveries → no reward ----
  for (let i = 1; i <= 10; i++) await deliverOne('courierB', `06612348${String(10 + i).padStart(2, '0')}`, true);
  rows = dbRows(`SELECT * FROM rewards WHERE courier_id=? AND kind='first_week'`, courierIds.courierB.id);
  check('B (first week over) after 10 deliveries: no first_week row', rows.length === 0, JSON.stringify(rows));
  stats = await req('courierB', 'GET', '/api/courier/stats');
  check('B stats: firstWeekOrders 0, referralCredits 0', stats.data.firstWeekOrders === 0 && stats.data.referralCredits === 0, JSON.stringify(stats.data));

  // ---- index backstop exists ----
  const idx = dbRows(`SELECT name FROM sqlite_master WHERE type='index' AND name='idx_rewards_one_first_week'`);
  check('partial UNIQUE index exists', idx.length === 1, JSON.stringify(idx));

  // ---- test script wiring ----
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends stage1-first-week-reward', pkg.scripts.test.includes('node test/stage1-first-week-reward.mjs'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL STAGE1-FIRST-WEEK-REWARD CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
