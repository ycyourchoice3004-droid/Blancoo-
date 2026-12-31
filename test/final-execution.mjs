// Blancoo FINAL EXECUTION tests (20 Dec 2026) — runs against a throwaway
// DB on a random port. Covers: (1) courier registration with the 9 exact
// document kinds, (2) the settlement ledger (backfill, record, partial/full,
// idempotent replay, overpay guard, discrepancy detection), (3) order
// idempotency (double-submit = 1 order), (4) courier order-flow render in
// a VM with a DOM stub (Accept + stage + deliver buttons, data-action
// dispatcher routing), (5) static checks: 0 onclick in served app.js, every
// data-action resolves, 9 doc inputs, NO polling timer anywhere (the
// "4-second polling" does not exist in this codebase — verified absent).
// Run: npm test   (from the repo root)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-final-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3459;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET='test-secret-for-final-exec';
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
// minimal JPEG bytes (magic bytes only — the server checks bytes, not pixels)
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const DOC9 = ['id', 'vehicle_photo', 'bag_photo', 'licence', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));
const DOC8_BICYCLE = DOC9.filter(d => d.kind !== 'licence');

await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // ---- 0. setup ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');

  // ---- 1. COURIER REGISTRATION: exact 9 kinds ----
  // 8 of 9 (face_up missing) -> 400 MISSING_DOCUMENT naming the kind.
  const docsMissingFaceUp = DOC9.filter(d => d.kind !== 'face_up');
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Short Docs', email: 'short@blancoo.dz', phone: '0550000001', password: 'ShortDocs1!',
    vehicle: 'motorbike', documents: docsMissingFaceUp,
  }, { captcha: true });
  check('register with 8/9 docs rejected', r.status === 400 && r.data.error === 'MISSING_DOCUMENT' && /face_up/.test(r.data.message || ''), JSON.stringify(r.data));
  // All 9 -> 200, and the admin documents endpoint shows all 9 kinds.
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Full Docs', email: 'full@blancoo.dz', phone: '0550000002', password: 'FullDocs12!',
    vehicle: 'motorbike', documents: DOC9,
  }, { captcha: true });
  check('register courier with 9 docs', r.status === 200, JSON.stringify(r.data));
  const cList = await req('admin', 'GET', '/api/admin/accounts?role=courier');
  const courierUser = cList.data.items.find(u => u.email === 'full@blancoo.dz');
  check('courier pending in admin list', !!courierUser && courierUser.status === 'pending');
  const docs = await req('admin', 'GET', `/api/admin/accounts/${courierUser.id}/documents`);
  const kinds = (docs.data.documents || []).map(d => d.kind).sort();
  check('admin sees all 9 document kinds', kinds.length === 9 && kinds.join(',') === [...DOC9.map(d => d.kind)].sort().join(','), JSON.stringify(kinds));
  r = await req('admin', 'POST', `/api/admin/accounts/${courierUser.id}/decide`, { action: 'approve' });
  check('admin approves courier', r.status === 200 && r.data.status === 'active');
  await loginAs('courier', 'full@blancoo.dz', 'FullDocs12!');
  await authed('courier');
  // Bicycle needs only 8 (no licence) -> 200; then admin rejects -> login fails.
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Bike Rider', email: 'bike@blancoo.dz', phone: '0550000003', password: 'BikeRide12!',
    vehicle: 'bicycle', documents: DOC8_BICYCLE,
  }, { captcha: true });
  check('register bicycle courier with 8 docs (no licence)', r.status === 200, JSON.stringify(r.data));
  const cList2 = await req('admin', 'GET', '/api/admin/accounts?role=courier');
  const bikeUser = cList2.data.items.find(u => u.email === 'bike@blancoo.dz');
  r = await req('admin', 'POST', `/api/admin/accounts/${bikeUser.id}/decide`, { action: 'reject', reason: 'test rejection' });
  check('admin rejects second courier', r.status === 200 && r.data.status === 'rejected');
  const badLogin = await req('bike', 'POST', '/api/login', { email: 'bike@blancoo.dz', password: 'BikeRide12!' }, { captcha: true });
  check('rejected courier cannot log in', badLogin.status !== 200, JSON.stringify(badLogin.data));

  // ---- 2. SHOP + ORDER IDEMPOTENCY ----
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Ledger Shop', email: 'ledger-shop@blancoo.dz', phone: '0550111222', password: 'LedgerSh0p!',
    trade_name: 'Ledger Shop', shop_name: 'Ledger', street: 'Rue Test, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-9999999', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const sList = await req('admin', 'GET', '/api/admin/accounts?role=merchant');
  const shopUser = sList.data.items.find(u => u.email === 'ledger-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'ledger-shop@blancoo.dz', 'LedgerSh0p!');
  await authed('shop');
  const orderBody = {
    customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1200,
    items: ['pizza'], prep_minutes: 20, idempotency_key: 'final-test-key-001',
  };
  r = await req('shop', 'POST', '/api/orders', orderBody);
  check('create order with idempotency key', r.status === 200, JSON.stringify(r.data));
  const orderId = r.data.id, orderNum = r.data.number;
  // 31 Dec 2026 (Stage 5 — code, not photo): the create response
  // carries the real 4-digit delivery code (once).
  const orderCode = r.data.delivery_code;
  check('create order returns a 4-digit delivery code', typeof orderCode === 'string' && /^\d{4}$/.test(orderCode), JSON.stringify(r.data.delivery_code));
  check('order priced server-side (1200 food + delivery)', r.data.food_amount === 1200 && r.data.total_amount === 1200 + r.data.delivery_amount, JSON.stringify(r.data));
  const r2 = await req('shop', 'POST', '/api/orders', orderBody);
  check('double-submit with same key replays original order', r2.status === 200 && r2.data.id === orderId && r2.data.replayed === true && r2.data.delivery_code === null, JSON.stringify(r2.data));
  const shopOrders = await req('shop', 'GET', '/api/orders?page=1');
  check('double-submit created exactly 1 order', (shopOrders.data.items || []).filter(o => o.id === orderId).length === 1 && (shopOrders.data.items || []).length === 1, JSON.stringify(shopOrders.data.items?.map(o => o.id)));

  // ---- 3. FULL CYCLE -> DELIVERED -> SETTLEMENT LEDGER ----
  // (auto-dispatch: the order is searching at creation — no admin approval)
  await req('courier', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
  await req('courier', 'POST', '/api/courier/online', { online: true });
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/accept`);
  check('courier accepts', r.status === 200, JSON.stringify(r.data));
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — the stage calls
  // carry the position: at the shop for arrived_shop, at the customer
  // for arrived_customer.
  for (const [stage, gps] of [['arrived_shop', { lat: 35.6969, lng: -0.6331 }], ['picked_up', { lat: 35.6969, lng: -0.6331 }], ['arrived_customer', { lat: 35.6892, lng: -0.5843 }]]) {
    r = await req('courier', 'POST', `/api/courier/orders/${orderId}/stage`, { stage, lat: gps.lat, lng: gps.lng });
    check(`stage ${stage}`, r.status === 200, JSON.stringify(r.data));
  }
  r = await req('courier', 'POST', `/api/courier/orders/${orderId}/deliver`, { code: orderCode });
  check('delivered with the right code', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  const food = 1200, delivery = r.data.delivery_amount ?? null;
  const st = await req('admin', 'GET', '/api/admin/settlements');
  const entry = (st.data.items || []).find(s => s.order_number === orderNum);
  check('settlement row auto-created on delivery', !!entry && entry.food_amount === food && entry.total_amount === food + entry.delivery_amount, JSON.stringify(entry));
  check('settlement totals match the order', st.data.totals.food_owed === food && st.data.totals.fees_total === entry.delivery_amount, JSON.stringify(st.data.totals));
  check('delivery fee already kept automatically at delivery', entry.kept_blancoo === entry.delivery_amount, JSON.stringify(entry));
  check('no discrepancies after delivery', st.data.discrepancies.missing_settlements.length === 0 && st.data.discrepancies.mismatched.length === 0, JSON.stringify(st.data.discrepancies));
  const stId = entry.id;
  // Partial payment to the shop, then the same key again -> replay, no duplicate op.
  r = await req('admin', 'POST', `/api/admin/settlements/${stId}/record`, { idempotency_key: 'settle-key-001', kind: 'pay_shop', amount: 500, note: 'partial cash' });
  check('record partial payment to shop', r.status === 200 && r.data.settlement.status === 'partial' && r.data.settlement.paid_to_shop === 500, JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/settlements/${stId}/record`, { idempotency_key: 'settle-key-001', kind: 'pay_shop', amount: 500, note: 'partial cash' });
  check('same settlement key replays (no double pay)', r.status === 200 && r.data.replayed === true, JSON.stringify(r.data));
  let det = await req('admin', 'GET', `/api/admin/settlements/${stId}`);
  check('ops log has exactly 1 row after replay', (det.data.ops || []).length === 1, JSON.stringify(det.data.ops));
  // Overpay guard, then pay the rest -> paid.
  r = await req('admin', 'POST', `/api/admin/settlements/${stId}/record`, { idempotency_key: 'settle-key-002', kind: 'pay_shop', amount: 99999, note: 'too much' });
  check('overpay to shop rejected', r.status === 400 && r.data.error === 'OVERPAY', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/settlements/${stId}/record`, { idempotency_key: 'settle-key-003', kind: 'pay_shop', amount: 700, note: 'rest of food price' });
  check('pay remainder -> status paid', r.status === 200 && r.data.settlement.status === 'paid' && r.data.settlement.paid_to_shop === 1200, JSON.stringify(r.data));
  // 21 Dec 2026 (#10 profit is AUTOMATIC): the fee is already kept at
  // delivery, so a manual keep_fee for the same fee must NOT double-count
  // — the OVERPAY guard rejects it. The ops log keeps only the payments
  // the admin recorded by hand (2 pay_shop rows here).
  r = await req('admin', 'POST', `/api/admin/settlements/${stId}/record`, { idempotency_key: 'settle-key-004', kind: 'keep_fee', amount: entry.delivery_amount, note: 'Blancoo keeps delivery fee' });
  check('manual keep_fee on top of the automatic profit is rejected (no double-count)', r.status === 400 && r.data.error === 'OVERPAY', JSON.stringify(r.data));
  det = await req('admin', 'GET', `/api/admin/settlements/${stId}`);
  check('ops log has 2 rows with dates (pay_shop only — auto profit is stored, not an op)', (det.data.ops || []).length === 2 && det.data.ops.every(o => o.at && o.kind && o.amount), JSON.stringify(det.data.ops));
  const st2 = await req('admin', 'GET', '/api/admin/settlements');
  check('ledger totals: shop fully paid, fee kept', st2.data.totals.paid_to_shops === 1200 && st2.data.totals.remaining_to_shops === 0 && st2.data.totals.fees_kept === entry.delivery_amount, JSON.stringify(st2.data.totals));

  // ---- 3b. ONE-CALL BOARDS (polling reduction) ----
  // Second order is searching at creation (auto-dispatch), so the courier board has an offer.
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234568', idempotency_key: 'final-test-key-002' });
  check('second order created', r.status === 200, JSON.stringify(r.data));
  const order2Id = r.data.id;
  const cBoard = await req('courier', 'GET', '/api/courier/board');
  check('courier board: one call returns offers + own + online + cancels + notifications',
    cBoard.status === 200 && (cBoard.data.offers || []).length === 1 && (cBoard.data.own || []).some(o => o.id === orderId)
    && cBoard.data.online === true && typeof cBoard.data.cancels_this_week === 'number'
    && Array.isArray(cBoard.data.notifications), JSON.stringify({ status: cBoard.status, offers: cBoard.data.offers?.length, own: cBoard.data.own?.length, online: cBoard.data.online, unread: cBoard.data.unread }));
  const sBoard = await req('shop', 'GET', '/api/shop/board');
  check('merchant board: one call returns orders + notifications',
    sBoard.status === 200 && (sBoard.data.orders || []).length === 2 && sBoard.data.hasMore === false
    && Array.isArray(sBoard.data.notifications), JSON.stringify({ status: sBoard.status, orders: sBoard.data.orders?.length, unread: sBoard.data.unread }));
  const wrongRole1 = await req('shop', 'GET', '/api/courier/board');
  check('courier board rejects merchant role', wrongRole1.status !== 200, `status ${wrongRole1.status}`);
  const wrongRole2 = await req('courier', 'GET', '/api/shop/board');
  check('merchant board rejects courier role', wrongRole2.status !== 200, `status ${wrongRole2.status}`);

  // ---- 4. BACKUP still works with the new tables (snapshot + restore) ----
  r = await req('admin', 'POST', '/api/admin/backups', {});
  check('manual backup with ledger tables', r.status === 200, JSON.stringify(r.data));
  // An OLD snapshot (no settlements/settlement_ops keys — like the
  // pre-migration production backup) must still restore under the new
  // code, and the restore must backfill the ledger for delivered orders.
  {
    const { openDb } = await import('../src/db.js');
    const { createSnapshot, restoreSnapshot } = await import('../src/backup.js');
    const srcDb = openDb(DB);
    const snap = createSnapshot(srcDb);
    srcDb.close();
    delete snap.tables.settlements;
    delete snap.tables.settlement_ops;
    const db2 = openDb(path.join(TMP, 'restore-old.db'));
    const res = restoreSnapshot(db2, snap);
    check('old-format snapshot restores under new code', res.restored.orders === 2, JSON.stringify(res.restored));
    const stRows = db2.prepare('SELECT COUNT(*) AS c FROM settlements').get().c;
    check('restore backfills settlement for delivered order', stRows === 1, `settlements=${stRows}`);
    const stRow = db2.prepare('SELECT * FROM settlements').get();
    check('backfilled settlement matches the order amounts', stRow.food_amount === 1200 && stRow.total_amount === 1200 + stRow.delivery_amount, JSON.stringify(stRow));
    db2.close();
  }

  // ---- 5. STATIC CHECKS on served app.js ----
  const appJs = await (await fetch(BASE + '/app.js')).text();
  // Inline onclick="..." attributes are what CSP blocks; `.onclick =`
  // property assignments in JS are fine and are used for static buttons.
  check('served app.js has 0 inline onclick=" attributes', !/onclick="/.test(appJs));
  const actionNames = [...new Set([...appJs.matchAll(/data-action="([^"]+)"/g)].map(m => m[1]))].filter(a => /^\w+$/.test(a));
  const actionsBlock = appJs.match(/const ACTIONS = \{([\s\S]*?)\};/);
  const defined = actionsBlock ? actionsBlock[1].split(',').map(s => s.trim()).filter(Boolean) : [];
  const unresolved = actionNames.filter(a => !defined.includes(a));
  check('every data-action resolves in ACTIONS', unresolved.length === 0, `unresolved: ${unresolved.join(',')}`);
  const docKindsDecl = appJs.match(/const DOC_KINDS = \[([\s\S]*?)\];/);
  const docKinds = docKindsDecl ? (docKindsDecl[1].match(/\['[a-z_]+'/g) || []).length : 0;
  check('registration form has 9 labelled doc kinds (DOC_KINDS)', docKinds === 9 && appJs.includes('data-doc="${k}"'), `found ${docKinds}`);
  check('order submit sends idempotency_key', /idempotency_key/.test(appJs));
  check('no polling timer in app.js (no setInterval, no 4000)', !/setInterval/.test(appJs) && !/4000/.test(appJs));

  // ---- 6. VM RENDER TEST: courier order flow (no GPS, no browser) ----
  await vmRenderTest(check);

  console.log(failures === 0 ? 'ALL FINAL-EXECUTION CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
} catch (e) {
  console.error('TEST CRASH', e);
  process.exit(1);
}

// ---- VM render test: run the real public/app.js in node:vm with a minimal
// DOM stub, as a courier, and prove the order views render Accept + stage +
// deliver buttons with data-action, and that the delegated dispatcher routes
// a click to the right endpoint. No GPS is faked anywhere.
async function vmRenderTest(check) {
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const calls = [];
  class El {
    constructor() { this.style = {}; this._html = ''; this.dataset = {}; this.value = ''; this.files = []; this.children = []; this.textContent = ''; }
    set innerHTML(v) { this._html = String(v); }
    get innerHTML() { return this._html; }
    setAttribute() {} getAttribute() { return null; }
    addEventListener() {} removeEventListener() {}
    appendChild(c) { this.children.push(c); return c; }
    querySelector() { return new El(); }
    querySelectorAll() { return []; }
    closest() { return null; }
    focus() {}
    get classList() { return { add() {}, remove() {}, toggle() {}, contains() { return false; } }; }
  }
  const appEl = new El();
  let clickHandler = null;
  const docStub = {
    querySelector: (s) => (s === '#app' ? appEl : new El()),
    querySelectorAll: () => [],
    getElementById: (id) => (id === 'app' ? appEl : new El()),
    addEventListener: (ev, fn) => { if (ev === 'click') clickHandler = fn; },
    createElement: () => new El(),
    documentElement: { lang: '', dir: '' },
    body: new El(),
  };
  const assignedOrder = { id: 'o_vm1', number: '#2001', status: 'assigned', total_amount: 1585, shop_name: 'Test Shop', customer_name: 'Amine', customer_commune: 'Bir El Djir', customer_address: 'Rue 1', customer_phone: '0660000000' };
  const arrivedOrder = { ...assignedOrder, id: 'o_vm2', number: '#2002', status: 'arrived_customer' };
  const fetchStub = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body });
    const u = String(url);
    let data = { ok: true };
    if (u === '/api/me') data = { ok: true, user: { role: 'courier', name: 'VM Courier', csrf: 'vm-csrf' }, courier: { name: 'VM Courier' } };
    else if (u === '/api/courier/stats') data = { ok: true, courier: { name: 'VM Courier', vehicle: 'motorbike', status: 'approved', online: false }, acceptance_rate: 100, delivered: 0, earnings: 0, firstWeekOrders: 0, firstWeekReward: 0, referralCode: 'BLANCOO-0000', referralCredits: 0 };
    else if (u === '/api/courier/available-orders') data = { ok: true, items: [{ ...assignedOrder, status: 'searching' }] };
    else if (u === '/api/courier/orders') data = { ok: true, items: [assignedOrder, arrivedOrder] };
    else if (u.includes('/stage') || u.includes('/accept') || u.includes('/deliver')) data = { ok: true, status: 'arrived_shop' };
    return { ok: true, status: 200, json: async () => data };
  };
  const sandbox = {
    console, setTimeout, clearTimeout,
    document: docStub,
    addEventListener() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: 'vm-test' },
    fetch: fetchStub,
    alert: () => {},
    crypto: globalThis.crypto,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(appJs, sandbox, { filename: 'app.js' });
  const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));
  await tick(200);
  check('VM: courier home renders (courier name shown)', appEl.innerHTML.includes('VM Courier'), appEl.innerHTML.slice(0, 120));
  sandbox.window.go('available');
  await tick(150);
  check('VM: available orders render Accept button (data-action)', appEl.innerHTML.includes('data-action="courierAccept"'), appEl.innerHTML.slice(0, 200));
  sandbox.window.go('myorders');
  await tick(150);
  const html = appEl.innerHTML;
  check('VM: my orders render stage button (data-action courierStage)', html.includes('data-action="courierStage"') && html.includes('arrived_shop'), html.slice(0, 300));
  check('VM: my orders render deliver button + code input', html.includes('data-action="courierDeliver"') && html.includes('code-o_vm2'), html.slice(0, 300));
  check('VM: no inline onclick in rendered HTML', !/onclick\s*=/.test(html));
  // Dispatcher: fake a click on the stage button and prove it hits the
  // right endpoint with the right stage.
  check('VM: click dispatcher registered', typeof clickHandler === 'function');
  if (typeof clickHandler === 'function') {
    calls.length = 0;
    clickHandler({ target: { closest: () => ({ dataset: { action: 'courierStage', args: JSON.stringify(['o_vm1', 'arrived_shop']) } }) }, preventDefault() {} });
    await tick(150);
    const stageCall = calls.find(c => c.url.includes('/api/courier/orders/o_vm1/stage'));
    check('VM: dispatcher routes stage click to /stage endpoint', !!stageCall && JSON.parse(stageCall.body || '{}').stage === 'arrived_shop', JSON.stringify(calls.map(c => c.url)));
  }
}
