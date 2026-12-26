// Blancoo systems-concepts test — rate limiting (P4), caching,
// idempotency, background queue, circuit breaker, observability.
// Full flow against a throwaway DB on a random port.
// Run: npm test   (from ~/workspace/blancoo-server)
// Exits non-zero on the first failure; prints PASS lines otherwise.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3475;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-for-systems-test-only';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
// TRUST_PROXY=1: this test sends X-Forwarded-For to simulate distinct
// sources (rate-limit isolation). The server only honours that header
// behind a trusted proxy (p67-04), so the test must declare the trust.
process.env.TRUST_PROXY = '1';
// Small general budget so the dual-IP hammer test finishes in ~30
// requests instead of 120. Auth/order budgets stay at their defaults.
process.env.RATE_LIMIT_GENERAL_PER_MIN = '30';
process.env.RATE_LIMIT_AUTH_PER_MIN = '20';
process.env.RATE_LIMIT_ORDER_PER_MIN = '30';
// clean dev outbox so 2FA/reset codes are unambiguous
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// tiny cookie jar
const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, forwardedFor = null, extraHeaders = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  if (extraHeaders) Object.assign(headers, extraHeaders);
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  let res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  let data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const h2 = {};
    if (forwardedFor) h2['X-Forwarded-For'] = forwardedFor;
    const c = await (await fetch(BASE + '/api/captcha', { headers: h2 })).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, forwardedFor, extraHeaders });
  }
  return { status: res.status, data, headers: res.headers };
}
// Brute-force a CAPTCHA answer from its salted hash (same pattern as
// test/smoke.mjs: the answer is a 5-digit string, 10000-99999).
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
function outboxHasMailTo(email) {
  if (!fs.existsSync('./data/outbox')) return false;
  for (const f of fs.readdirSync('./data/outbox')) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join('./data/outbox', f), 'utf8'));
      if (j.to === email) return true;
    } catch { /* ignore partial writes */ }
  }
  return false;
}
async function loginAs(role, email, password, forwardedFor = null) {
  const r = await req(role, 'POST', '/api/login', { email, password }, { captcha: true, forwardedFor });
  if (r.data.need2fa) {
    const code = readCodeFromOutbox(email);
    const r2 = await req(role, 'POST', '/api/login/2fa', { twofaId: r.data.twofaId, code }, { forwardedFor });
    check(`login ${role} (2FA)`, r2.status === 200, JSON.stringify(r2.data));
    return r2;
  }
  check(`login ${role}`, r.status === 200, JSON.stringify(r.data));
  return r;
}
async function authed(role, forwardedFor = null) {
  const me = await req(role, 'GET', '/api/me', null, { forwardedFor });
  if (me.data?.user?.csrf) jars.set(role, { ...jars.get(role), csrf: me.data.user.csrf });
  return me;
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

const ADMIN_IP = '10.3.3.3';
const SHOP_IP = '10.3.3.4';
const SHOP_EMAIL = 'sys-shop@blancoo.dz';

try {
  // 1. health + setup
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));

  // 2. rate limiting, dual-IP (P4): one IP's budget is independent of
  // another's, and /api/health is never throttled. The general budget
  // is 30/min in this test (RATE_LIMIT_GENERAL_PER_MIN=30).
  const IP_A = '10.1.1.1';
  const IP_B = '10.2.2.2';
  let okCount = 0, limited = null;
  for (let i = 0; i < 31; i++) {
    const h = await req('anon', 'GET', '/api/communes', null, { forwardedFor: IP_A });
    if (h.status === 200) okCount++;
    else if (h.status === 429) { limited = h; break; }
    else { check('rate-limit hammer: unexpected status', false, `status=${h.status}`); break; }
  }
  check('rate limit: 30 requests allowed from one IP', okCount === 30, `allowed=${okCount}`);
  check('rate limit: 31st request is 429 RATE_LIMITED', !!limited && limited.data.error === 'RATE_LIMITED', JSON.stringify(limited?.data));
  check('rate limit: Retry-After header present', !!limited && !!limited.headers.get('retry-after'), `retry-after=${limited?.headers.get('retry-after')}`);
  const other = await req('anon', 'GET', '/api/communes', null, { forwardedFor: IP_B });
  check('rate limit: a second IP still gets 200 (dual-IP isolation, P4)', other.status === 200, JSON.stringify(other.data));
  const healthA = await req('anon', 'GET', '/api/health', null, { forwardedFor: IP_A });
  check('rate limit: /api/health is exempt even for a limited IP', healthA.status === 200, JSON.stringify(healthA.data));

  // 3. admin login + shop registration (registration fires the queue:
  // admin-alert mail + verification mail + Telegram job).
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!', ADMIN_IP);
  await authed('admin', ADMIN_IP);
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Systems Shop', email: SHOP_EMAIL, phone: '0550111999', password: 'SysShop@2026',
    trade_name: 'Systems SARL', shop_name: 'Systems', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-9999999', specialty: 'fastfood',
  }, { captcha: true, forwardedFor: SHOP_IP });
  check('register shop', r.status === 200, JSON.stringify(r.data));

  // 4. message queue: registration returned at once, but the mails are
  // sent by the background worker — the verification mail file appears
  // in the outbox within a few seconds, without any further request.
  let mailArrived = false;
  for (let i = 0; i < 50 && !mailArrived; i++) {
    mailArrived = outboxHasMailTo(SHOP_EMAIL);
    if (!mailArrived) await new Promise(rs => setTimeout(rs, 100));
  }
  check('queue: verification mail delivered by background worker', mailArrived);
  // give the worker a moment to finish the remaining jobs, then confirm
  // via metrics that the queue processed them (2 mails + 1 Telegram).
  await new Promise(rs => setTimeout(rs, 500));
  const mq = await req('admin', 'GET', '/api/admin/metrics', null, { forwardedFor: ADMIN_IP });
  check('queue: metrics show jobs processed', mq.status === 200 && (mq.data.metrics?.queue?.processed || 0) >= 3, JSON.stringify(mq.data.metrics?.queue));

  // 5. approve the shop, log in as the shop
  const accounts = await req('admin', 'GET', '/api/admin/accounts?role=merchant', null, { forwardedFor: ADMIN_IP });
  const shopUser = accounts.data.items.find(u => u.email === SHOP_EMAIL);
  check('shop pending in admin list', !!shopUser && shopUser.status === 'pending');
  r = await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' }, { forwardedFor: ADMIN_IP });
  check('admin approves shop', r.status === 200 && r.data.status === 'active');
  await loginAs('shop', SHOP_EMAIL, 'SysShop@2026', SHOP_IP);
  await authed('shop', SHOP_IP);

  const orderBody = {
    customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0661234567',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: 35.6892, customer_lng: -0.5843, food_amount: 1500,
    items: ['sandwich', 'pizza'], prep_minutes: 20,
  };

  // 6. idempotency with a key: the same key twice returns the SAME order.
  r = await req('shop', 'POST', '/api/orders', orderBody, { forwardedFor: SHOP_IP, extraHeaders: { 'Idempotency-Key': 'sys-key-1' } });
  check('create order with idempotency key', r.status === 200, JSON.stringify(r.data));
  const firstId = r.data.id, firstNum = r.data.number;
  r = await req('shop', 'POST', '/api/orders', orderBody, { forwardedFor: SHOP_IP, extraHeaders: { 'Idempotency-Key': 'sys-key-1' } });
  check('idempotency: same key replays the original order', r.status === 200 && r.data.id === firstId && r.data.number === firstNum && r.data.replayed === true, JSON.stringify(r.data));
  let list = await req('shop', 'GET', '/api/orders', null, { forwardedFor: SHOP_IP });
  check('idempotency: still exactly 1 order', list.data.items?.length === 1, JSON.stringify(list.data.items?.length));

  // 7. idempotency WITHOUT a key (double-tap): the same body twice in a
  // row replays the original (60 s duplicate fallback); a genuinely
  // different order still creates a new one.
  const body2 = { ...orderBody, customer_phone: '0661234577' };
  r = await req('shop', 'POST', '/api/orders', body2, { forwardedFor: SHOP_IP });
  check('create second order (different customer)', r.status === 200, JSON.stringify(r.data));
  const secondId = r.data.id;
  r = await req('shop', 'POST', '/api/orders', body2, { forwardedFor: SHOP_IP });
  check('no-key double-submit replays the original', r.status === 200 && r.data.id === secondId && r.data.replayed === true, JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/orders', { ...body2, food_amount: 2000 }, { forwardedFor: SHOP_IP });
  check('different food amount still creates a new order', r.status === 200 && r.data.id !== secondId && !r.data.replayed, JSON.stringify(r.data));
  list = await req('shop', 'GET', '/api/orders', null, { forwardedFor: SHOP_IP });
  check('no-key fallback: exactly 3 orders, not 5', list.data.items?.length === 3, JSON.stringify(list.data.items?.length));

  // 8. caching: dashboard stats are deliberately NOT cached (they must
  // stay fresh — the existing suite reads stats right after a mutation),
  // but delivery prices are cached 60 s: every order creation after the
  // first reads the cached prices, so metrics must show cache hits now.
  const s1 = await req('admin', 'GET', '/api/admin/stats', null, { forwardedFor: ADMIN_IP });
  const s2 = await req('admin', 'GET', '/api/admin/stats', null, { forwardedFor: ADMIN_IP });
  check('admin stats twice, same result', s1.status === 200 && s2.status === 200 && s1.data.ordersToday === s2.data.ordersToday, JSON.stringify({ s1: s1.data.ordersToday, s2: s2.data.ordersToday }));
  const m = await req('admin', 'GET', '/api/admin/metrics', null, { forwardedFor: ADMIN_IP });
  check('metrics: delivery-price cache hits recorded', m.status === 200 && (m.data.metrics?.cache?.hits || 0) >= 1, JSON.stringify(m.data.metrics?.cache));
  check('metrics: requests counted', (m.data.metrics?.requests?.total || 0) > 0, JSON.stringify(m.data.metrics?.requests));
  check('metrics: per-route rows present', Array.isArray(m.data.metrics?.routes) && m.data.metrics.routes.length >= 5, JSON.stringify(m.data.metrics?.routes?.length));
  check('metrics: 4 breakers, all closed', Array.isArray(m.data.metrics?.breakers) && m.data.metrics.breakers.length === 4 && m.data.metrics.breakers.every(b => b.state === 'closed'), JSON.stringify(m.data.metrics?.breakers));
  check('metrics: queue stats present', !!m.data.metrics?.queue && typeof m.data.metrics.queue.depth === 'number', JSON.stringify(m.data.metrics?.queue));

  // 9. metrics endpoint is admin-only.
  const anonM = await req('anon', 'GET', '/api/admin/metrics');
  check('metrics: anonymous gets 401', anonM.status === 401, JSON.stringify(anonM.data));

  // 10. indexing: the two new indexes exist in the live schema.
  {
    const db = new DatabaseSync(DB, { readOnly: true });
    const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(x => x.name));
    db.close();
    check('index idx_orders_shop_customer exists', names.has('idx_orders_shop_customer'));
    check('index idx_orders_created_at exists', names.has('idx_orders_created_at'));
  }

  // 11. circuit breaker (unit): 2 failures open it, calls fail fast
  // without invoking the function; after the cooldown it closes again.
  {
    const { CircuitBreaker } = await import('../src/breaker.js');
    const b = new CircuitBreaker('test', { failureThreshold: 2, cooldownMs: 150 });
    const boom = async () => { throw new Error('boom'); };
    await b.call(boom).catch(() => {});
    await b.call(boom).catch(() => {});
    check('breaker: open after threshold', b.snapshot().state === 'open', JSON.stringify(b.snapshot()));
    let invoked = false;
    try { await b.call(async () => { invoked = true; }); } catch (e) { /* expected */ }
    check('breaker: open calls fail fast without invoking', invoked === false);
    await new Promise(rs => setTimeout(rs, 200));
    const ok = await b.call(async () => 'fine');
    check('breaker: half-open probe succeeds and closes', ok === 'fine' && b.snapshot().state === 'closed', JSON.stringify(b.snapshot()));
  }
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL SYSTEMS-CONCEPTS TESTS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
