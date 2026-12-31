// Stage 1 — COURIER_BUSY (D-17, Option A): one active order per courier.
// Full flow against a throwaway DB on a random port (same pattern as
// test/auto-dispatch.mjs). Run: npm test. Exits non-zero on the first failure.
//   self-accept of a second order → 409 COURIER_BUSY.
//   admin assign (manual) to a busy courier → 409; to a free one → 200.
//   admin assign (auto-picker) skips busy couriers (picks the free one);
//        with all couriers busy → 404 NO_COURIER.
//   reassign to a busy courier → 409; to a free one → 200.
//   accept-for-courier to a busy courier → 409; to a free one → 200.
//   the manual picker list (/api/admin/couriers/online) hides busy couriers.
//   the partial UNIQUE index is the backstop: a direct DB UPDATE assigning
//        a second active order to the same courier fails on the index.
//   busy clears on deliver and on cancel — the courier can accept again.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-stage1-busy-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3493;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-stage1-busy-7c3e9a1b5d8f2a4c6e0b9d7f5a3c1e8';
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
  // ---- setup: admin + shop + three couriers, all approved, online ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Busy Shop', email: 'busy-shop@blancoo.dz', phone: '0550111222', password: 'BusyShop1@',
    trade_name: 'Busy SARL', shop_name: 'Busy', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'busy-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'busy-shop@blancoo.dz', 'BusyShop1@');
  await authed('shop');
  const courierIds = {};
  for (const [suffix, name] of [['a', 'A'], ['b', 'B'], ['c', 'C']]) {
    const role = 'courier' + suffix.toUpperCase();
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: `Busy Livreur ${name}`, email: `busy-courier-${suffix}@blancoo.dz`, phone: `05503335${suffix === 'a' ? '55' : suffix === 'b' ? '66' : '77'}`, password: 'BusyCour1@', vehicle: 'motorbike', documents: docs,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === `busy-courier-${suffix}@blancoo.dz`);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, `busy-courier-${suffix}@blancoo.dz`, 'BusyCour1@');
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

  // ---- 1. self-accept: second accept → 409 COURIER_BUSY ----
  const o1 = await newOrder('0661234701');
  const o2 = await newOrder('0661234702');
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/accept`, {});
  check('A accepts order 1 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o2}/accept`, {});
  check('A accepts order 2 (busy) → 409 COURIER_BUSY', r.status === 409 && r.data.error === 'COURIER_BUSY', JSON.stringify(r.data));

  // ---- 2. admin assign manual: busy → 409, free → 200 ----
  r = await req('admin', 'POST', `/api/admin/orders/${o2}/assign`, { courierId: courierIds.courierA });
  check('admin assigns order 2 to busy A → 409 COURIER_BUSY', r.status === 409 && r.data.error === 'COURIER_BUSY', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${o2}/assign`, { courierId: courierIds.courierB });
  check('admin assigns order 2 to free B → 200', r.status === 200 && r.data.courier === 'Busy Livreur B', JSON.stringify(r.data));

  // ---- 3. admin assign auto-picker: skips busy A/B, picks free C ----
  const o3 = await newOrder('0661234703');
  r = await req('admin', 'POST', `/api/admin/orders/${o3}/assign`, {});
  check('auto-picker assigns order 3 to free C (skips busy A/B) → 200', r.status === 200 && r.data.courier === 'Busy Livreur C', JSON.stringify(r.data));
  const o4 = await newOrder('0661234704');
  r = await req('admin', 'POST', `/api/admin/orders/${o4}/assign`, {});
  check('auto-picker with all couriers busy → 404 NO_COURIER', r.status === 404 && r.data.error === 'NO_COURIER', JSON.stringify(r.data));

  // ---- 4. reassign: to busy A → 409, to free A after delivery → 200 ----
  r = await req('admin', 'POST', `/api/admin/orders/${o2}/reassign`, { courierId: courierIds.courierA });
  check('reassign order 2 to busy A → 409 COURIER_BUSY', r.status === 409 && r.data.error === 'COURIER_BUSY', JSON.stringify(r.data));
  // A delivers order 1 (arrived_shop → picked_up → arrived_customer → photo).
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/stage`, { stage: 'arrived_shop', lat: 35.6969, lng: -0.6331 });
  check('A stage arrived_shop → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/stage`, { stage: 'picked_up' });
  check('A stage picked_up → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/stage`, { stage: 'arrived_customer', lat: 35.6892, lng: -0.5843 });
  check('A stage arrived_customer → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o1}/deliver-photo`, { dataBase64: jpegB64 });
  check('A deliver-photo order 1 → 200 (A free again)', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${o2}/reassign`, { courierId: courierIds.courierA });
  check('reassign order 2 to now-free A → 200', r.status === 200 && r.data.courier === 'Busy Livreur A', JSON.stringify(r.data));

  // ---- 5. accept-for-courier: busy A → 409, free B → 200 ----
  r = await req('admin', 'POST', `/api/admin/orders/${o4}/accept-for-courier`, { courierId: courierIds.courierA });
  check('accept-for-courier order 4 to busy A → 409 COURIER_BUSY', r.status === 409 && r.data.error === 'COURIER_BUSY', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${o4}/accept-for-courier`, { courierId: courierIds.courierB });
  check('accept-for-courier order 4 to free B → 200', r.status === 200 && r.data.status === 'assigned', JSON.stringify(r.data));

  // ---- 6. manual picker list hides busy couriers (all three busy now) ----
  const o5 = await newOrder('0661234705');
  r = await req('admin', 'GET', '/api/admin/couriers/online');
  check('picker list with all couriers busy → empty', r.status === 200 && r.data.items.length === 0, JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/couriers/online?orderId=${o5}`);
  check('picker list for order 5 with all busy → empty', r.status === 200 && r.data.items.length === 0, JSON.stringify(r.data));

  // ---- 7. index backstop: direct DB UPDATE for a second active order fails ----
  const idx = dbRows(`SELECT name FROM sqlite_master WHERE type='index' AND name='idx_orders_one_active_per_courier'`);
  check('partial UNIQUE index exists', idx.length === 1, JSON.stringify(idx));
  {
    // NOTE: SQLite reports a unique-index violation by TABLE.COLUMN
    // ("UNIQUE constraint failed: orders.courier_id"), not by the
    // index name — the index is the only unique constraint on that
    // column, so this message identifies it exactly.
    let threwUnique = false, lastErr = '';
    for (let attempt = 0; attempt < 3 && !threwUnique; attempt++) {
      try {
        const db = new DatabaseSync(DB);
        db.prepare("UPDATE orders SET courier_id=?, status='assigned' WHERE id=?").run(courierIds.courierA, o5);
        db.close();
      } catch (e) {
        lastErr = String(e.message || e);
        if (/UNIQUE constraint failed: orders\.courier_id/.test(lastErr)) threwUnique = true;
        else if (lastErr.includes('SQLITE_BUSY')) await new Promise(rr2 => setTimeout(rr2, 100));
        else break;
      }
    }
    check('direct DB second active order for A → UNIQUE on the index', threwUnique, lastErr);
  }
  const o5row = dbRows(`SELECT status, courier_id FROM orders WHERE id=?`, o5);
  check('order 5 unchanged by the blocked UPDATE (still searching, unassigned)', o5row[0].status === 'searching' && o5row[0].courier_id === null, JSON.stringify(o5row));

  // ---- 8. busy clears on cancel — the courier can accept again ----
  r = await req('courierB', 'POST', `/api/courier/orders/${o4}/cancel`, {});
  check('B cancels order 4 → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/admin/couriers/online');
  check('picker list after B cancel → B only', r.status === 200 && r.data.items.length === 1 && r.data.items[0].id === courierIds.courierB, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o2}/cancel`, {});
  check('A cancels order 2 → 200 (A free again)', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', `/api/courier/orders/${o5}/accept`, {});
  check('A accepts order 5 after cancelling → 200', r.status === 200, JSON.stringify(r.data));

  // ---- test script wiring ----
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends stage1-courier-busy', pkg.scripts.test.includes('node test/stage1-courier-busy.mjs'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL STAGE1-COURIER-BUSY CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
