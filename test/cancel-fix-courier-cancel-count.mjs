// Cancel-fix PR 9 — a courier's own cancel counts toward the 5/week limit.
// Full flow against a throwaway DB on a random port (same pattern as
// test/stage1-courier-busy.mjs). Run: npm test. Exits non-zero on the first failure.
//   the bug (main 5755b286): the tally joined on the order's CURRENT
//        courier_id, but the courier-cancel handler sets courier_id=NULL —
//        so a self-cancel never counted and the 429 CANCEL_LIMIT could
//        never trigger from the courier endpoint.
//   the fix: the 'cancelled' event records the cancelling courier
//        (order_events.courier_id); the tally counts that courier's own
//        'cancelled' events in the last 7 days.
//   1 self-cancel → cancels_this_week = 1 (was 0 on main).
//   5 self-cancels → 6th cancel → 429 CANCEL_LIMIT, order stays assigned.
//   one courier's cancels do not count for another courier.
//   admin cancel of an assigned order counts in that courier's tally
//        (preserved behaviour); admin cancel of a searching order counts
//        for nobody.
//   cancels older than 7 days fall out of the window (backdated events).
//   CANNOT_CANCEL still enforced past pickup; cancel still returns the
//        order to searching; the migration column + index exist.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-cancel-fix-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3500;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-cancel-fix-secret-please-change-me-0123456789abcdef';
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
// Direct writes while the server holds the DB open (WAL): retry on SQLITE_BUSY.
async function dbWrite(sql, ...args) {
  let lastErr = '';
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const db = new DatabaseSync(DB);
      const info = db.prepare(sql).run(...args);
      db.close();
      return info;
    } catch (e) {
      lastErr = String(e.message || e);
      if (lastErr.includes('SQLITE_BUSY')) { await new Promise(r => setTimeout(r, 100)); continue; }
      throw e;
    }
  }
  throw new Error('dbWrite failed after retries: ' + lastErr);
}
async function cancelsOf(role) {
  const r = await req(role, 'GET', '/api/courier/stats');
  return r.data?.cancels_this_week;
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
    role: 'merchant', name: 'Cancel Shop', email: 'cancel-shop@blancoo.dz', phone: '0550111222', password: 'CancelShop1@',
    trade_name: 'Cancel SARL', shop_name: 'Cancel', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'cancel-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'cancel-shop@blancoo.dz', 'CancelShop1@');
  await authed('shop');
  const courierIds = {};
  for (const [suffix, name] of [['a', 'A'], ['b', 'B']]) {
    const role = 'courier' + name;
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: `Cancel Livreur ${name}`, email: `cancel-courier-${suffix}@blancoo.dz`, phone: `05503335${suffix === 'a' ? '55' : '66'}`, password: 'CancelCour1@', vehicle: 'motorbike', documents: docs,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === `cancel-courier-${suffix}@blancoo.dz`);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, `cancel-courier-${suffix}@blancoo.dz`, 'CancelCour1@');
    await authed(role);
    await req(role, 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
    r = await req(role, 'POST', '/api/courier/online', { online: true });
    check(`${role} goes online`, r.status === 200 && r.data.online === true);
    courierIds[role] = dbRows(`SELECT id FROM couriers WHERE user_id=?`, cu.id)[0].id;
  }
  async function newOrder(phone) {
    const rr = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: phone });
    check(`order created (${phone})`, rr.status === 200 && rr.data.status === 'searching', JSON.stringify(rr.data));
    return rr.data.id;
  }
  async function acceptAndCancel(role, orderId, label) {
    let rr = await req(role, 'POST', `/api/courier/orders/${orderId}/accept`, {});
    check(`${label}: accept → 200`, rr.status === 200, JSON.stringify(rr.data));
    rr = await req(role, 'POST', `/api/courier/orders/${orderId}/cancel`, {});
    check(`${label}: cancel → 200`, rr.status === 200, JSON.stringify(rr.data));
    return rr;
  }

  // ---- 0. migration: column + index exist on the fresh DB ----
  const cols = dbRows(`PRAGMA table_info(order_events)`);
  check('order_events has courier_id column', cols.some(c => c.name === 'courier_id'), JSON.stringify(cols.map(c => c.name)));
  const idx = dbRows(`SELECT name FROM sqlite_master WHERE type='index' AND name='idx_events_courier_cancel'`);
  check('idx_events_courier_cancel exists', idx.length === 1, JSON.stringify(idx));
  check('A baseline cancels_this_week = 0', (await cancelsOf('courierA')) === 0);
  check('B baseline cancels_this_week = 0', (await cancelsOf('courierB')) === 0);

  // ---- 1. one self-cancel counts (THE BUG: was 0 on main) ----
  const o1 = await newOrder('0661234701');
  await acceptAndCancel('courierA', o1, 'A cancel #1');
  check('A cancels_this_week = 1 after one self-cancel', (await cancelsOf('courierA')) === 1);
  const ev1 = dbRows(`SELECT courier_id, status FROM order_events WHERE order_id=? AND status='cancelled'`, o1);
  check('cancel event records courier A', ev1.length === 1 && ev1[0].courier_id === courierIds.courierA, JSON.stringify(ev1));
  const o1row = dbRows(`SELECT status, courier_id FROM orders WHERE id=?`, o1);
  check('order 1 back to searching, unassigned', o1row[0].status === 'searching' && o1row[0].courier_id === null, JSON.stringify(o1row));

  // ---- 2. CANNOT_CANCEL still enforced past pickup ----
  const o2 = await newOrder('0661234702');
  r = await req('courierA', 'POST', `/api/courier/orders/${o2}/accept`, {});
  check('A accepts order 2 → 200', r.status === 200, JSON.stringify(r.data));
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — the couriers
  // posted GPS at the customer when going online, so the shop position
  // is sent with the stage call.
  r = await req('courierA', 'POST', `/api/courier/orders/${o2}/stage`, { stage: 'arrived_shop', lat: 35.6969, lng: -0.6331 });
  check('A stage arrived_shop → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o2}/stage`, { stage: 'picked_up' });
  check('A stage picked_up → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o2}/cancel`, {});
  check('A cancel after pickup → 400 CANNOT_CANCEL', r.status === 400 && r.data.error === 'CANNOT_CANCEL', JSON.stringify(r.data));
  check('A tally still 1 after refused cancel', (await cancelsOf('courierA')) === 1);
  // Deliver order 2 so it leaves A free (photo path, main behaviour).
  r = await req('courierA', 'POST', `/api/courier/orders/${o2}/stage`, { stage: 'arrived_customer', lat: 35.6892, lng: -0.5843 });
  check('A stage arrived_customer → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o2}/deliver-photo`, { dataBase64: jpegB64 });
  check('A deliver-photo order 2 → 200', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  // ---- 3. cancel up to the 5/week limit ----
  for (const [i, phone] of [[2, '0661234703'], [3, '0661234704'], [4, '0661234705'], [5, '0661234706']]) {
    const oid = await newOrder(phone);
    await acceptAndCancel('courierA', oid, `A cancel #${i}`);
    check(`A cancels_this_week = ${i} after cancel #${i}`, (await cancelsOf('courierA')) === i);
  }

  // ---- 4. the 6th cancel is refused with 429 ----
  const o7 = await newOrder('0661234707');
  r = await req('courierA', 'POST', `/api/courier/orders/${o7}/accept`, {});
  check('A accepts order 7 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o7}/cancel`, {});
  check('A 6th cancel → 429 CANCEL_LIMIT', r.status === 429 && r.data.error === 'CANCEL_LIMIT', JSON.stringify(r.data));
  check('A tally still 5 after refused cancel', (await cancelsOf('courierA')) === 5);
  const o7row = dbRows(`SELECT status, courier_id FROM orders WHERE id=?`, o7);
  check('order 7 stays assigned to A after refused cancel', o7row[0].status === 'assigned' && o7row[0].courier_id === courierIds.courierA, JSON.stringify(o7row));

  // ---- 5. one courier's cancels do not count for another ----
  check('B tally still 0 after A hit the limit', (await cancelsOf('courierB')) === 0);
  const o8 = await newOrder('0661234708');
  await acceptAndCancel('courierB', o8, 'B cancel #1');
  check('B cancels_this_week = 1 after one self-cancel', (await cancelsOf('courierB')) === 1);
  check('A tally still 5', (await cancelsOf('courierA')) === 5);

  // ---- 6. admin cancel of an assigned order counts in that courier's tally ----
  const o9 = await newOrder('0661234709');
  r = await req('courierB', 'POST', `/api/courier/orders/${o9}/accept`, {});
  check('B accepts order 9 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${o9}/cancel`, { reason: 'test admin cancel' });
  check('admin cancels assigned order 9 → 200', r.status === 200, JSON.stringify(r.data));
  check('B tally = 2 after admin cancel of his order', (await cancelsOf('courierB')) === 2);
  const ev9 = dbRows(`SELECT courier_id FROM order_events WHERE order_id=? AND status='cancelled'`, o9);
  check('admin-cancel event records courier B', ev9.length === 1 && ev9[0].courier_id === courierIds.courierB, JSON.stringify(ev9));

  // ---- 7. admin cancel of a searching order counts for nobody ----
  const o10 = await newOrder('0661234710');
  r = await req('admin', 'POST', `/api/admin/orders/${o10}/cancel`, { reason: 'test admin cancel unassigned' });
  check('admin cancels searching order 10 → 200', r.status === 200, JSON.stringify(r.data));
  check('A tally still 5 after unassigned admin cancel', (await cancelsOf('courierA')) === 5);
  check('B tally still 2 after unassigned admin cancel', (await cancelsOf('courierB')) === 2);
  const ev10 = dbRows(`SELECT courier_id FROM order_events WHERE order_id=? AND status='cancelled'`, o10);
  check('unassigned admin-cancel event records NULL courier', ev10.length === 1 && ev10[0].courier_id === null, JSON.stringify(ev10));

  // ---- 8. cancels older than 7 days fall out of the window ----
  // A still holds order 7 (its 6th cancel was refused) — the D-17 busy
  // rule forbids accepting another order, so deliver it first (photo
  // path, as in section 2) to free A.
  r = await req('courierA', 'POST', `/api/courier/orders/${o7}/stage`, { stage: 'arrived_shop', lat: 35.6969, lng: -0.6331 });
  check('A stage arrived_shop order 7 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o7}/stage`, { stage: 'picked_up' });
  check('A stage picked_up order 7 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o7}/stage`, { stage: 'arrived_customer', lat: 35.6892, lng: -0.5843 });
  check('A stage arrived_customer order 7 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o7}/deliver-photo`, { dataBase64: jpegB64 });
  check('A deliver-photo order 7 → 200 (A free again)', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  const eightDaysAgo = Date.now() - 8 * 86400 * 1000;
  await dbWrite(`UPDATE order_events SET at=? WHERE courier_id=? AND status='cancelled'`, eightDaysAgo, courierIds.courierA);
  check('A tally = 0 after his cancels age past 7 days', (await cancelsOf('courierA')) === 0);
  const o11 = await newOrder('0661234711');
  await acceptAndCancel('courierA', o11, 'A cancel after window reset');
  check('A tally = 1 after a fresh cancel', (await cancelsOf('courierA')) === 1);

  // ---- test script wiring ----
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends cancel-fix-courier-cancel-count', pkg.scripts.test.includes('node test/cancel-fix-courier-cancel-count.mjs'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL CANCEL-FIX CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
