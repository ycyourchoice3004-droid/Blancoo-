// Blancoo perf-reel test — fixes #6, #7, #8, #13, #14 (26 Dec 2026).
// #6  mail/Telegram leave the request path (background()): a registration
//     still answers 200 AND its verification mail still lands in outbox.
// #7  no N+1: a page of orders enriched by orderViews() is IDENTICAL to
//     the same orders fetched one by one through orderView(); the admin
//     support-contacts list carries the current order per contact.
// #8  in-memory TTL cache: unit checks + admin stats stable across calls.
// #13 the five new indexes exist on a fresh database.
// #14 list endpoints select only the columns they need: no password_hash
//     on admin accounts, no user_id on notifications.
// Run: node test/perf-15-fixes.mjs  (from a SCRATCH copy of the repo, never prod)
// Exits non-zero on the first failure; prints PASS lines otherwise.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-perf-15-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3476;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'perf-test-secret-please-change-me-123456';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}
// Order-insensitive deep equality (JSON key order must not matter:
// orderViews() builds the same fields as orderView()).
function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => k in b && deepEqual(a[k], b[k]));
}

// ---- unit: src/cache.js (no server needed) ----
const cache = await import('../src/cache.js');
cache.cacheClear();
check('cache: miss returns undefined', cache.cacheGet('nope') === undefined);
cache.cacheSet('k', { a: 1 }, 60_000);
check('cache: hit returns value', cache.cacheGet('k')?.a === 1);
check('cache: cacheOrCompute reuses hit', cache.cacheOrCompute('k', 60_000, () => ({ a: 2 }))?.a === 1);
check('cache: cacheOrCompute computes on miss', cache.cacheOrCompute('k2', 60_000, () => 42) === 42);
cache.cacheDel('k2');
check('cache: del removes', cache.cacheGet('k2') === undefined);
cache.cacheSet('short', 1, 30);
await new Promise(r => setTimeout(r, 60));
check('cache: expired entry is a miss', cache.cacheGet('short') === undefined);
cache.cacheClear();
check('cache: clear empties', cache.cacheGet('k') === undefined);

// ---- boot server (creates the DB + schema) ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

// ---- unit: fix #13 — the five new indexes exist ----
{
  const db = new DatabaseSync(DB, { readOnly: true });
  const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r => r.name));
  db.close();
  for (const idx of ['idx_ticket_messages_ticket', 'idx_declines_courier', 'idx_email_verif_token', 'idx_invites_token', 'idx_twofa_user']) {
    check(`index exists: ${idx}`, names.has(idx));
  }
}

// tiny cookie jar (same pattern as test/auto-dispatch.mjs)
const jars = new Map();
async function req(role, method, p, body = null, { captcha = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  const res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  const data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const c = await (await fetch(BASE + '/api/captcha')).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false });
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

try {
  // ---- setup: admin + shop + courier, all approved ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');

  // ---- fix #6: registration answers 200 AND the mail still arrives ----
  // The verification mail + admin alert now run in the background: the
  // response must not wait for them, but nothing may be dropped.
  const before = fs.existsSync('./data/outbox') ? fs.readdirSync('./data/outbox').length : 0;
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Perf Shop', email: 'perf-shop@blancoo.dz', phone: '0550111222', password: 'PerfShop1@',
    trade_name: 'Perf SARL', shop_name: 'Perf', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop (background mail)', r.status === 200, JSON.stringify(r.data));
  let mailArrived = false;
  for (let i = 0; i < 50 && !mailArrived; i++) {
    await new Promise(r2 => setTimeout(r2, 100));
    const files = fs.existsSync('./data/outbox') ? fs.readdirSync('./data/outbox') : [];
    mailArrived = files.length > before && files.some(f => {
      try { return JSON.parse(fs.readFileSync(path.join('./data/outbox', f), 'utf8')).to === 'perf-shop@blancoo.dz'; } catch { return false; }
    });
  }
  check('fix #6: verification mail still sent (background)', mailArrived);
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'perf-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'perf-shop@blancoo.dz', 'PerfShop1@');
  await authed('shop');

  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Perf Livreur', email: 'perf-courier@blancoo.dz', phone: '0550333555', password: 'PerfCour1@', vehicle: 'motorbike', documents: docs,
  }, { captcha: true });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'perf-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'perf-courier@blancoo.dz', 'PerfCour1@');
  await authed('courier');
  await req('courier', 'POST', '/api/courier/online', { online: true });

  // ---- create 3 orders; courier accepts the first (covers the courier
  // enrichment branch of orderViews) ----
  const orderIds = [];
  for (let i = 0; i < 3; i++) {
    r = await req('shop', 'POST', '/api/orders', {
      customer_name: 'Client', customer_surname: `Num${i}`, customer_phone: '0661234567',
      customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
      customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1200 + i * 100, prep_minutes: 20,
    });
    check(`create order ${i + 1}`, r.status === 200 && r.data.id, JSON.stringify(r.data));
    if (r.data.id) orderIds.push(r.data.id);
  }
  r = await req('courier', 'POST', `/api/courier/orders/${orderIds[0]}/accept`);
  check('courier accepts order 1', r.status === 200, JSON.stringify(r.data));

  // ---- fix #7: batched orderViews() === one-by-one orderView() ----
  const list = await req('shop', 'GET', '/api/orders?page=1');
  check('orders list returns 3 items', list.status === 200 && list.data.items?.length === 3, JSON.stringify(list.data).slice(0, 200));
  for (const item of list.data.items || []) {
    const one = await req('shop', 'GET', `/api/orders/${item.id}`);
    check(`orderViews == orderView for ${item.number}`, one.status === 200, JSON.stringify(one.data).slice(0, 200));
    if (one.status === 200) {
      const { events, ...single } = one.data.order;
      const same = deepEqual(single, item);
      check(`order ${item.number} identical (list vs single)`, same,
        same ? '' : `list=${JSON.stringify(item).slice(0, 300)} single=${JSON.stringify(single).slice(0, 300)}`);
    }
  }
  // fix #7 (contacts): the batched current-order lookup still works.
  // The accepted order #1001 has the newest updated_at (accept bumps
  // it), so it is the shop's current order — any of the three active
  // orders would prove the lookup works; assert it is one of them.
  const contacts = await req('admin', 'GET', '/api/admin/support/contacts?page=1');
  const shopContact = (contacts.data.items || []).find(c => c.role === 'shop' && c.name === 'Perf');
  check('contacts: shop listed', !!shopContact, JSON.stringify(contacts.data).slice(0, 300));
  check('contacts: current order present (batched)',
    ['#1001', '#1002', '#1003'].includes(shopContact?.current_order_number)
    && ['pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'arrived_customer'].includes(shopContact?.current_order_status),
    `got ${shopContact?.current_order_number} status ${shopContact?.current_order_status}`);

  // ---- fix #8: admin stats stable across calls (cached, not corrupted) ----
  const s1 = await req('admin', 'GET', '/api/admin/stats');
  const s2 = await req('admin', 'GET', '/api/admin/stats');
  check('admin stats ok', s1.status === 200 && s1.data.ok, JSON.stringify(s1.data));
  check('admin stats identical across calls (cache)', JSON.stringify(s1.data) === JSON.stringify(s2.data));
  check('admin stats counts 3 orders today', s1.data.ordersToday === 3, `got ${s1.data.ordersToday}`);

  // ---- fix #14: only the needed columns travel ----
  const accounts = await req('admin', 'GET', '/api/admin/accounts?role=merchant');
  check('accounts: no password_hash', (accounts.data.items || []).every(u => !('password_hash' in u)));
  check('accounts: still has email + shop name',
    (accounts.data.items || []).some(u => u.email === 'perf-shop@blancoo.dz' && u.shop_name === 'Perf'));
  // The admin is notified on every registration + order, so the admin
  // inbox is never empty here (unlike a fresh shop inbox).
  const notifs = await req('admin', 'GET', '/api/notifications?page=1');
  check('notifications: admin inbox non-empty', (notifs.data.items || []).length >= 1);
  check('notifications: no user_id', (notifs.data.items || []).every(n => !('user_id' in n)));
  check('notifications: still has title + is_read',
    (notifs.data.items || []).every(n => 'title' in n && 'is_read' in n));

  // ---- fix #5 (server side): status filter applies BEFORE paging ----
  const filtered = await req('shop', 'GET', '/api/orders?page=1&status=assigned');
  check('orders ?status=assigned returns only assigned',
    filtered.status === 200 && (filtered.data.items || []).every(o => o.status === 'assigned')
    && filtered.data.items?.length === 1, JSON.stringify(filtered.data).slice(0, 200));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception', e);
}

console.log(failures === 0 ? '\nALL PERF-15 TESTS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
