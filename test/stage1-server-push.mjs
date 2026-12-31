// Stage 1 — server push / VAPID (D-06): build server push now — keys,
// subscription storage, send on assignment (and on offer broadcast).
// Full flow against a throwaway DB on a random port (same pattern as
// test/auto-dispatch.mjs) PLUS a local push listener that observes the
// real sends. Run: npm test. Exits non-zero on the first failure.
//   GET /api/push/vapid-key (public) → configured:true + the public key.
//   without keys (child process) → configured:false, vapidJwt() null.
//   subscribe: bad endpoint / missing keys → 400; valid → 200, stored;
//        re-subscribe same endpoint → 1 row, keys updated. Shop → 403.
//   offer push: order creation → the listener gets a POST tickle with
//        `Authorization: vapid t=<JWT>, k=<pubkey>`, TTL 60, Urgency
//        high, EMPTY body; the JWT verifies (ES256, aud = the listener
//        origin, sub = mailto:no-reply@blancoo.xyz).
//   listener answers 410 → the subscription row is deleted.
//   admin assign → a tickle with TTL 3600. Self-accept → NO push.
//   unsubscribe with/without endpoint removes the row(s).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, createECDH, createPublicKey, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-stage1-push-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3497;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-stage1-push-5e8a2c4b7d1f3a6e9c0b5d7f2a4c6e8';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
fs.rmSync('./data/outbox', { recursive: true, force: true });

// VAPID keys for this run (generated here, never committed): set BEFORE
// the server import, or config reads empty keys.
const vapidECDH = createECDH('prime256v1');
vapidECDH.generateKeys();
const VAPID_PUB = vapidECDH.getPublicKey().toString('base64url');
const VAPID_PRIV = vapidECDH.getPrivateKey().toString('base64url');
process.env.VAPID_PUBLIC_KEY = VAPID_PUB;
process.env.VAPID_PRIVATE_KEY = VAPID_PRIV;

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
async function waitFor(fn, timeoutMs = 5000, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, stepMs));
  }
  return fn() || null;
}

// ---- local push listener (stands in for FCM): records every tickle ----
const hits = [];
let replyStatus = 201;
const listener = http.createServer((rq, rs) => {
  const chunks = [];
  rq.on('data', c => chunks.push(c));
  rq.on('end', () => {
    hits.push({ method: rq.method, url: rq.url, headers: rq.headers, body: Buffer.concat(chunks) });
    rs.writeHead(replyStatus, { 'Content-Type': 'text/plain' });
    rs.end('');
  });
});
await new Promise(r => listener.listen(0, '127.0.0.1', r));
const pushPort = listener.address().port;
const pushOrigin = `http://127.0.0.1:${pushPort}`;
const subA = { endpoint: `${pushOrigin}/push-a`, p256dh: 'B' + 'A'.repeat(86), auth: 'C' + 'B'.repeat(21) };
const subB = { endpoint: `${pushOrigin}/push-b`, p256dh: 'B' + 'C'.repeat(86), auth: 'C' + 'D'.repeat(21) };

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

function verifyVapidJwt(authHeader) {
  // Returns { ok, payload } — verifies the ES256 signature with the
  // generated public key and checks aud/sub/exp.
  if (!authHeader || !authHeader.startsWith('vapid t=')) return { ok: false, why: 'no vapid auth' };
  const m = authHeader.match(/^vapid t=([^,]+), k=(.+)$/);
  if (!m) return { ok: false, why: 'bad vapid auth shape' };
  const [, jwt, k] = m;
  if (k !== VAPID_PUB) return { ok: false, why: 'wrong public key in auth' };
  const parts = jwt.split('.');
  if (parts.length !== 3) return { ok: false, why: 'jwt not 3 parts' };
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch { return { ok: false, why: 'jwt not JSON' }; }
  if (header.alg !== 'ES256' || header.typ !== 'JWT') return { ok: false, why: 'bad jwt header' };
  const pub = Buffer.from(VAPID_PUB, 'base64url');
  const pubKey = createPublicKey({ key: {
    kty: 'EC', crv: 'P-256',
    x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33, 65).toString('base64url'),
  }, format: 'jwk' });
  const sigOk = verify(null, Buffer.from(parts[0] + '.' + parts[1], 'utf8'), { key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'));
  if (!sigOk) return { ok: false, why: 'bad jwt signature' };
  if (payload.aud !== pushOrigin) return { ok: false, why: 'bad aud: ' + payload.aud };
  if (payload.sub !== 'mailto:no-reply@blancoo.xyz') return { ok: false, why: 'bad sub' };
  const nowSec = Math.floor(Date.now() / 1000);
  if (!(payload.exp > nowSec && payload.exp <= nowSec + 12 * 3600 + 60)) return { ok: false, why: 'bad exp' };
  return { ok: true, payload };
}

try {
  // ---- 0. unconfigured path (child process, no VAPID env) ----
  {
    const childEnv = { ...process.env };
    delete childEnv.VAPID_PUBLIC_KEY;
    delete childEnv.VAPID_PRIVATE_KEY;
    const out = execFileSync('node', ['--input-type=module', '-e',
      `import { vapidConfigured, vapidJwt } from './src/push.js'; console.log(JSON.stringify({ configured: vapidConfigured(), jwtNull: vapidJwt('https://fcm.googleapis.com') === null }));`],
      { env: childEnv, encoding: 'utf8', cwd: process.cwd() });
    const parsed = JSON.parse(out.trim());
    check('without keys: vapidConfigured false, vapidJwt null', parsed.configured === false && parsed.jwtNull === true, out);
  }

  // ---- setup: admin + shop + two couriers ----
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'GET', '/api/push/vapid-key');
  check('GET /api/push/vapid-key (public) → configured:true + public key', r.status === 200 && r.data.configured === true && r.data.publicKey === VAPID_PUB, JSON.stringify(r.data));
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Push Shop', email: 'push-shop@blancoo.dz', phone: '0550111222', password: 'PushShop1@',
    trade_name: 'Push SARL', shop_name: 'Push', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234567', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'push-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'push-shop@blancoo.dz', 'PushShop1@');
  await authed('shop');
  const courierIds = {};
  for (const [suffix, name] of [['a', 'A'], ['b', 'B']]) {
    const role = 'courier' + suffix.toUpperCase();
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name: `Push Livreur ${name}`, email: `push-courier-${suffix}@blancoo.dz`, phone: `05503335${suffix === 'a' ? '55' : '66'}`, password: 'PushCour1@', vehicle: 'motorbike', documents: docs,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === `push-courier-${suffix}@blancoo.dz`);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, `push-courier-${suffix}@blancoo.dz`, 'PushCour1@');
    await authed(role);
    courierIds[role] = dbRows(`SELECT id, user_id FROM couriers WHERE user_id=?`, cu.id)[0];
  }

  // ---- subscribe validation + storage ----
  r = await req('shop', 'POST', '/api/courier/push/subscribe', subA);
  check('shop subscribing to a courier endpoint → 403 FORBIDDEN', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));
  r = await req('courierA', 'POST', '/api/courier/push/subscribe', { endpoint: 'http://example.com/push', p256dh: subA.p256dh, auth: subA.auth });
  check('subscribe with a non-localhost http endpoint → 400', r.status === 400, JSON.stringify(r.data));
  r = await req('courierA', 'POST', '/api/courier/push/subscribe', { endpoint: subA.endpoint, auth: subA.auth });
  check('subscribe without p256dh → 400', r.status === 400, JSON.stringify(r.data));
  r = await req('courierA', 'POST', '/api/courier/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/fake-a', p256dh: subA.p256dh, auth: subA.auth });
  check('subscribe with a real https endpoint → 200 (stored, no send)', r.status === 200, JSON.stringify(r.data));
  // Remove the fake endpoint again right away: the next offer push
  // would actually try to contact it (live Google response — flaky).
  r = await req('courierA', 'POST', '/api/courier/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/fake-a' });
  check('unsubscribe the fake endpoint → 200', r.status === 200, JSON.stringify(r.data));
  let rows = dbRows(`SELECT * FROM push_subscriptions WHERE user_id=?`, courierIds.courierA.user_id);
  check('A has no subscription rows after removing the fake one', rows.length === 0, JSON.stringify(rows));
  r = await req('courierA', 'POST', '/api/courier/push/subscribe', subA);
  check('subscribe with the listener endpoint → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', '/api/courier/push/subscribe', { ...subA, p256dh: 'B' + 'Z'.repeat(86) });
  check('re-subscribe same endpoint → 200', r.status === 200, JSON.stringify(r.data));
  rows = dbRows(`SELECT * FROM push_subscriptions WHERE user_id=?`, courierIds.courierA.user_id);
  check('A has exactly 1 subscription row, keys updated', rows.length === 1 && rows[0].endpoint === subA.endpoint && rows[0].p256dh === 'B' + 'Z'.repeat(86), JSON.stringify(rows));

  // ---- offer push (TTL 60, tickle, valid VAPID JWT) ----
  await req('courierA', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
  r = await req('courierA', 'POST', '/api/courier/online', { online: true });
  check('A goes online', r.status === 200 && r.data.online === true);
  const hitsBefore = hits.length;
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234701' });
  check('order 1 created → 200', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const offerHit = await waitFor(() => hits.find((h, i) => i >= hitsBefore && h.url === '/push-a'));
  check('offer push arrives at the listener', !!offerHit, `hits: ${JSON.stringify(hits)}`);
  if (offerHit) {
    check('offer push is a POST tickle with an empty body', offerHit.method === 'POST' && offerHit.body.length === 0, JSON.stringify(offerHit));
    check('offer push TTL 60 + Urgency high', offerHit.headers.ttl === '60' && offerHit.headers.urgency === 'high', JSON.stringify(offerHit.headers));
    const v = verifyVapidJwt(offerHit.headers.authorization);
    check('offer push carries a valid VAPID JWT (ES256, aud = listener, sub = mailto)', v.ok, v.why || JSON.stringify(v.payload));
  }

  // ---- 410 deletes the subscription; the order still succeeds ----
  replyStatus = 410;
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234702' });
  check('order 2 created while the push service 410s → 200', r.status === 200, JSON.stringify(r.data));
  const gone = await waitFor(() => dbRows(`SELECT COUNT(*) AS c FROM push_subscriptions WHERE endpoint=?`, subA.endpoint)[0].c === 0);
  check('410 → the dead subscription row is deleted', !!gone, JSON.stringify(dbRows(`SELECT * FROM push_subscriptions WHERE endpoint=?`, subA.endpoint)));
  replyStatus = 201;

  // ---- assignment push (TTL 3600) ----
  r = await req('courierB', 'POST', '/api/courier/push/subscribe', subB);
  check('B subscribes → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234703' });
  check('order 3 created (B offline: no offer push to B) → 200', r.status === 200, JSON.stringify(r.data));
  const o3 = r.data.id;
  await req('courierB', 'POST', '/api/courier/gps', { lat: 35.6892, lng: -0.5843 });
  r = await req('courierB', 'POST', '/api/courier/online', { online: true });
  check('B goes online', r.status === 200 && r.data.online === true);
  const totalBeforeAssign = hits.length;
  r = await req('admin', 'POST', `/api/admin/orders/${o3}/assign`, { courierId: courierIds.courierB.id });
  check('admin assigns order 3 to B → 200', r.status === 200, JSON.stringify(r.data));
  const assignHit = await waitFor(() => hits.find((h, i) => i >= totalBeforeAssign && h.url === '/push-b' && h.headers.ttl === '3600'));
  check('assignment push arrives with TTL 3600', !!assignHit, `hits since assign: ${hits.length - totalBeforeAssign}`);
  if (assignHit) {
    const v = verifyVapidJwt(assignHit.headers.authorization);
    check('assignment push carries a valid VAPID JWT', v.ok, v.why || '');
  }

  // ---- NO push on self-accept ----
  r = await req('courierA', 'POST', '/api/courier/push/subscribe', subA);
  check('A re-subscribes → 200', r.status === 200, JSON.stringify(r.data));
  await req('courierA', 'POST', '/api/courier/online', { online: false });
  const hitsABefore = hits.filter(h => h.url === '/push-a').length;
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234704' });
  check('order 4 created (A offline) → 200', r.status === 200, JSON.stringify(r.data));
  const o4 = r.data.id;
  r = await req('courierA', 'POST', `/api/courier/orders/${o4}/accept`, {});
  check('A self-accepts order 4 → 200', r.status === 200, JSON.stringify(r.data));
  await new Promise(rr => setTimeout(rr, 2000));
  check('self-accept sends NO push to A', hits.filter(h => h.url === '/push-a').length === hitsABefore, `push-a hits: ${hitsABefore} → ${hits.filter(h => h.url === '/push-a').length}`);

  // ---- unsubscribe ----
  r = await req('courierA', 'POST', '/api/courier/push/unsubscribe', { endpoint: subA.endpoint });
  check('unsubscribe with endpoint → 200', r.status === 200, JSON.stringify(r.data));
  rows = dbRows(`SELECT * FROM push_subscriptions WHERE user_id=?`, courierIds.courierA.user_id);
  check('A has no subscription rows after endpoint unsubscribe', rows.length === 0, JSON.stringify(rows));
  // Re-subscribe, then unsubscribe without an endpoint (removes all).
  r = await req('courierA', 'POST', '/api/courier/push/subscribe', subA);
  check('A subscribes again → 200', r.status === 200, JSON.stringify(r.data));
  r = await req('courierA', 'POST', '/api/courier/push/unsubscribe', {});
  check('unsubscribe without endpoint → 200', r.status === 200, JSON.stringify(r.data));
  rows = dbRows(`SELECT * FROM push_subscriptions WHERE user_id=?`, courierIds.courierA.user_id);
  check('A has no subscription rows left', rows.length === 0, JSON.stringify(rows));

  // ---- test script wiring ----
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends stage1-server-push', pkg.scripts.test.includes('node test/stage1-server-push.mjs'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
} finally {
  listener.close();
}

console.log(failures === 0 ? '\nALL STAGE1-SERVER-PUSH CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
