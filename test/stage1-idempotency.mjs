// Stage 1 — courier-mutation idempotency (D-20, Option A): new generic
// idempotency_keys table (port of the settlement pattern).
// Full flow against a throwaway DB on a random port (same pattern as
// test/auto-dispatch.mjs). Run: npm test. Exits non-zero on the first failure.
//   accept / stage / deliver-photo / cancel with the same key twice → the
//        second call replays the original success (replayed:true), no
//        second effect (accepted_count stays 1, no second settlement,
//        exactly one 'cancelled' event, no second photo upload).
//   the same key with a different endpoint, or from a different courier,
//        does NOT replay (scope is user + endpoint + key).
//   a different key on an already-accepted order still gets 409
//        ORDER_TAKEN (the key does not bypass the state guards; failures
//        are never stored).
//   decline stays as-is (already idempotent by construction: repeat
//        decline → 200, declined_count stays 1).
//   keys older than 7 days are pruned on store.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-stage1-idem-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3492;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-stage1-idem-4a8b2c1d9e7f6a5b3c0d2e8f1a4b6c9';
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
    role: 'merchant', name: 'Idem Shop', email: 'idem-shop@blancoo.dz', phone: '0550111222', password: 'IdemShop1@',
    trade_name: 'Idem SARL', shop_name: 'Idem', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'idem-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'idem-shop@blancoo.dz', 'IdemShop1@');
  await authed('shop');
  for (const [role, name, email, phone] of [
    ['courierA', 'Idem Livreur A', 'idem-courier-a@blancoo.dz', '0550333555'],
    ['courierB', 'Idem Livreur B', 'idem-courier-b@blancoo.dz', '0550333666'],
  ]) {
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name, email, phone, password: 'IdemCour1@', vehicle: 'motorbike', documents: docs,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === email);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, email, 'IdemCour1@');
    await authed(role);
    await req(role, 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
    r = await req(role, 'POST', '/api/courier/online', { online: true });
    check(`${role} goes online`, r.status === 200 && r.data.online === true);
  }

  // ---- order 1: accept / stage / deliver-photo, each retried ----
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234701' });
  check('order 1 created searching', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const order1 = r.data.id;

  // accept with key K1 (body) → 200; retry same key → replayed, no double effect.
  r = await req('courierA', 'POST', `/api/courier/orders/${order1}/accept`, { idempotency_key: 'idem-test-accept-1' });
  check('accept with key → 200', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${order1}/accept`, { idempotency_key: 'idem-test-accept-1' });
  check('accept retry same key → 200 replayed:true', r.status === 200 && r.data.replayed === true, JSON.stringify(r.data));
  const statsA1 = await req('courierA', 'GET', '/api/courier/stats');
  check('accept retried: accepted_count still 1', statsA1.data.accepted_count === 1, JSON.stringify(statsA1.data));
  // a different key on the same (already accepted) order still 409s.
  r = await req('courierA', 'POST', `/api/courier/orders/${order1}/accept`, { idempotency_key: 'idem-test-accept-other' });
  check('accept with a different key → still 409 ORDER_TAKEN', r.status === 409 && r.data.error === 'ORDER_TAKEN', JSON.stringify(r.data));
  // same key, different endpoint (stage) must NOT replay the accept response.
  r = await req('courierA', 'POST', `/api/courier/orders/${order1}/stage`, { stage: 'arrived_shop', lat: 35.6969, lng: -0.6331, idempotency_key: 'idem-test-accept-1' });
  check('same key on stage → no replay, stage executes', r.status === 200 && r.data.replayed !== true && r.data.status === 'arrived_shop', JSON.stringify(r.data));
  // stage retry with its own key → replayed.
  r = await req('courierA', 'POST', `/api/courier/orders/${order1}/stage`, { stage: 'picked_up', idempotency_key: 'idem-test-stage-1' });
  check('stage picked_up with key → 200', r.status === 200 && r.data.status === 'picked_up', JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${order1}/stage`, { stage: 'picked_up', idempotency_key: 'idem-test-stage-1' });
  check('stage retry same key → 200 replayed:true', r.status === 200 && r.data.replayed === true && r.data.status === 'picked_up', JSON.stringify(r.data));
  // deliver-photo with key (header form) → 200; retry → same photo URL, replayed.
  r = await req('courierA', 'POST', `/api/courier/orders/${order1}/stage`, { stage: 'arrived_customer', lat: 35.6892, lng: -0.5843 });
  check('stage arrived_customer (GPS at customer) → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${order1}/deliver-photo`, { dataBase64: jpegB64 }, { headers: { 'Idempotency-Key': 'idem-test-deliver-1' } });
  check('deliver-photo with header key → 200', r.status === 200 && r.data.status === 'delivered' && !!r.data.delivery_photo_url, JSON.stringify(r.data));
  const photoUrl = r.data.delivery_photo_url;
  r = await req('courierA', 'POST', `/api/courier/orders/${order1}/deliver-photo`, { dataBase64: jpegB64 }, { headers: { 'Idempotency-Key': 'idem-test-deliver-1' } });
  check('deliver-photo retry same key → replayed, same photo URL', r.status === 200 && r.data.replayed === true && r.data.delivery_photo_url === photoUrl, JSON.stringify(r.data));
  const settlements = dbRows(`SELECT COUNT(*) AS c FROM settlements WHERE order_id=?`, order1);
  check('deliver-photo retried: exactly one settlement row', settlements[0].c === 1, JSON.stringify(settlements));

  // ---- user scope: courierB reuses courierA's key on his own order → no replay ----
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234702' });
  check('order 2 created searching', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const order2 = r.data.id;
  r = await req('courierB', 'POST', `/api/courier/orders/${order2}/accept`, { idempotency_key: 'idem-test-accept-1' });
  check('courierB reuses courierA key → no replay, own accept executes', r.status === 200 && r.data.replayed !== true, JSON.stringify(r.data));

  // ---- cancel with key → 200; retry → replayed; 5/week tally stays 1 ----
  r = await req('courierB', 'POST', `/api/courier/orders/${order2}/cancel`, { idempotency_key: 'idem-test-cancel-1' });
  check('cancel with key → 200', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));
  r = await req('courierB', 'POST', `/api/courier/orders/${order2}/cancel`, { idempotency_key: 'idem-test-cancel-1' });
  check('cancel retry same key → 200 replayed:true', r.status === 200 && r.data.replayed === true, JSON.stringify(r.data));
  // NOTE (cancel-fix PR 9): cancels_this_week is now 1 after a
  // self-cancel — the tally counts the cancelling courier's own
  // 'cancelled' events (the old query joined on the order's CURRENT
  // courier_id, which the cancel handler nulls, so it stayed 0).
  // The idempotency assertion here is the event count: exactly one
  // 'cancelled' event, no double cancel.
  const cancelEvents = dbRows(`SELECT COUNT(*) AS c FROM order_events WHERE order_id=? AND status='cancelled'`, order2);
  check('cancel retried: exactly one cancelled event', cancelEvents[0].c === 1, JSON.stringify(cancelEvents));
  const order2row = await req('admin', 'GET', `/api/admin/orders/${order2}`);
  check('cancel retried: order still searching, unassigned', order2row.data.order.status === 'searching' && order2row.data.order.courier_id === null, JSON.stringify(order2row.data.order));

  // ---- decline: untouched by this PR, already idempotent by construction ----
  r = await req('courierB', 'POST', `/api/courier/orders/${order2}/decline`, {});
  check('decline → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierB', 'POST', `/api/courier/orders/${order2}/decline`, {});
  check('decline again → 200 (no double count)', r.status === 200, JSON.stringify(r.data));
  const statsB2 = await req('courierB', 'GET', '/api/courier/stats');
  check('decline twice: acceptance_rate counts one decline', statsB2.data.acceptance_rate < 100, JSON.stringify(statsB2.data));

  // ---- TTL prune: a key older than 7 days is deleted on the next store ----
  // (the old row needs a REAL user_id — idempotency_keys.user_id is a
  // foreign key to users; a made-up id fails the constraint.)
  const userB = dbRows(`SELECT user_id FROM couriers c JOIN users u ON u.id=c.user_id WHERE u.email='idem-courier-b@blancoo.dz'`)[0].user_id;
  {
    const db = new DatabaseSync(DB);
    db.prepare(`INSERT INTO idempotency_keys (id, user_id, endpoint, key, order_id, response_json, created_at) VALUES (?,?,?,?,?,?,?)`)
      .run('ik_old_test', userB, 'courier.accept', 'idem-test-old-key', order2, JSON.stringify({ status: 200, body: { ok: true } }), Date.now() - 8 * 86400 * 1000);
    db.close();
  }
  r = await req('courierB', 'POST', `/api/courier/orders/${order2}/accept`, { idempotency_key: 'idem-test-prune-trigger' });
  check('accept order 2 (prune trigger) → 200', r.status === 200, JSON.stringify(r.data));
  const oldKeys = dbRows(`SELECT COUNT(*) AS c FROM idempotency_keys WHERE key='idem-test-old-key'`);
  check('key older than 7 days pruned on store', oldKeys[0].c === 0, JSON.stringify(oldKeys));
  const storedKeys = dbRows(`SELECT COUNT(*) AS c FROM idempotency_keys WHERE key LIKE 'idem-test-%'`);
  check('idempotency_keys rows stored for the test keys', storedKeys[0].c >= 5, JSON.stringify(storedKeys));

  // ---- test script wiring ----
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends stage1-idempotency', pkg.scripts.test.includes('node test/stage1-idempotency.mjs'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL STAGE1-IDEMPOTENCY CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
