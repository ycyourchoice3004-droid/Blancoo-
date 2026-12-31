// Blancoo "complete all phases" tests — runs against a throwaway DB.
// Covers: Phase-3 e2e flow (20 checks), Phase-7 security patches (p67),
// D5 backup pruning, D6 backup download, D9 restore 2FA step-up,
// migration 002 (delivered_at) UP/DOWN, CARTO tile config, and the
// Phase-11 "delivered today" wrong-day fix. Run: npm test.
// Exits non-zero on the first failure; prints PASS lines otherwise.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-complete-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3458;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.BACKUP_DIR = path.join(TMP, 'backups');
process.env.UPLOAD_DIR = path.join(TMP, 'uploads');
process.env.SESSION_SECRET = 'test-secret-complete-all-only';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
// NOTE: TRUST_PROXY is deliberately NOT set here (default off), so the
// trust-proxy check below can prove X-Forwarded-For is ignored.
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
let checks = 0;
function check(name, cond, extra = '') {
  checks++;
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

const jars = new Map();
async function req(role, method, p, body = null, { forwardedFor = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  const res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
async function authed(role) {
  const me = await req(role, 'GET', '/api/me');
  if (me.data?.user?.csrf) jars.set(role, { ...jars.get(role), csrf: me.data.user.csrf });
  return me;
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
// The CAPTCHA answer is a small integer (-7..18); brute-force it against
// the salted hash stored in the test DB (the SVG carries no text).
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
  const r = await req(role, 'POST', '/api/login', { email, password });
  if (r.data.need2fa) {
    const code = readCodeFromOutbox(email);
    const r2 = await req(role, 'POST', '/api/login/2fa', { twofaId: r.data.twofaId, code });
    check(`login ${role} (2FA)`, r2.status === 200, JSON.stringify(r2.data));
    await authed(role);
    return r2;
  }
  check(`login ${role}`, r.status === 200, JSON.stringify(r.data));
  await authed(role);
  return r;
}
function openTestDb(readOnly = false) {
  return new DatabaseSync(DB, readOnly ? { readOnly: true } : {});
}
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // ============ 1. Phase-3 end-to-end flow (20 checks) ============
  let r = await req('anon', 'GET', '/api/health');
  check('P3-01 health 200', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('P3-02 setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  // merchant registers WITHOUT GPS (patch 02)
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Shop No GPS', email: 'shop-nogps@blancoo.dz', phone: '0550111222', password: 'ShopPass123!',
    trade_name: 'No GPS Shop', shop_name: 'NoGPS', street: 'Rue 1', commune: 'Oran',
  });
  check('P3-03 merchant register without GPS accepted', r.status === 200, JSON.stringify(r.data));
  const accounts = await req('admin', 'GET', '/api/admin/accounts?role=merchant');
  const shopUser = accounts.data.items.find(u => u.email === 'shop-nogps@blancoo.dz');
  r = await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  check('P3-04 admin approves merchant', r.status === 200 && r.data.status === 'active');
  await loginAs('shop', 'shop-nogps@blancoo.dz', 'ShopPass123!');
  let me = await req('shop', 'GET', '/api/me');
  check('P3-05 me.shop.lat is null before location set', me.data.shop && me.data.shop.lat === null, JSON.stringify(me.data.shop));
  // order without shop GPS must fail (patch 02)
  r = await req('shop', 'POST', '/api/orders', {
    customer_name: 'X', customer_phone: '0661234567', customer_address: 'Rue 2', customer_commune: 'Oran',
    customer_lat: 35.7, customer_lng: -0.64, food_amount: 1000,
  });
  check('P3-06 order without shop GPS -> SHOP_GPS_REQUIRED', r.status === 400 && r.data.error === 'SHOP_GPS_REQUIRED', JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/shop/location', { lat: 35.6969, lng: -0.6331 });
  check('P3-07 POST /api/shop/location 200', r.status === 200, JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/shop/details', { isOpen: false, openingHours: '08:00-22:00', commercialRegister: '16/00-999' });
  check('P3-08 POST /api/shop/details 200', r.status === 200, JSON.stringify(r.data));
  me = await req('shop', 'GET', '/api/me');
  check('P3-09 me reflects location + details', me.data.shop.lat === 35.6969 && me.data.shop.lng === -0.6331 && me.data.shop.is_open === 0 && me.data.shop.register_number === '16/00-999', JSON.stringify(me.data.shop));
  r = await req('shop', 'POST', '/api/shop/photo', { dataBase64: jpegB64 });
  check('P3-10 POST /api/shop/photo 200', r.status === 200 && r.data.url, JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/documents', { dataBase64: jpegB64 });
  check('P3-11 POST /api/documents 200', r.status === 200, JSON.stringify(r.data));
  const orderBody = {
    customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1500, items: ['sandwich'], prep_minutes: 20,
  };
  r = await req('shop', 'POST', '/api/orders', orderBody);
  check('P3-12 order created', r.status === 200 && r.data.number, JSON.stringify(r.data));
  const orderId = r.data.id;
  const orderNum = r.data.number;
  r = await req('shop', 'GET', `/api/orders/${orderId}`);
  check('P3-13 orderView carries shop lat/lng/phone/commune', r.data.order.shop_lat === 35.6969 && r.data.order.shop_lng === -0.6331 && r.data.order.shop_phone === '0550111222' && r.data.order.shop_commune === 'Oran', JSON.stringify(r.data.order));
  check('P3-14 orderView delivered_at null, reject_reason null', r.data.order.delivered_at === null && r.data.order.reject_reason === null, JSON.stringify(r.data.order));
  // notification kind (patch 03): admin got an order_new notification with the order code
  const notifs = await req('admin', 'GET', '/api/notifications');
  const nn = notifs.data.items.find(n => n.order_id === orderId);
  check('P3-15 notification kind=order_new + order_code', !!nn && nn.kind === 'order_new' && nn.order_code === orderNum, JSON.stringify(nn));
  r = await req('admin', 'POST', '/api/notifications/read-all', {});
  check('P3-16 POST /api/notifications/read-all 200', r.status === 200, JSON.stringify(r.data));
  // 25 Dec 2026 (auto-dispatch): new orders are 'searching' at creation
  // and skip /decide — the reject-with-reason path is exercised on a
  // legacy 'pending_admin' order inserted directly (pre-deploy shape).
  {
    const db = openTestDb();
    const shopRow = db.prepare('SELECT id FROM shops WHERE user_id=?').get(shopUser.id);
    db.prepare(`INSERT INTO orders (id, number, shop_id, customer_name, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount, delivery_code_hash, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run('o_legacy_reject', 9001, shopRow.id, 'Amine', '0661234567', 'Rue 12, Bir El Djir', 'Bir El Djir', 35.6892, -0.5843, 5.0, 1500, 275, 1775, 'h', 'pending_admin', Date.now(), Date.now());
    db.close();
  }
  r = await req('admin', 'POST', '/api/admin/orders/o_legacy_reject/decide', { approve: false, reason: 'Too far' });
  check('P3-17 admin rejects a legacy pending order with reason', r.status === 200, JSON.stringify(r.data));
  r = await req('shop', 'GET', '/api/admin/orders/o_legacy_reject'.replace('/api/admin/orders', '/api/orders'));
  check('P3-18 orderView reject_reason is "Too far"', r.data.order.reject_reason === 'Too far' && r.data.order.status === 'rejected', JSON.stringify(r.data.order));
  r = await req('anon', 'POST', '/api/login/2fa/resend', { twofaId: 'bad-id' });
  check('P3-19 2fa/resend bad id -> CODE_EXPIRED', r.status === 401 && r.data.error === 'CODE_EXPIRED', JSON.stringify(r.data));
  r = await req('anon', 'GET', '/api/communes');
  // 21 Dec 2026 (note #23): all 26 Oran communes (was 8 before the expansion).
  check('P3-20 communes 200', r.status === 200 && r.data.communes.length === 26 && r.data.communes.includes('Ben Freha'), JSON.stringify(r.data));

  // ============ 2. Phase-7 security patches (p67) ============
  // p67-01: crypto RNG — 20 codes, all distinct, right shape
  {
    const { makeCode, makeDeliveryCode } = await import('../src/util.js');
    const codes = new Set(Array.from({ length: 20 }, () => makeCode()));
    const dcodes = new Set(Array.from({ length: 20 }, () => makeDeliveryCode()));
    check('S-01 makeCode: 20 distinct 6-digit codes', codes.size === 20 && [...codes].every(c => /^\d{6}$/.test(c)));
    check('S-02 makeDeliveryCode: 20 distinct 4-digit codes', dcodes.size >= 19 && [...dcodes].every(c => /^\d{4}$/.test(c))); // birthday paradox: 20 draws from 9000 values (1000–9999) collide ~2% of the time, so size === 20 flakes 1 run in ~50. >= 19 tolerates one chance collision (P(2+) ~0.02%) and still catches a degenerate generator.
  }
  // p67-03: tampered session signature -> 401 (raw part and sig part)
  {
    const adminJar = jars.get('admin');
    const cookie = adminJar.cookie; // blancoo_session=<raw>.<sig>
    const token = cookie.split('=')[1];
    const [raw, sig] = token.split('.');
    const badSig = await fetch(BASE + '/api/me', { headers: { Cookie: `blancoo_session=${raw}.0000000000000000` } });
    check('S-03 tampered session signature -> 401', badSig.status === 401);
    const badRaw = await fetch(BASE + '/api/me', { headers: { Cookie: `blancoo_session=${'a'.repeat(64)}.${sig}` } });
    check('S-04 tampered session raw part -> 401', badRaw.status === 401);
    const good = await fetch(BASE + '/api/me', { headers: { Cookie: cookie } });
    check('S-05 untampered session still works', good.status === 200);
  }
  // p67-04: X-Forwarded-For is ignored without TRUST_PROXY — a failed login
  // "from" a spoofed IP is recorded under the real socket address.
  {
    const before = openTestDb(true).prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind='auth_fail'").get().c;
    await req('anon', 'POST', '/api/login', { email: 'admin@blancoo.dz', password: 'wrong' }, { forwardedFor: '9.9.9.9' });
    const db = openTestDb(true);
    const spoofed = db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind='auth_fail' AND source='9.9.9.9'").get().c;
    const total = db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind='auth_fail'").get().c;
    db.close();
    check('S-06 spoofed X-Forwarded-For ignored (no events under 9.9.9.9)', spoofed === 0 && total === before + 1, `spoofed=${spoofed} total=${total} before=${before}`);
  }
  // p67-05: DB-backed CAPTCHA, finished (stroke glyphs, no <text>)
  {
    const c = await (await fetch(BASE + '/api/captcha')).json();
    check('S-07 captcha response has no question text', c.id && c.image && !('question' in c), JSON.stringify(Object.keys(c)));
    const svg = Buffer.from(c.image.split(',')[1], 'base64').toString('utf8');
    check('S-08 captcha SVG has no <text> element', !svg.includes('<text') && svg.includes('<line'), `lines=${(svg.match(/<line/g) || []).length}`);
    const { makeCaptcha, verifyCaptcha } = await import('../src/security.js');
    const db = openTestDb();
    const ch = makeCaptcha(db, 'unit-test-source');
    const svg2 = Buffer.from(ch.image.split(',')[1], 'base64').toString('utf8');
    check('S-09 stroke captcha SVG has no <text>', !svg2.includes('<text'));
    const ans = solveCaptcha(ch.id);
    check('S-10 captcha verifies with the right answer', verifyCaptcha(db, ch.id, ans, 'unit-test-source') === true);
    check('S-11 captcha is single-use (replay fails)', verifyCaptcha(db, ch.id, ans, 'unit-test-source') === false);
    const ch2 = makeCaptcha(db, 'unit-test-source');
    const ans2 = solveCaptcha(ch2.id);
    check('S-12 captcha bound to source (wrong source fails)', verifyCaptcha(db, ch2.id, ans2, 'other-source') === false);
    check('S-13 captcha wrong answer fails', verifyCaptcha(db, ch2.id, ans2 + 1 === 19 ? 0 : ans2 + 1, 'unit-test-source') === false);
    // 3 wrong attempts voids the challenge
    verifyCaptcha(db, ch2.id, 'x', 'unit-test-source');
    verifyCaptcha(db, ch2.id, 'x', 'unit-test-source');
    verifyCaptcha(db, ch2.id, 'x', 'unit-test-source');
    check('S-14 captcha void after 3 wrong attempts', verifyCaptcha(db, ch2.id, ans2, 'unit-test-source') === false);
    db.close();
  }
  // p67-05 (Hub password compat, patch 05): verify + transparent re-hash
  {
    const { verifyHubPassword, isHubPasswordHash } = await import('../src/util.js');
    const salt = 'v2:11111111-2222-3333-4444-555555555555';
    let v = `${salt}:HubPass123!`;
    for (let i = 0; i < 20000; i++) v = createHash('sha256').update(v, 'utf8').digest('hex');
    check('S-15 Hub v2 hash verifies (20000x SHA-256)', verifyHubPassword('HubPass123!', salt, v, 'hubv2') === true);
    check('S-16 Hub v2 hash rejects wrong password', verifyHubPassword('Nope12345', salt, v, 'hubv2') === false);
    check('S-17 isHubPasswordHash detects hubv2$', isHubPasswordHash('hubv2$abc$def') === true && isHubPasswordHash('scrypt$abc$def') === false);
    // HTTP: a migrated Hub account logs in, then its hash is scrypt
    const db = openTestDb();
    const uid = 'u_hubtest';
    db.prepare("INSERT INTO users (id, role, email, name, phone, password_hash, status, created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(uid, 'merchant', 'hub-migrated@blancoo.dz', 'Hub Migrant', '0550000000', `hubv2$${salt}$${v}`, 'active', Date.now());
    db.close();
    const lr = await req('anon', 'POST', '/api/login', { email: 'hub-migrated@blancoo.dz', password: 'HubPass123!' });
    check('S-18 migrated Hub account logs in', lr.status === 200, JSON.stringify(lr.data));
    const db2 = openTestDb(true);
    const row = db2.prepare('SELECT password_hash FROM users WHERE id=?').get(uid);
    db2.close();
    check('S-19 Hub hash re-hashed to scrypt on first login', row.password_hash.startsWith('scrypt$'));
    // clean up the scratch user so later counts stay predictable
    // (sessions + audit rows reference the user, so delete those first)
    const db3 = openTestDb();
    db3.prepare('DELETE FROM sessions WHERE user_id=?').run(uid);
    db3.prepare('DELETE FROM audit_logs WHERE user_id=?').run(uid);
    db3.prepare('DELETE FROM users WHERE id=?').run(uid);
    db3.close();
  }

  // ============ 3. Courier flow: stats/counters + delivered-today fix ============
  const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
    .map(kind => ({ kind, data: jpegB64 }));
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Flow Livreur', email: 'flow-courier@blancoo.dz', phone: '0550333555', password: 'FlowCour@2026',
    vehicle: 'motorbike', commune: 'el_kerma', documents: docs,
  });
  check('C-01 courier register with Hub commune key accepted', r.status === 200, JSON.stringify(r.data));
  const cAccounts = await req('admin', 'GET', '/api/admin/accounts?role=courier');
  const courierUser = cAccounts.data.items.find(u => u.email === 'flow-courier@blancoo.dz');
  const dbc = openTestDb(true);
  const crow = dbc.prepare('SELECT commune FROM couriers WHERE user_id=?').get(courierUser.id);
  dbc.close();
  check('C-02 Hub commune key el_kerma stored as Karma', crow.commune === 'Karma', JSON.stringify(crow));
  await req('admin', 'POST', `/api/admin/accounts/${courierUser.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'flow-courier@blancoo.dz', 'FlowCour@2026');
  await req('courier', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
  r = await req('courier', 'POST', '/api/courier/online', { online: true });
  check('C-03 courier goes online', r.status === 200 && r.data.online === true);
  // new order, created while the courier is online -> offered_count +1
  // (auto-dispatch broadcasts at creation, no admin approval)
  // PR #35 (26 Dec 2026): the no-key double-submit fallback replays an
  // order identical to one created within 60 s (same shop + phone +
  // food + total + items). The first order above (P3-12) used orderBody
  // verbatim, so this second order MUST differ — different food amount
  // and items — or it would be replayed as the original, no broadcast
  // would happen, and C-05 (offered_count === 1) would fail. The
  // protection itself stays untouched.
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, food_amount: 2000, items: ['pizza'] });
  const order2 = r.data.id, order2Code = r.data.delivery_code;
  // 31 Dec 2026 (Stage 5 — code, not photo): the create response
  // carries the real 4-digit delivery code (once).
  check('C-04 second order created, carries a 4-digit delivery code', r.status === 200 && typeof r.data.delivery_code === 'string' && /^\d{4}$/.test(r.data.delivery_code), JSON.stringify(r.data.delivery_code));
  let stats = await req('courier', 'GET', '/api/courier/stats');
  check('C-05 stats expose offered/accepted/cancels', stats.data.offered_count === 1 && stats.data.accepted_count === 0 && stats.data.cancels_this_week === 0, JSON.stringify(stats.data));
  r = await req('courier', 'GET', '/api/courier/available-orders');
  check('C-06 available-orders exposes cancels_this_week', r.data.cancels_this_week === 0, JSON.stringify(r.data));
  r = await req('courier', 'POST', `/api/courier/orders/${order2}/accept`);
  check('C-07 courier accepts', r.status === 200, JSON.stringify(r.data));
  stats = await req('courier', 'GET', '/api/courier/stats');
  check('C-08 accepted_count is 1 after accept', stats.data.accepted_count === 1, JSON.stringify(stats.data));
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — the stage calls
  // carry the position: at the shop (35.6969, -0.6331) for arrived_shop,
  // at the customer (35.6892, -0.5843) for arrived_customer.
  for (const [stage, gps] of [['arrived_shop', { lat: 35.6969, lng: -0.6331 }], ['picked_up', { lat: 35.6969, lng: -0.6331 }], ['arrived_customer', { lat: 35.6892, lng: -0.5843 }]]) {
    r = await req('courier', 'POST', `/api/courier/orders/${order2}/stage`, { stage, lat: gps.lat, lng: gps.lng });
    check(`C-09 stage ${stage}`, r.status === 200, JSON.stringify(r.data));
  }
  const o2view = await req('shop', 'GET', `/api/orders/${order2}`);
  check('C-09b order detail does NOT re-display the delivery code (F7)', o2view.status === 200 && !('delivery_code' in (o2view.data.order || {})), JSON.stringify(Object.keys(o2view.data.order || {})));
  r = await req('courier', 'POST', `/api/courier/orders/${order2}/deliver`, { code: order2Code });
  check('C-10 delivered with the right code', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  // migration 002 delivered_at is set by the deliver handler
  {
    const db = openTestDb(true);
    const row = db.prepare('SELECT delivered_at, updated_at, status FROM orders WHERE id=?').get(order2);
    db.close();
    check('C-11 delivered_at set on deliver', row.status === 'delivered' && row.delivered_at !== null && row.delivered_at === row.updated_at, JSON.stringify(row));
  }
  // Phase-11 wrong-day fix: an order created yesterday but delivered today
  // counts in "delivered today"; one delivered yesterday does not.
  {
    const db = openTestDb();
    const yesterday = Date.now() - 25 * 3600 * 1000;
    db.prepare('UPDATE orders SET created_at=? WHERE id=?').run(yesterday, order2);
    db.close();
    const st = await req('admin', 'GET', '/api/admin/stats');
    check('C-12 delivered-today counts delivery day, not creation day', st.data.deliveredToday === 1, JSON.stringify(st.data));
    const db2 = openTestDb();
    db2.prepare('UPDATE orders SET delivered_at=? WHERE id=?').run(yesterday, order2);
    db2.close();
    const st2 = await req('admin', 'GET', '/api/admin/stats');
    check('C-13 order delivered yesterday is not delivered-today', st2.data.deliveredToday === 0, JSON.stringify(st2.data));
  }
  // p67-06: order-number race — 2 parallel workers x 10 orders, distinct numbers
  {
    const mk = (i) => req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '06610000' + String(100 + i) });
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => mk(i)));
    const nums = results.map(x => x.data.number).filter(Boolean);
    check('S-20 order-number race: 20 parallel orders, 20 distinct numbers', results.every(x => x.status === 200) && new Set(nums).size === 20, `ok=${results.filter(x => x.status === 200).length} distinct=${new Set(nums).size}`);
  }

  // ============ 4. D5 backup pruning ============
  {
    // create 5 backups, backdate the oldest 2 to 40 days ago
    const made = [];
    for (let i = 0; i < 5; i++) {
      const b = await req('admin', 'POST', '/api/admin/backups', {});
      made.push(b.data.backup);
    }
    check('D5-01 five backups created', made.length === 5 && made.every(b => b && b.filename));
    const db = openTestDb();
    const old = Date.now() - 40 * 86400 * 1000;
    db.prepare('UPDATE backups SET created_at=? WHERE id=?').run(old, made[0].id);
    db.prepare('UPDATE backups SET created_at=? WHERE id=?').run(old, made[1].id);
    db.close();
    // one more backup triggers pruning
    const nb = await req('admin', 'POST', '/api/admin/backups', {});
    check('D5-02 sixth backup created', nb.status === 200);
    const db2 = openTestDb(true);
    const rows = db2.prepare('SELECT * FROM backups ORDER BY created_at DESC').all();
    db2.close();
    const gone0 = !fs.existsSync(path.join(process.env.BACKUP_DIR, made[0].filename));
    const gone1 = !fs.existsSync(path.join(process.env.BACKUP_DIR, made[1].filename));
    check('D5-03 old backups pruned (rows + files gone)', rows.length === 4 && !rows.find(x => x.id === made[0].id) && !rows.find(x => x.id === made[1].id) && gone0 && gone1, `rows=${rows.length}`);
    // scenario B: backdate ALL remaining backups to 40 days ago — the
    // newest 3 must still survive (never delete the newest).
    const db3 = openTestDb();
    db3.prepare('UPDATE backups SET created_at=?').run(old);
    db3.close();
    await req('admin', 'POST', '/api/admin/backups', {});
    const db4 = openTestDb(true);
    const rows2 = db4.prepare('SELECT * FROM backups ORDER BY created_at DESC').all();
    db4.close();
    check('D5-04 newest 3 kept even when all are old', rows2.length === 3, `rows=${rows2.length}`);
    // scenario C (Phase 2): a prunable backup whose bytes no longer match
    // its recorded SHA-256 is NEVER deleted — row and file survive, and the
    // skip is recorded in prune-log.txt. (Creating the 4 backups first
    // prunes the scenario-B survivors one by one, so the tampered backup
    // is the only old one left beyond the newest 3 besides its clean twin.)
    const madeC = [];
    for (let i = 0; i < 4; i++) {
      const b = await req('admin', 'POST', '/api/admin/backups', {});
      madeC.push(b.data.backup);
    }
    const db5 = openTestDb();
    // Distinct backdate stamps: ORDER BY created_at DESC must place the
    // tampered backup strictly beyond the newest 3 (ties would make its
    // survival vacuous — kept as "newest" rather than kept by the check).
    for (let i = 0; i < madeC.length; i++) db5.prepare('UPDATE backups SET created_at=? WHERE id=?').run(old + i * 1000, madeC[i].id);
    db5.close();
    // tamper the oldest backup's bytes (checksum now mismatches)
    const tamperedPath = path.join(process.env.BACKUP_DIR, madeC[0].filename);
    fs.appendFileSync(tamperedPath, 'X');
    await req('admin', 'POST', '/api/admin/backups', {}); // triggers prune
    const db6 = openTestDb(true);
    const rows3 = db6.prepare('SELECT * FROM backups ORDER BY created_at DESC').all();
    db6.close();
    const tamperedRowKept = rows3.some(x => x.id === madeC[0].id);
    const tamperedFileKept = fs.existsSync(tamperedPath);
    const cleanOldGone = !rows3.some(x => x.id === madeC[1].id) && !fs.existsSync(path.join(process.env.BACKUP_DIR, madeC[1].filename));
    const pruneLog = fs.existsSync(path.join(process.env.BACKUP_DIR, 'prune-log.txt')) ? fs.readFileSync(path.join(process.env.BACKUP_DIR, 'prune-log.txt'), 'utf8') : '';
    check('D5-05 tampered old backup is NOT pruned (row + file kept)', tamperedRowKept && tamperedFileKept, `rows=${rows3.length}`);
    check('D5-06 clean old backup is still pruned', cleanOldGone);
    check('D5-07 prune-log.txt records the skip and the deletion', pruneLog.includes('SKIP ' + madeC[0].filename) && pruneLog.includes('PRUNED') && pruneLog.includes(madeC[1].filename), pruneLog.slice(-300));
  }

  // ============ 5. D6 backup download ============
  {
    const list = await req('admin', 'GET', '/api/admin/backups');
    const target = list.data.items[0];
    const res = await fetch(BASE + `/api/admin/backups/${target.id}/download`, { headers: { 'x-csrf-token': jars.get('admin').csrf, Cookie: jars.get('admin').cookie } });
    const body = await res.text();
    const disk = fs.readFileSync(path.join(process.env.BACKUP_DIR, target.filename), 'utf8');
    check('D6-01 download returns the file bytes', res.status === 200 && body === disk && res.headers.get('content-disposition')?.includes('attachment'), `status=${res.status}`);
    check('D6-02 download content-type is JSON', (res.headers.get('content-type') || '').includes('application/json'));
    const noCsrf = await fetch(BASE + `/api/admin/backups/${target.id}/download`, { headers: { Cookie: jars.get('admin').cookie } });
    check('D6-03 download without CSRF -> 403', noCsrf.status === 403);
    const shopDl = await fetch(BASE + `/api/admin/backups/${target.id}/download`, { headers: { 'x-csrf-token': jars.get('shop').csrf, Cookie: jars.get('shop').cookie } });
    check('D6-04 non-admin download -> 403', shopDl.status === 403);
    const trav = await fetch(BASE + '/api/admin/backups/..%2F..%2Fblancoo.db/download', { headers: { 'x-csrf-token': jars.get('admin').csrf, Cookie: jars.get('admin').cookie } });
    check('D6-05 path traversal id -> 404, not a file', trav.status === 404);
    // rate limit: seed 10 downloads in the last hour, the 11th is refused
    const db = openTestDb();
    for (let i = 0; i < 10; i++) db.prepare("INSERT INTO security_events (id, source, kind, account, at) VALUES (?,?,?,?,?)").run('s_dl' + i, 'test', 'backup_download', 'admin@blancoo.dz', Date.now());
    db.close();
    const limited = await fetch(BASE + `/api/admin/backups/${target.id}/download`, { headers: { 'x-csrf-token': jars.get('admin').csrf, Cookie: jars.get('admin').cookie } });
    check('D6-06 11th download in an hour -> 429', limited.status === 429, `status=${limited.status}`);
    const db2 = openTestDb();
    db2.prepare("DELETE FROM security_events WHERE kind='backup_download'").run();
    db2.close();
    // Phase 2: a backup whose on-disk bytes no longer match its recorded
    // SHA-256 is refused on download (409), not served as if it were good.
    const targetFile = path.join(process.env.BACKUP_DIR, target.filename);
    const origBytes = fs.readFileSync(targetFile);
    fs.appendFileSync(targetFile, 'X');
    const bad = await fetch(BASE + `/api/admin/backups/${target.id}/download`, { headers: { 'x-csrf-token': jars.get('admin').csrf, Cookie: jars.get('admin').cookie } });
    check('D6-07 tampered backup download -> 409 BACKUP_CORRUPT', bad.status === 409 && (await bad.json()).error === 'BACKUP_CORRUPT', `status=${bad.status}`);
    fs.writeFileSync(targetFile, origBytes); // restore the good bytes
    const good = await fetch(BASE + `/api/admin/backups/${target.id}/download`, { headers: { 'x-csrf-token': jars.get('admin').csrf, Cookie: jars.get('admin').cookie } });
    check('D6-08 download works again after bytes restored', good.status === 200, `status=${good.status}`);
  }

  // ============ 6. p67-02: 2FA toggle is honoured ============
  {
    // The S-06 failed login above trips the 5s account-spacing gate for
    // this email — wait it out (same as the smoke test does).
    await new Promise(r => setTimeout(r, 6000));
    // admin 2FA is ON by default (setup-admin sets twofa_enabled=1)
    const db = openTestDb(true);
    const row = db.prepare("SELECT twofa_enabled FROM users WHERE email='admin@blancoo.dz'").get();
    db.close();
    check('S-21 admin 2FA is ON by default', row.twofa_enabled === 1);
    let r = await req('admin', 'POST', '/api/toggle-2fa', { password: 'AdminPass123!', enabled: false });
    check('S-22 toggle 2FA off', r.status === 200 && r.data.twofa_enabled === false, JSON.stringify(r.data));
    jars.delete('admin');
    const plain = await req('admin', 'POST', '/api/login', { email: 'admin@blancoo.dz', password: 'AdminPass123!' });
    check('S-23 login needs no 2FA after toggle off', plain.status === 200 && !plain.data.need2fa, JSON.stringify(plain.data));
    await authed('admin');
    r = await req('admin', 'POST', '/api/toggle-2fa', { password: 'AdminPass123!', enabled: true });
    check('S-24 toggle 2FA back on', r.status === 200 && r.data.twofa_enabled === true, JSON.stringify(r.data));
    jars.delete('admin');
    const needs = await req('admin', 'POST', '/api/login', { email: 'admin@blancoo.dz', password: 'AdminPass123!' });
    check('S-25 login needs 2FA again after toggle on', needs.status === 200 && needs.data.need2fa === true, JSON.stringify(needs.data));
    const code = readCodeFromOutbox('admin@blancoo.dz');
    const r2 = await req('admin', 'POST', '/api/login/2fa', { twofaId: needs.data.twofaId, code });
    check('S-26 full 2FA login still works', r2.status === 200, JSON.stringify(r2.data));
    await authed('admin');
  }

  // ============ 7. D9 restore 2FA step-up ============
  {
    const bk = await req('admin', 'POST', '/api/admin/backups', {});
    const snap = JSON.parse(fs.readFileSync(path.join(process.env.BACKUP_DIR, bk.data.backup.filename), 'utf8'));
    // no code at all -> rejected
    let r = await req('admin', 'POST', '/api/admin/backups/restore', { snapshot: snap });
    check('D9-01 restore without fresh 2FA rejected', r.status === 401 && r.data.error === 'CODE_EXPIRED', JSON.stringify(r.data));
    // request a code
    r = await req('admin', 'POST', '/api/admin/backups/restore/request-code', {});
    check('D9-02 restore code requested', r.status === 200 && r.data.restoreTwofaId, JSON.stringify(r.data));
    const rid = r.data.restoreTwofaId;
    const code = readCodeFromOutbox('admin@blancoo.dz');
    // a restore code must not log anyone in
    r = await req('anon', 'POST', '/api/login/2fa', { twofaId: rid, code });
    check('D9-03 restore code cannot be used for login', r.status === 401 && r.data.error === 'CODE_EXPIRED', JSON.stringify(r.data));
    // wrong code -> rejected, code stays alive (attempts < 5)
    r = await req('admin', 'POST', '/api/admin/backups/restore', { snapshot: snap, restoreTwofaId: rid, code: '000000' });
    check('D9-04 restore with wrong code rejected', r.status === 401 && r.data.error === 'BAD_CODE', JSON.stringify(r.data));
    // rate limit: seed 5 restore attempts in the last hour
    const db = openTestDb();
    for (let i = 0; i < 5; i++) db.prepare("INSERT INTO security_events (id, source, kind, account, at) VALUES (?,?,?,?,?)").run('s_rs' + i, 'test', 'restore_attempt', 'admin@blancoo.dz', Date.now());
    db.close();
    r = await req('admin', 'POST', '/api/admin/backups/restore', { snapshot: snap, restoreTwofaId: rid, code });
    check('D9-05 6th restore in an hour rejected', r.status === 429 && r.data.error === 'TOO_MANY_ATTEMPTS', JSON.stringify(r.data));
    const db2 = openTestDb();
    db2.prepare("DELETE FROM security_events WHERE kind='restore_attempt'").run();
    db2.close();
    // same code still valid -> restore succeeds
    r = await req('admin', 'POST', '/api/admin/backups/restore', { snapshot: snap, restoreTwofaId: rid, code });
    check('D9-06 restore with valid fresh 2FA succeeds', r.status === 200, JSON.stringify(r.data));
    const meAfter = await req('admin', 'GET', '/api/me');
    check('D9-07 sessions ended by restore', meAfter.status === 401);
    await req('anon', 'POST', '/api/request-reset', { email: 'admin@blancoo.dz' });
    const resetCode = readCodeFromOutbox('admin@blancoo.dz');
    r = await req('anon', 'POST', '/api/reset-password', { email: 'admin@blancoo.dz', code: resetCode, newPassword: 'AdminPass456!' });
    check('D9-08 password reset after restore', r.status === 200, JSON.stringify(r.data));
    await loginAs('admin', 'admin@blancoo.dz', 'AdminPass456!');
    r = await req('admin', 'GET', '/api/admin/stats');
    check('D9-09 admin works after restore', r.status === 200, JSON.stringify(r.data));
  }

  // ============ 8. CARTO tile config (no key -> OSM) ============
  {
    const res = await fetch(BASE + '/api/map-tiles.js');
    const js = await res.text();
    check('T-01 map-tiles.js serves OSM without a key', res.status === 200 && js.includes('"provider":"osm"') && js.includes('tile.openstreetmap.org'), js.slice(0, 120));
    check('T-02 map-tiles.js sets window.BLANC00_TILES', js.startsWith('window.BLANC00_TILES = '));
  }

  // ============ 9. Migration 002 UP/DOWN on a real old-schema DB ============
  // Boot the PRISTINE server (pre-patch main) to build an old-schema DB,
  // then boot the PATCHED server against it (UP), then DOWN on a copy,
  // then UP again. Child processes, throwaway ports/DBs.
  {
    const ROOT = new URL('..', import.meta.url).pathname;
    const PRISTINE = path.join(process.env.HOME || '/home/hatch', 'workspace', 'blancoo-server-branch');
    const MIG = path.join(TMP, 'mig');
    fs.mkdirSync(MIG, { recursive: true });
    const oldDb = path.join(MIG, 'old.db');
    async function bootChild(cwd, port, dbPath, extraEnv = {}) {
      const base = `http://localhost:${port}`;
      // Sibling test runs (same suite, same hardcoded ports) may already
      // hold this port: their server answers /api/health, so health alone
      // cannot prove OUR child is up — a dead child (EADDRINUSE) would
      // silently "pass" while testing the sibling's DB (e.g. M-10 then
      // fails with "no such column: delivered_at"). Only accept the boot
      // if our child is still alive after a grace period, and retry the
      // spawn (the squatter finishes its section in seconds).
      for (let attempt = 0; attempt < 5; attempt++) {
        const child = spawn('node', ['server.js'], {
          cwd,
          env: { ...process.env, PORT: String(port), DB_PATH: dbPath, SESSION_SECRET: 'test-secret-child', MAIL_DRIVER: 'log', BASE_URL: `http://localhost:${port}`, BACKUP_DIR: path.join(MIG, 'cb'), UPLOAD_DIR: path.join(MIG, 'cu'), ...extraEnv },
          stdio: 'ignore',
        });
        let up = false;
        for (let i = 0; i < 50; i++) {
          if (child.exitCode !== null) break; // our child died (port taken)
          try {
            const res = await fetch(base + '/api/health');
            if (res.ok) {
              await new Promise(r => setTimeout(r, 500)); // let a doomed child die
              if (child.exitCode === null) { up = true; break; }
            }
          } catch { /* not up yet */ }
          await new Promise(r => setTimeout(r, 200));
        }
        if (up) return { child, base };
        try { child.kill('SIGKILL'); } catch { /* already dead */ }
        await new Promise(r => setTimeout(r, 2000));
      }
      throw new Error('child server did not boot on port ' + port);
    }
    async function killChild(child) {
      await new Promise((res) => { child.once('exit', res); child.kill('SIGTERM'); setTimeout(res, 3000); });
    }
    if (!fs.existsSync(path.join(PRISTINE, 'server.js'))) {
      check('M-00 pristine copy exists for migration test', false, PRISTINE);
    } else {
      // build the old DB with the pristine server
      const p1 = await bootChild(PRISTINE, 3459, oldDb);
      let hr = await fetch(p1.base + '/api/setup-admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@a.dz', name: 'A', password: 'AdminPass123!' }) });
      check('M-01 pristine server boots + setup admin', hr.status === 200, `status=${hr.status}`);
      await killChild(p1.child);
      // seed a merchant + shop + delivered order directly (old schema)
      {
        const db = new DatabaseSync(oldDb);
        db.prepare("INSERT INTO users (id, role, email, name, phone, password_hash, status, created_at) VALUES ('u_m1','merchant','m@m.dz','M','0550','scrypt$00$00','active',?)").run(1000);
        db.prepare("INSERT INTO shops (id, user_id, trade_name, shop_name, phone, street, commune, lat, lng, status, created_at) VALUES ('s_1','u_m1','T','S','0550','Rue','Oran',35.7,-0.64,'approved',1000)").run();
        db.prepare("INSERT INTO orders (id, number, shop_id, customer_name, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount, delivery_code_hash, status, created_at, updated_at) VALUES ('o_1',1001,'s_1','C','0661','Rue','Oran',35.7,-0.64,1.0,1000,250,1250,'h','delivered',2000,3000)").run();
        db.prepare("INSERT INTO orders (id, number, shop_id, customer_name, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount, delivery_code_hash, status, created_at, updated_at) VALUES ('o_2',1002,'s_1','C','0661','Rue','Oran',35.7,-0.64,1.0,1000,250,1250,'h','searching',2000,2000)").run();
        db.close();
      }
      // UP: boot the patched server against the old DB
      const p2 = await bootChild(ROOT, 3460, oldDb);
      check('M-02 patched server boots against old DB', true);
      await killChild(p2.child);
      {
        const db = new DatabaseSync(oldDb, { readOnly: true });
        const cols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
        const d1 = db.prepare('SELECT delivered_at FROM orders WHERE id=?').get('o_1');
        const d2 = db.prepare('SELECT delivered_at FROM orders WHERE id=?').get('o_2');
        const fk = db.prepare('PRAGMA foreign_key_check').all();
        const integ = db.prepare('PRAGMA integrity_check').get();
        db.close();
        check('M-03 UP adds delivered_at column', cols.includes('delivered_at'), cols.join(','));
        check('M-04 UP backfills delivered row from updated_at', d1.delivered_at === 3000, JSON.stringify(d1));
        check('M-05 UP leaves non-delivered rows NULL', d2.delivered_at === null, JSON.stringify(d2));
        check('M-06 UP keeps FK + integrity clean', fk.length === 0 && integ.integrity_check === 'ok');
      }
      // DOWN on a copy, then UP again
      const downDb = path.join(MIG, 'down.db');
      {
        const db = new DatabaseSync(oldDb);
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        db.close();
      }
      fs.copyFileSync(oldDb, downDb);
      {
        const db = new DatabaseSync(downDb);
        db.exec('ALTER TABLE orders DROP COLUMN delivered_at');
        const cols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
        const n = db.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(total_amount),0) AS t FROM orders').get();
        const fk = db.prepare('PRAGMA foreign_key_check').all();
        db.close();
        check('M-07 DOWN drops delivered_at', !cols.includes('delivered_at'));
        check('M-08 DOWN keeps data intact (2 orders, 2500 total)', n.c === 2 && n.t === 2500, JSON.stringify(n));
        check('M-09 DOWN keeps FK clean', fk.length === 0);
      }
      const p3 = await bootChild(ROOT, 3461, downDb);
      await killChild(p3.child);
      {
        const db = new DatabaseSync(downDb, { readOnly: true });
        const cols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
        const d1 = db.prepare('SELECT delivered_at FROM orders WHERE id=?').get('o_1');
        db.close();
        check('M-10 UP again re-adds column + backfill', cols.includes('delivered_at') && d1.delivered_at === 3000, JSON.stringify(d1));
      }
      // CARTO with a key (child process, same helper)
      const p4 = await bootChild(ROOT, 3462, path.join(MIG, 'carto.db'), { CARTO_API_KEY: 'testkey-abc123' });
      const cres = await fetch(p4.base + '/api/map-tiles.js');
      const cjs = await cres.text();
      await killChild(p4.child);
      check('T-03 map-tiles.js serves CARTO when key is set', cres.status === 200 && cjs.includes('"provider":"carto"') && cjs.includes('basemaps.cartocdn.com') && cjs.includes('key=testkey-abc123'), cjs.slice(0, 160));
    }
  }
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? `\nALL COMPLETE-ALL TESTS PASSED (${checks} checks)` : `\n${failures} FAILURE(S) out of ${checks} checks`);
process.exit(failures === 0 ? 0 : 1);
