// Blancoo #10 automatic profit — 21 Dec 2026. Full flow against a
// throwaway DB on a random port (same pattern as
// test/notes-21dec-admin-gaps.mjs). Run: npm test. Exits non-zero on the
// first failure.
//   RULE (decided by Mohamed 21 Dec 2026 ~22:33 CET): when an order is
//   delivered, the delivery fee is automatically Blancoo's kept profit
//   (kept_blancoo = the delivery fee) — no manual keep_fee booking in
//   Finance needed. The manual keep_fee op stays available but its OVERPAY
//   guard caps the total at the delivery fee, so automatic + manual can
//   never add up to twice the fee.
//   (1) a delivered order gets kept_blancoo = its delivery fee
//       automatically, via the photo-delivery flow (money card, settlement
//       row and ledger totals all agree; the ops log stays the manual
//       payments only — the automatic profit is stored, not an op);
//   (2) the money card returns the automatic profit for an order delivered
//       BEFORE this change — simulated by resetting the stored kept value
//       to 0 (exactly what the old code left): the money endpoint derives
//       the effective profit (delivery fee), and the boot backfill
//       (backfillSettlements) fills the stored row again, idempotently.
//       Shape mirrors live #1009: meal 1,200 DA, delivery 250 DA ->
//       profit 250 DA.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-auto-profit-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3473;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-auto-profit-secret-1234567890';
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

const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, forwardedFor = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  const res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  const data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const h2 = {};
    if (forwardedFor) h2['X-Forwarded-For'] = forwardedFor;
    const c = await (await fetch(BASE + '/api/captcha', { headers: h2 })).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, forwardedFor });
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
async function loginAs(role, email, password) {
  const r = await req(role, 'POST', '/api/login', { email, password }, { captcha: true });
  if (r.data.need2fa) {
    const files = fs.readdirSync('./data/outbox').sort();
    let code = null;
    for (let i = files.length - 1; i >= 0; i--) {
      const j = JSON.parse(fs.readFileSync(path.join('./data/outbox', files[i]), 'utf8'));
      if (j.to === email) { const m = j.text.match(/(\d{6})/); if (m) { code = m[1]; break; } }
    }
    if (!code) throw new Error('no 2FA code in outbox for ' + email);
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
const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const CUSTOMER = { lat: 35.6892, lng: -0.5843 };
const SHOP_GPS = { lat: 35.6969, lng: -0.6331 };

await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'profit-admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'ProfitAdmin1!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'profit-admin@blancoo.dz', 'ProfitAdmin1!');
  await authed('admin');

  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Profit Shop', email: 'profit-shop@blancoo.dz', phone: '0550111444', password: 'ProfitShop1@',
    trade_name: 'Profit SARL', shop_name: 'Profit', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-2233446', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'profit-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'profit-shop@blancoo.dz', 'ProfitShop1@');
  await authed('shop');
  const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
    .map(kind => ({ kind, data: jpegB64 }));
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Profit Livreur', email: 'profit-courier@blancoo.dz', phone: '0550333772', password: 'ProfitCour1@', vehicle: 'motorbike', documents: docs,
  }, { captcha: true });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'profit-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'profit-courier@blancoo.dz', 'ProfitCour1@');
  await authed('courier');

  // ---- (1) deliver via the photo flow; the fee is kept automatically ----
  // #1009 shape: meal 1,200 DA; shop->customer distance prices the
  // delivery at the 250 DA minimum (55 DZD/km).
  const orderBody = {
    customer_name: 'زبون الاختبار', customer_surname: '', customer_phone: '0661234701',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1200, prep_minutes: 20,
  };
  r = await req('shop', 'POST', '/api/orders', orderBody);
  check('create order (food 1200, delivery 250)', r.status === 200 && r.data.food_amount === 1200 && r.data.delivery_amount === 250 && r.data.total_amount === 1450, JSON.stringify(r.data));
  const orderId = r.data.id;
  const orderNum = r.data.number;
  // a pending order has no profit yet — the fee is kept at delivery only
  r = await req('admin', 'GET', `/api/admin/orders/${orderId}/money`);
  check('money on a pending order: profit 0, no settlement yet', r.status === 200 && r.data.kept_blancoo === 0 && r.data.settlement_status === null, JSON.stringify(r.data));
  // (auto-dispatch: the order is searching at creation — no admin approval)
  await req('courier', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  await req('courier', 'POST', '/api/courier/online', { online: true });
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/accept`);
  check('courier accepts', r.status === 200, JSON.stringify(r.data));
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — at the shop.
  for (const stage of ['arrived_shop', 'picked_up']) {
    await req('courier', 'POST', `/api/courier/orders/${orderId}/stage`, { stage, lat: SHOP_GPS.lat, lng: SHOP_GPS.lng });
  }
  await req('courier', 'POST', `/api/courier/orders/${orderId}/stage`, { stage: 'arrived_customer', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/deliver-photo`, { dataBase64: pngB64 });
  check('order delivered with photo', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));

  r = await req('admin', 'GET', `/api/admin/orders/${orderId}/money`);
  check('#10 money: delivered order shows automatic profit 250 (food 1200 / delivery 250 / total 1450)',
    r.status === 200 && r.data.food_amount === 1200 && r.data.delivery_amount === 250 && r.data.total_amount === 1450
    && r.data.kept_blancoo === 250 && r.data.settlement_status === 'unpaid', JSON.stringify(r.data));
  const st = await req('admin', 'GET', '/api/admin/settlements');
  const entry = (st.data.items || []).find(s => s.order_number === orderNum);
  check('settlement row stores the automatic profit', !!entry && entry.kept_blancoo === 250, JSON.stringify(entry));
  check('ledger totals: fees_kept 250 / fees_total 250', st.data.totals.fees_kept === 250 && st.data.totals.fees_total === 250, JSON.stringify(st.data.totals));
  check('no discrepancies after automatic profit', st.data.discrepancies.missing_settlements.length === 0 && st.data.discrepancies.mismatched.length === 0, JSON.stringify(st.data.discrepancies));
  const det = await req('admin', 'GET', `/api/admin/settlements/${entry.id}`);
  check('ops log has no automatic row (auto profit is stored, not an op)', (det.data.ops || []).length === 0, JSON.stringify(det.data.ops));

  // ---- (2) an order delivered BEFORE this change: stored kept = 0 ----
  // Simulate exactly what the old code left: a delivered order whose
  // settlement row still says kept_blancoo = 0. Direct DB write, as the
  // old code would have produced it; no order data is touched.
  {
    const db = new DatabaseSync(DB);
    db.prepare('UPDATE settlements SET kept_blancoo = 0 WHERE id = ?').run(entry.id);
    db.close();
  }
  r = await req('admin', 'GET', `/api/admin/orders/${orderId}/money`);
  check('#10 money (pre-change order): profit still 250 from the endpoint rule, stored 0',
    r.status === 200 && r.data.kept_blancoo === 250, JSON.stringify(r.data));
  // The boot backfill fills the stored row again — run it twice: the
  // second run must change nothing (idempotent, no double-count).
  const { backfillSettlements } = await import('../src/db.js');
  const runBackfill = () => {
    const db = new DatabaseSync(DB);
    try { backfillSettlements(db); } finally { db.close(); }
  };
  runBackfill();
  let stored = new DatabaseSync(DB, { readOnly: true }).prepare('SELECT kept_blancoo FROM settlements WHERE id = ?').get(entry.id);
  check('backfill fills the stored profit to 250', stored.kept_blancoo === 250, JSON.stringify(stored));
  runBackfill();
  stored = new DatabaseSync(DB, { readOnly: true }).prepare('SELECT kept_blancoo FROM settlements WHERE id = ?').get(entry.id);
  check('backfill is idempotent (second run: still 250, no double-count)', stored.kept_blancoo === 250, JSON.stringify(stored));
  // Manual keep_fee on top of the automatic profit is rejected.
  r = await req('admin', 'POST', `/api/admin/settlements/${entry.id}/record`, { idempotency_key: 'profit-key-001', kind: 'keep_fee', amount: 1, note: 'manual on top' });
  check('manual keep_fee on top of automatic profit rejected (OVERPAY)', r.status === 400 && r.data.error === 'OVERPAY', JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${orderId}/money`);
  check('profit still exactly 250 after the rejected manual booking', r.status === 200 && r.data.kept_blancoo === 250, JSON.stringify(r.data));
  // pay_shop still works normally (the automatic profit does not block it).
  r = await req('admin', 'POST', `/api/admin/settlements/${entry.id}/record`, { idempotency_key: 'profit-key-002', kind: 'pay_shop', amount: 1200, note: 'food to shop' });
  check('pay_shop still works after automatic profit', r.status === 200 && r.data.settlement.paid_to_shop === 1200 && r.data.settlement.kept_blancoo === 250, JSON.stringify(r.data));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL AUTO-PROFIT CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
