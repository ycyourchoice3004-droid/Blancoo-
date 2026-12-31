// Blancoo admin-port test — new admin endpoints + UI-backed behaviours.
// Run: node test/admin-port.mjs  (from a SCRATCH copy of the repo, never prod)
// Exits non-zero on the first failure; prints PASS lines otherwise.
// Covers: order detail, status filter + search + pagination, reject with
// reason, manual picker + reassign, admin cancel, documents, close ticket
// (admin + owner), rewards view, pricing (read-only), notifications nav
// (read-all), audit "why" (reason + who).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-admin-port-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3459;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-for-admin-port-only';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
let passed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, noCsrf = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET' && !noCsrf) headers['x-csrf-token'] = jar.csrf;
  const res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  const data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const c = await (await fetch(BASE + '/api/captcha')).json();
    // 21 Dec 2026 (note #3): the CAPTCHA is a 5-digit string — there is
    // no `question` text any more. Brute-force the answer from its salted
    // hash in the test DB (same helper as the other test files).
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, noCsrf });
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
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));

const orderBody = {
  customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
  customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
  customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1500,
  items: ['sandwich', 'pizza'], prep_minutes: 20,
};

await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // ---- setup: admin + 2FA ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');

  // ---- (j) pricing: read-only display, 55/km min 250 ----
  r = await req('admin', 'GET', '/api/admin/pricing');
  check('pricing shows 55/km min 250, not editable', r.status === 200 && r.data.per_km === 55 && r.data.min_delivery === 250 && r.data.editable === false, JSON.stringify(r.data));

  // ---- (i) rewards: empty before any referral ----
  r = await req('admin', 'GET', '/api/admin/rewards');
  check('rewards empty at start', r.status === 200 && r.data.total === 0 && r.data.grand_total === 0, JSON.stringify(r.data));

  // ---- register shop + 2 couriers (courier2 referred by courier1) ----
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Boutique Flow', email: 'flow-shop@blancoo.dz', phone: '0550111222', password: 'FlowShop@2026',
    trade_name: 'Boutique Flow', shop_name: 'Flow', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Courier One', email: 'c1@blancoo.dz', phone: '0550333555', password: 'CourOne@2026',
    vehicle: 'motorbike', documents: docs,
  }, { captcha: true });
  check('register courier1', r.status === 200, JSON.stringify(r.data));
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Courier Two', email: 'c2@blancoo.dz', phone: '0550444666', password: 'CourTwo@2026',
    vehicle: 'motorbike', documents: docs, referred_by: 'BLANCOO-3555',
  }, { captcha: true });
  check('register courier2 (referred by courier1)', r.status === 200, JSON.stringify(r.data));
  // (l) account decision with reason: register a third courier, reject with reason
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Courier Three', email: 'c3@blancoo.dz', phone: '0550555777', password: 'CourThree@2026',
    vehicle: 'car', documents: docs,
  }, { captcha: true });
  check('register courier3', r.status === 200, JSON.stringify(r.data));

  const shopAcc = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'flow-shop@blancoo.dz');
  const c1Acc = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'c1@blancoo.dz');
  const c2Acc = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'c2@blancoo.dz');
  const c3Acc = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'c3@blancoo.dz');
  r = await req('admin', 'POST', `/api/admin/accounts/${shopAcc.id}/decide`, { action: 'approve' });
  check('admin approves shop', r.status === 200 && r.data.status === 'active');
  r = await req('admin', 'POST', `/api/admin/accounts/${c1Acc.id}/decide`, { action: 'approve' });
  check('admin approves courier1', r.status === 200);
  r = await req('admin', 'POST', `/api/admin/accounts/${c2Acc.id}/decide`, { action: 'approve' });
  check('admin approves courier2', r.status === 200);
  r = await req('admin', 'POST', `/api/admin/accounts/${c3Acc.id}/decide`, { action: 'reject', reason: 'Docs unclear' });
  check('admin rejects courier3 with reason', r.status === 200 && r.data.status === 'rejected', JSON.stringify(r.data));
  const audit = await req('admin', 'GET', '/api/admin/audit-log');
  const decideEntry = audit.data.items.find(e => e.action === 'decide_account' && e.target === 'c3@blancoo.dz');
  check('audit log records the account-decision reason', !!decideEntry && decideEntry.details.includes('Docs unclear'), JSON.stringify(decideEntry));
  check('audit log resolves who (name/email)', !!decideEntry && !!decideEntry.user_name && decideEntry.user_email === 'admin@blancoo.dz', JSON.stringify(decideEntry));

  // (i) rewards: the referral row exists for courier1
  r = await req('admin', 'GET', '/api/admin/rewards');
  const refRow = r.data.items.find(x => x.kind === 'referral' && x.amount === 2000);
  check('rewards view lists the 2000 referral row', !!refRow, JSON.stringify(r.data.items));
  const c1Total = r.data.perCourier.find(x => x.courier_name === 'Courier One');
  check('rewards per-courier total 2000 for inviter', !!c1Total && c1Total.total_amount === 2000 && c1Total.referral_count === 1, JSON.stringify(c1Total));

  // (g) documents: courier1 has 9, merchant has none
  r = await req('admin', 'GET', `/api/admin/accounts/${c1Acc.id}/documents`);
  check('documents list has 9 courier docs', r.status === 200 && r.data.documents.length === 9, JSON.stringify(r.data).slice(0, 200));
  const docUrl = r.data.documents[0].url;
  check('document url is an /api/files/ link', typeof docUrl === 'string' && docUrl.startsWith('/api/files/'));
  const fileRes = await fetch(BASE + docUrl, { headers: { Cookie: jars.get('admin').cookie } });
  check('admin can fetch a document file', fileRes.status === 200, 'status ' + fileRes.status);
  r = await req('admin', 'GET', `/api/admin/accounts/${shopAcc.id}/documents`);
  check('merchant documents list is empty', r.status === 200 && r.data.documents.length === 0);

  // ---- logins for shop + couriers; couriers go online ----
  await loginAs('shop', 'flow-shop@blancoo.dz', 'FlowShop@2026');
  await authed('shop');
  await loginAs('courier1', 'c1@blancoo.dz', 'CourOne@2026');
  await authed('courier1');
  await loginAs('courier2', 'c2@blancoo.dz', 'CourTwo@2026');
  await authed('courier2');
  await req('courier1', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
  r = await req('courier1', 'POST', '/api/courier/online', { online: true });
  check('courier1 online', r.status === 200 && r.data.online === true);
  await req('courier2', 'POST', '/api/courier/gps', { lat: 35.70, lng: -0.60 });
  r = await req('courier2', 'POST', '/api/courier/online', { online: true });
  check('courier2 online', r.status === 200 && r.data.online === true);

  // (e) picker list: both online couriers, nearest first
  r = await req('admin', 'GET', '/api/admin/couriers/online');
  check('picker lists online couriers', r.status === 200 && r.data.items.length === 2, JSON.stringify(r.data));

  // ---- (c) pagination: create 21 orders, page 1 = 20, page 2 = 1 ----
  // PR #35 (26 Dec 2026): the no-key double-submit fallback replays an
  // order identical to one created within 60 s (same shop + phone +
  // food + total + items). These 21 orders are created in a tight loop,
  // so they MUST differ — food_amount varies per order — or orders 2-21
  // would replay as the first one and pagination would see total=1.
  // The phone stays '0661234567' for all of them: the search-by-phone
  // check below expects 20 matches and the order-detail check expects
  // that phone. The protection itself stays untouched.
  const orderIds = [];
  for (let i = 0; i < 21; i++) {
    const o = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234567', food_amount: 1500 + i });
    if (o.status !== 200) throw new Error('order create failed: ' + JSON.stringify(o.data));
    orderIds.push({ id: o.data.id, number: o.data.number, code: o.data.delivery_code });
  }
  check('21 orders created', orderIds.length === 21);
  r = await req('admin', 'GET', '/api/admin/orders?page=1');
  check('pagination page 1 has 20 items, total 21', r.data.items.length === 20 && r.data.total === 21, `items=${r.data.items.length} total=${r.data.total}`);
  r = await req('admin', 'GET', '/api/admin/orders?page=2');
  check('pagination page 2 has 1 item', r.data.items.length === 1, `items=${r.data.items.length}`);
  check('orderView carries shop GPS (patch-01 fields)', r.data.items[0].shop_lat != null && r.data.items[0].shop_lng != null, JSON.stringify(r.data.items[0]).slice(0, 200));

  // ---- (b) status filter + search ----
  // 25 Dec 2026 (auto-dispatch): new orders are born 'searching'.
  r = await req('admin', 'GET', '/api/admin/orders?status=searching');
  check('status filter returns only searching', r.data.total === 21 && r.data.items.length === 20 && r.data.items.every(o => o.status === 'searching'), `total=${r.data.total} n=${r.data.items.length}`);
  r = await req('admin', 'GET', '/api/admin/orders?search=1001');
  check('search finds order by number', r.data.items.length === 1 && r.data.items[0].number === '#1001', JSON.stringify(r.data.items.map(o => o.number)));
  r = await req('admin', 'GET', '/api/admin/orders?search=0661234567');
  check('search finds orders by customer phone', r.data.items.length === 20, `n=${r.data.items.length}`);
  r = await req('admin', 'GET', '/api/admin/orders?status=delivered');
  check('status filter delivered is empty', r.data.items.length === 0 && r.data.total === 0);

  // ---- (a) order detail ----
  const [o1, o2, o3, o4, o5, o6, o7] = orderIds;
  r = await req('admin', 'GET', `/api/admin/orders/${o1.id}`);
  check('order detail returns full order + timeline', r.status === 200 && r.data.order.id === o1.id && Array.isArray(r.data.order.events) && r.data.order.events.length >= 1, JSON.stringify(r.data).slice(0, 200));
  check('order detail shows customer + amounts', r.data.order.customer_phone === '0661234567' && r.data.order.total_amount > 0);
  // CLOSURE 1 — F7: the admin order detail does NOT re-display the code
  // (it comes only from the create response).
  check('order detail does NOT re-display the delivery code (F7)', !('delivery_code' in (r.data.order || {})));
  check('order detail reject_reason null before rejection', r.data.order.reject_reason === null);
  check('order detail delivered_at null before delivery', r.data.order.delivered_at === null);

  // ---- (d) reject WITH reason ----
  // 25 Dec 2026 (auto-dispatch): new orders are 'searching' at creation
  // and skip /decide — the reject path is exercised on a legacy
  // 'pending_admin' order inserted directly (pre-deploy shape).
  {
    const wdb = new DatabaseSync(DB);
    const shopRow = wdb.prepare('SELECT id FROM shops WHERE user_id=?').get(shopAcc.id);
    wdb.prepare(`INSERT INTO orders (id, number, shop_id, customer_name, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount, delivery_code_hash, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run('o_legacy_reject', 9001, shopRow.id, 'Amine', '0661234567', 'Rue 12, Bir El Djir', 'Bir El Djir', 35.6892, -0.5843, 5.0, 1500, 275, 1775, 'h', 'pending_admin', Date.now(), Date.now());
    wdb.close();
  }
  r = await req('admin', 'POST', '/api/admin/orders/o_legacy_reject/decide', { approve: false, reason: 'Too far' });
  check('admin rejects with reason', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/admin/orders/o_legacy_reject');
  check('reject reason stored and shown in detail', r.data.order.status === 'rejected' && r.data.order.reject_reason === 'Too far', JSON.stringify(r.data.order.reject_reason));
  const shopNotifs = await req('shop', 'GET', '/api/notifications');
  const rejNotif = shopNotifs.data.items.find(n => n.title === 'Order rejected');
  check('shop rejection notification carries the reason', !!rejNotif && rejNotif.body.includes('Too far'), JSON.stringify(rejNotif));

  // ---- (e) manual picker + assign validation ----
  // (auto-dispatch: order3 is already 'searching' — assign needs no approval)
  r = await req('admin', 'GET', `/api/admin/orders/${o3.id}`);
  check('order3 is searching (auto-dispatch)', r.status === 200 && r.data.order.status === 'searching');
  const c1Row = (await req('admin', 'GET', '/api/admin/map')).data.couriers.find(c => c.name === 'Courier One');
  const c2Row = (await req('admin', 'GET', '/api/admin/map')).data.couriers.find(c => c.name === 'Courier Two');
  r = await req('admin', 'POST', `/api/admin/orders/${o3.id}/assign`, { courierId: c1Row.id });
  check('manual assign picks the named courier', r.status === 200 && r.data.courier === 'Courier One', JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${o3.id}`);
  check('detail shows assigned courier name', r.data.order.courier_name === 'Courier One' && r.data.order.status === 'assigned');
  // validation: offline courier cannot be picked (courier3 is rejected/offline)
  // (auto-dispatch: order4 is already 'searching' — assign needs no approval)
  // courier3 is rejected, so the map (approved only) never lists them —
  // read their courier id from the scratch DB to test the guard directly.
  const scratchDb = new DatabaseSync(DB, { readOnly: true });
  const c3CourierId = scratchDb.prepare("SELECT id FROM couriers WHERE name='Courier Three'").get()?.id;
  scratchDb.close();
  r = await req('admin', 'POST', `/api/admin/orders/${o4.id}/assign`, { courierId: c3CourierId });
  check('assign rejects a non-approved courier', r.status === 400 && r.data.error === 'COURIER_NOT_APPROVED', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${o4.id}/assign`, { courierId: 'c_nope' });
  check('assign rejects an unknown courier', r.status === 404 && r.data.error === 'NOT_FOUND', JSON.stringify(r.data));
  // offline courier cannot be picked: take courier2 offline, then back on.
  await req('courier2', 'POST', '/api/courier/online', { online: false });
  r = await req('admin', 'POST', `/api/admin/orders/${o4.id}/assign`, { courierId: c2Row.id });
  check('assign rejects an offline courier', r.status === 400 && r.data.error === 'COURIER_OFFLINE', JSON.stringify(r.data));
  await req('courier2', 'POST', '/api/courier/online', { online: true });
  // auto-assign still works (nearest online courier wins — either one)
  r = await req('admin', 'POST', `/api/admin/orders/${o4.id}/assign`, {});
  check('auto-assign still works', r.status === 200 && !!r.data.courier, JSON.stringify(r.data));
  const o4CourierRole = r.data.courier === 'Courier One' ? 'courier1' : 'courier2';
  // shop is notified on assign (Phase 13 §1.4)
  const shopNotifs2 = await req('shop', 'GET', '/api/notifications');
  check('shop notified when admin assigns', shopNotifs2.data.items.some(n => n.title === 'Courier assigned'), JSON.stringify(shopNotifs2.data.items.map(n => n.title)));

  // ---- (e) reassign ----
  // Stage 1 (D-17, COURIER_BUSY): one active order per courier. The
  // auto-assign above gave order4 to courier2 (courier1 already holds
  // order3), so order3 cannot move to courier2 until order4 is done.
  // Stage order4 to picked_up first (reassign-after-pickup check),
  // deliver it, then the reassign of order3 can proceed.
  // reassign forbidden after pickup: stage order4 (auto-assigned) to picked_up
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — at the shop.
  await req(o4CourierRole, 'POST', `/api/courier/orders/${o4.id}/stage`, { stage: 'arrived_shop', lat: 35.6969, lng: -0.6331 });
  await req(o4CourierRole, 'POST', `/api/courier/orders/${o4.id}/stage`, { stage: 'picked_up' });
  r = await req('admin', 'POST', `/api/admin/orders/${o4.id}/reassign`, { courierId: c2Row.id });
  check('reassign after pickup rejected', r.status === 400 && r.data.error === 'WRONG_STATE', JSON.stringify(r.data));
  // finish order4 so courier2 is free for the reassign below
  r = await req(o4CourierRole, 'POST', `/api/courier/orders/${o4.id}/stage`, { stage: 'arrived_customer', lat: 35.6892, lng: -0.5843 });
  check('order4 arrived_customer', r.status === 200, JSON.stringify(r.data));
  r = await req(o4CourierRole, 'POST', `/api/courier/orders/${o4.id}/deliver`, { code: o4.code });
  check('order4 delivered (frees courier2)', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  r = await req('admin', 'POST', `/api/admin/orders/${o3.id}/reassign`, { courierId: c2Row.id });
  check('reassign moves order to courier2', r.status === 200 && r.data.courier === 'Courier Two', JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${o3.id}`);
  check('detail shows new courier after reassign', r.data.order.courier_name === 'Courier Two');
  r = await req('admin', 'POST', `/api/admin/orders/${o3.id}/reassign`, { courierId: c2Row.id });
  check('reassign to the same courier rejected', r.status === 400, JSON.stringify(r.data));
  // ---- (f) admin cancel ----
  // (auto-dispatch: order5 is already 'searching' — assign needs no approval)
  r = await req('admin', 'POST', `/api/admin/orders/${o5.id}/assign`, { courierId: c1Row.id });
  check('admin assigns order5 to courier1', r.status === 200);
  r = await req('admin', 'POST', `/api/admin/orders/${o5.id}/cancel`, { reason: 'Shop closed' });
  check('admin cancels an assigned order with reason', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${o5.id}`);
  check('cancelled order shows reason in timeline', r.data.order.status === 'cancelled' && r.data.order.events.some(e => e.note && e.note.includes('Shop closed')), JSON.stringify(r.data.order.events));
  const shopNotifs3 = await req('shop', 'GET', '/api/notifications');
  check('shop notified of admin cancel with reason', shopNotifs3.data.items.some(n => n.title === 'Order cancelled' && n.body.includes('Shop closed')));
  r = await req('admin', 'POST', `/api/admin/orders/${o5.id}/cancel`, { reason: 'again' });
  check('cancel of a cancelled order rejected', r.status === 400 && r.data.error === 'CANNOT_CANCEL', JSON.stringify(r.data));
  // deliver order3 fully, then admin cancel must fail
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — at the shop.
  await req('courier2', 'POST', `/api/courier/orders/${o3.id}/stage`, { stage: 'arrived_shop', lat: 35.6969, lng: -0.6331 });
  await req('courier2', 'POST', `/api/courier/orders/${o3.id}/stage`, { stage: 'picked_up' });
  // 21 Dec 2026 (note #16): arrived_customer is GPS-gated — courier2's
  // last shared GPS (35.70, -0.60) is ~1.9 km from this customer, so the
  // body position (at the customer) is sent with the stage call.
  r = await req('courier2', 'POST', `/api/courier/orders/${o3.id}/stage`, { stage: 'arrived_customer', lat: 35.6892, lng: -0.5843 });
  check('arrived_customer with body GPS at the customer', r.status === 200, JSON.stringify(r.data));
  r = await req('courier2', 'POST', `/api/courier/orders/${o3.id}/deliver`, { code: o3.code });
  check('courier2 delivers order3 (with the right code)', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${o3.id}`);
  check('delivered_at set after delivery', r.data.order.delivered_at != null && r.data.order.status === 'delivered');
  r = await req('admin', 'POST', `/api/admin/orders/${o3.id}/cancel`, { reason: 'too late' });
  check('admin cannot cancel a delivered order', r.status === 400 && r.data.error === 'CANNOT_CANCEL', JSON.stringify(r.data));
  // merchant cancel still works on a pending order (guarded rules kept)
  r = await req('shop', 'POST', `/api/orders/${o6.id}/cancel`, {});
  check('shop can still cancel its own searching order', r.status === 200, JSON.stringify(r.data));
  // role guard: shop cannot use the admin cancel endpoint
  r = await req('shop', 'POST', `/api/admin/orders/${o7.id}/cancel`, { reason: 'x' });
  check('shop blocked from admin cancel', r.status === 403, JSON.stringify(r.data));

  // ---- (h) close ticket: admin + owner ----
  r = await req('shop', 'POST', '/api/support/tickets', { subject: 'Late order', message: 'Where is my order?', kind: 'order', orderId: o1.id });
  check('shop opens a ticket', r.status === 200 && !!r.data.id, JSON.stringify(r.data));
  const tk1 = r.data.id;
  r = await req('admin', 'POST', `/api/support/tickets/${tk1}/close`, {});
  check('admin closes a ticket', r.status === 200, JSON.stringify(r.data));
  const tickets = await req('admin', 'GET', '/api/support/tickets');
  check('ticket shows closed', tickets.data.items.find(t => t.id === tk1)?.status === 'closed');
  r = await req('shop', 'POST', '/api/support/tickets', { subject: 'Second', message: 'Hello?', kind: 'other' });
  const tk2 = r.data.id;
  r = await req('shop', 'POST', `/api/support/tickets/${tk2}/close`, {});
  check('owner closes their own ticket', r.status === 200, JSON.stringify(r.data));
  r = await req('courier1', 'POST', `/api/support/tickets/${tk2}/close`, {});
  check('a stranger cannot close someone else’s ticket', r.status === 403 || r.status === 404, JSON.stringify(r.data));
  r = await req('admin', 'POST', '/api/support/tickets/tk_missing/close', {});
  check('closing a missing ticket is 404', r.status === 404, JSON.stringify(r.data));

  // ---- (k) notifications: read-all + role guards ----
  const before = await req('shop', 'GET', '/api/notifications');
  check('shop has unread notifications', before.data.unread > 0, `unread=${before.data.unread}`);
  r = await req('shop', 'POST', '/api/notifications/read-all', {});
  check('mark-all-read succeeds', r.status === 200, JSON.stringify(r.data));
  const after = await req('shop', 'GET', '/api/notifications');
  check('unread is 0 after read-all', after.data.unread === 0, `unread=${after.data.unread}`);

  // ---- guards: role + CSRF ----
  r = await req('shop', 'GET', '/api/admin/rewards');
  check('shop blocked from admin rewards', r.status === 403);
  r = await req('shop', 'GET', `/api/admin/orders/${o1.id}`);
  check('shop blocked from admin order detail', r.status === 403);
  r = await req('courier1', 'GET', '/api/admin/pricing');
  check('courier blocked from admin pricing', r.status === 403);
  r = await req('admin', 'POST', '/api/notifications/read-all', {}, { noCsrf: true });
  check('state-changing call without CSRF is rejected', r.status === 403 && r.data.error === 'BAD_CSRF', JSON.stringify(r.data));

  // ---- audit: new actions are logged ----
  const audit2 = await req('admin', 'GET', '/api/admin/audit-log');
  const acts = new Set(audit2.data.items.map(e => e.action));
  check('audit has reassign_order', acts.has('reassign_order'), [...acts].join(','));
  check('audit has admin_cancel_order', acts.has('admin_cancel_order'));
  check('audit has close_ticket', acts.has('close_ticket'));
  check('audit has decide_order with reject reason', audit2.data.items.some(e => e.action === 'decide_order' && e.details.includes('Too far')));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? `\nALL ADMIN-PORT TESTS PASSED (${passed})` : `\n${failures} FAILURE(S), ${passed} passed`);
process.exit(failures === 0 ? 0 : 1);
