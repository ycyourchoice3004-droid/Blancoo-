// Blancoo Google sign-in (idea #32, server side, 22 Dec 2026).
// Full flow against a throwaway DB on a random port (same pattern as
// test/notes-30-server.mjs). Run: npm test. Exits non-zero on the
// first failure. NO real Google call is ever made: the token exchange
// and the JWKS fetch are stubbed, and the id_token is a real RS256 JWT
// signed in-test with a throwaway keypair, so signature verification
// is exercised for real (a token signed with another key must fail).
//   enabled flag (true here; false is covered by
//   test/google-signin-disabled.mjs, which sets no Google env vars)
//   start: bad app → 400; good app → 302 to Google with the right
//     params (client_id, redirect_uri, response_type=code,
//     scope=openid email profile, prompt=select_account, state)
//   start: rate-limited source → 429 SOURCE_BLOCKED
//   callback: bad/expired/reused state → redirect google_error=invalid_state
//   callback: unknown email → google_error=no_account, NO user created
//   callback: pending (not active) user → google_error=not_active
//   callback: unverified email / wrong audience / expired token /
//     tampered signature → google_error=google_failed
//   callback: shop user → redirect with ?google_code=, NO session yet
//   complete: happy path → 200 + session, /api/me works, audit 'login'
//     carries details 'google'
//   complete: reused code → 401; expired code → 401
//   callback: admin + 2FA → redirect with ?twofaId=, NO session yet;
//     POST /api/login/2fa with the emailed code completes the login.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash, generateKeyPairSync, sign as cryptoSign, createPublicKey } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-google-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3470;
const CLIENT_ID = 'test-google-client.apps.googleusercontent.com';
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-google-signin';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
process.env.GOOGLE_CLIENT_SECRET = 'test-google-secret-never-real';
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
  let res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  let data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const h2 = {};
    if (forwardedFor) h2['X-Forwarded-For'] = forwardedFor;
    const c = await (await fetch(BASE + '/api/captcha', { headers: h2 })).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, forwardedFor });
  }
  return { status: res.status, data };
}
// Raw fetch that does NOT follow redirects — the Google flow is all 302s.
async function raw(method, p, { forwardedFor = null } = {}) {
  const headers = {};
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  const res = await fetch(BASE + p, { method, headers, redirect: 'manual' });
  return { status: res.status, location: res.headers.get('location'), setCookie: res.headers.get('set-cookie') };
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
const DOCS = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));
function dbRead(sql, ...args) {
  const db = new DatabaseSync(DB, { readOnly: true });
  try { return db.prepare(sql).all(...args); }
  finally { db.close(); }
}
function dbWrite(sql, ...args) {
  const db = new DatabaseSync(DB);
  try { return db.prepare(sql).run(...args); }
  finally { db.close(); }
}

// ---- throwaway RSA keypair: the stubbed Google JWKS serves its public
// half; id_tokens are signed with its private half, so RS256 verification
// runs for real. A second keypair signs the tampered token.
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: attackerKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubJwk = publicKey.export({ format: 'jwk' });
pubJwk.kid = 'test-key-1';
pubJwk.alg = 'RS256';
pubJwk.use = 'sig';
let nextIdToken = null;
function makeIdToken(email, { verified = true, aud = CLIENT_ID, expInSec = 3600, key = privateKey, kid = 'test-key-1' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: 'https://accounts.google.com', aud, sub: 'google-sub-1', email,
    email_verified: verified, iat: now, exp: now + expInSec,
  })).toString('base64url');
  const sig = cryptoSign('sha256', Buffer.from(`${header}.${payload}`), key).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

// ---- start server, then stub Google ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));
const ga = await import('../src/google-auth.js');
ga.__setGoogleFetch(async (url, opts) => {
  if (String(url).includes('oauth2.googleapis.com/token')) {
    return { ok: true, json: async () => ({ id_token: nextIdToken }) };
  }
  if (String(url).includes('oauth2/v3/certs')) {
    return { ok: true, json: async () => ({ keys: [pubJwk] }) };
  }
  return fetch(url, opts);
});
// start a fresh Google flow for the given app; returns the state value
// PR #35 (26 Dec 2026): the auth bucket is 20/min per source, and this
// file runs ~11 starts + ~12 callbacks from one source inside a minute,
// so the 8th start 429s. Each flow therefore gets its own source
// (10.2.0.x) — start and callback of one flow share it, like a real
// user keeping one IP through the flow. The anon calls (login,
// register, bad starts, bare callbacks, complete) stay on localhost
// and total ~13, under the bucket.
let flowN = 0;
async function startFlow(app) {
  const src = '10.2.0.' + (++flowN);
  const r = await raw('GET', `/api/auth/google/start?app=${app}`, { forwardedFor: src });
  check(`start ${app} → 302 to Google`, r.status === 302 && !!r.location && r.location.startsWith('https://accounts.google.com/o/oauth2/v2/auth'), `status=${r.status} loc=${r.location}`);
  const u = new URL(r.location);
  return { state: u.searchParams.get('state'), url: u, src };
}
async function callback(state, { app = null, src = null } = {}) {
  return raw('GET', `/api/auth/google/callback?code=test-auth-code&state=${encodeURIComponent(state)}`, { forwardedFor: src });
}

try {
  // 0. Admin UI (static): the Google button row + i18n keys + return
  //    handling exist in public/app.js; the cache buster moved.
  const appJs = fs.readFileSync('./public/app.js', 'utf8');
  const indexHtml = fs.readFileSync('./public/index.html', 'utf8');
  check('admin i18n: AR googleSignIn', appJs.includes("googleSignIn: 'الدخول عبر Google'"));
  check('admin i18n: FR googleSignIn', appJs.includes("googleSignIn: 'Se connecter avec Google'"));
  check('admin login form has google-row (hidden by default)', appJs.includes('id="google-row" style="display:none'));
  check('admin checks /api/auth/google/enabled before showing the button', appJs.includes("api('/api/auth/google/enabled')"));
  check('admin button navigates to start?app=admin', appJs.includes("location.href = '/api/auth/google/start?app=admin'"));
  check('admin handles ?google_code= return', appJs.includes("qp.get('google_code')") && appJs.includes("api('/api/auth/google/complete'"));
  check('admin handles ?twofaId= return', appJs.includes("qp.get('twofaId')") && appJs.includes('twofaForm(gTwofa)'));
  check('admin handles ?google_error=no_account', appJs.includes("gErr === 'no_account'") && appJs.includes("t('googleNoAccount')"));
  check('cache buster on both refs (style.css 20261222-list-drawer, app.js 20261225-auto-dispatch)',
    indexHtml.includes('/style.css?v=20261222-list-drawer') && indexHtml.includes('/app.js?v=20261225-auto-dispatch'));
  check('email+password login form untouched', appJs.includes("api('/api/login', 'POST', loginBody)"));

  // 1. enabled flag on (env vars set for this process)
  let r = await req('anon', 'GET', '/api/auth/google/enabled');
  check('enabled=true with client configured', r.status === 200 && r.data.enabled === true, JSON.stringify(r.data));

  // 2. setup admin + shop + courier + one pending courier
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'google-admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'GoogleAdmin1!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'google-admin@blancoo.dz', 'GoogleAdmin1!');
  await authed('admin');
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Google Shop', email: 'google-shop@blancoo.dz', phone: '0550111777', password: 'GoogleShop1@',
    trade_name: 'Google SARL', shop_name: 'Google', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1122336', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'google-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Google Courier', email: 'google-courier@blancoo.dz', phone: '0550333888', password: 'GoogleCour1@',
    vehicle: 'motorbike', documents: DOCS,
  }, { captcha: true });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const courierUser = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'google-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${courierUser.id}/decide`, { action: 'approve' });
  // pending courier (never approved) for the not_active case
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Google Pending', email: 'google-pending@blancoo.dz', phone: '0550333999', password: 'GooglePend1@',
    vehicle: 'motorbike', documents: DOCS,
  }, { captcha: true });
  check('register pending courier', r.status === 200, JSON.stringify(r.data));

  // 3. start: bad app → 400; good app → 302 with the right params
  r = await req('anon', 'GET', '/api/auth/google/start?app=evil');
  check('start bad app → 400 INVALID_APP', r.status === 400 && r.data.error === 'INVALID_APP', JSON.stringify(r.data));
  r = await req('anon', 'GET', '/api/auth/google/start');
  check('start missing app → 400 INVALID_APP', r.status === 400 && r.data.error === 'INVALID_APP', JSON.stringify(r.data));
  const s1 = await startFlow('merchant');
  check('start params: client_id', s1.url.searchParams.get('client_id') === CLIENT_ID, s1.url.toString());
  check('start params: redirect_uri', s1.url.searchParams.get('redirect_uri') === `http://localhost:${PORT}/api/auth/google/callback`, s1.url.toString());
  check('start params: response_type=code', s1.url.searchParams.get('response_type') === 'code');
  check('start params: scope', s1.url.searchParams.get('scope') === 'openid email profile');
  check('start params: prompt=select_account', s1.url.searchParams.get('prompt') === 'select_account');
  check('start params: state present', !!s1.state && s1.state.length >= 32);

  // 4. start: rate-limited source → 429 (5 auth_fail events from one source)
  for (let i = 0; i < 5; i++) {
    dbWrite("INSERT INTO security_events (id, source, kind, account, at) VALUES (?,?,?,?,?)", `s_rl${i}`, '10.0.0.99', 'auth_fail', 'google-shop@blancoo.dz', Date.now());
  }
  const rl = await raw('GET', '/api/auth/google/start?app=merchant', { forwardedFor: '10.0.0.99' });
  check('start rate-limited source → 429 SOURCE_BLOCKED', rl.status === 429, `status=${rl.status}`);

  // 5. callback: bad / expired / reused state
  let cb = await callback('no-such-state');
  check('callback bad state → admin + invalid_state', cb.status === 302 && cb.location.startsWith('https://blancoo.xyz/') && new URL(cb.location).searchParams.get('google_error') === 'invalid_state', `loc=${cb.location}`);
  dbWrite('INSERT INTO google_oauth_states (id, state_hash, app, expires_at, created_at) VALUES (?,?,?,?,?)',
    'gs_expired', createHash('sha256').update('expired-state-value').digest('hex'), 'merchant', Date.now() - 1000, Date.now() - 700000);
  cb = await callback('expired-state-value');
  check('callback expired state → invalid_state', cb.status === 302 && new URL(cb.location).searchParams.get('google_error') === 'invalid_state', `loc=${cb.location}`);

  // 6. callback: no account → no user created
  const usersBefore = dbRead('SELECT COUNT(*) AS c FROM users')[0].c;
  const sNo = await startFlow('merchant');
  nextIdToken = makeIdToken('nobody@blancoo.dz');
  cb = await callback(sNo.state, { src: sNo.src });
  check('callback unknown email → no_account', cb.status === 302 && new URL(cb.location).searchParams.get('google_error') === 'no_account', `loc=${cb.location}`);
  check('no_account created no user', dbRead('SELECT COUNT(*) AS c FROM users')[0].c === usersBefore);

  // 7. callback: pending user → not_active
  const sPend = await startFlow('courier');
  nextIdToken = makeIdToken('google-pending@blancoo.dz');
  cb = await callback(sPend.state, { src: sPend.src });
  check('callback pending user → not_active', cb.status === 302 && new URL(cb.location).searchParams.get('google_error') === 'not_active', `loc=${cb.location}`);

  // 8. callback: bad tokens → google_failed (unverified email, wrong
  //    audience, expired token, tampered signature)
  for (const [label, token] of [
    ['unverified email', makeIdToken('google-shop@blancoo.dz', { verified: false })],
    ['wrong audience', makeIdToken('google-shop@blancoo.dz', { aud: 'other-client.apps.googleusercontent.com' })],
    ['expired token', makeIdToken('google-shop@blancoo.dz', { expInSec: -60 })],
    ['tampered signature', makeIdToken('google-shop@blancoo.dz', { key: attackerKey })],
  ]) {
    const s = await startFlow('merchant');
    nextIdToken = token;
    cb = await callback(s.state, { src: s.src });
    check(`callback ${label} → google_failed`, cb.status === 302 && new URL(cb.location).searchParams.get('google_error') === 'google_failed', `loc=${cb.location}`);
  }

  // 9. happy path: shop user → google_code, NO session yet; complete → 200
  const sShop = await startFlow('merchant');
  nextIdToken = makeIdToken('google-shop@blancoo.dz');
  cb = await callback(sShop.state, { src: sShop.src });
  const code = cb.location ? new URL(cb.location).searchParams.get('google_code') : null;
  check('callback shop → merchant URL + google_code', cb.status === 302 && !!cb.location && cb.location.startsWith('https://blancoo-merchant.pages.dev/') && !!code, `loc=${cb.location}`);
  check('callback sets NO session cookie', !cb.setCookie, `set-cookie=${cb.setCookie}`);
  // reusing the same state must now fail
  nextIdToken = makeIdToken('google-shop@blancoo.dz');
  cb = await callback(sShop.state, { src: sShop.src });
  check('callback reused state → invalid_state', cb.status === 302 && new URL(cb.location).searchParams.get('google_error') === 'invalid_state', `loc=${cb.location}`);
  r = await req('shop', 'POST', '/api/auth/google/complete', { code });
  check('complete happy path → 200 merchant', r.status === 200 && r.data.user?.role === 'merchant', JSON.stringify(r.data));
  const me = await req('shop', 'GET', '/api/me');
  check('complete session works (/api/me)', me.status === 200 && me.data.user?.email === 'google-shop@blancoo.dz', JSON.stringify(me.data));
  const auditGoogle = dbRead("SELECT * FROM audit_logs WHERE action='login' AND details='google' AND user_id=?", shopUser.id);
  check("audit 'login' carries details 'google'", auditGoogle.length >= 1, JSON.stringify(auditGoogle));
  // reusing the same login code must fail
  r = await req('anon', 'POST', '/api/auth/google/complete', { code });
  check('complete reused code → 401 CODE_EXPIRED', r.status === 401 && r.data.error === 'CODE_EXPIRED', JSON.stringify(r.data));
  // expired login code must fail
  const sExp = await startFlow('courier');
  nextIdToken = makeIdToken('google-courier@blancoo.dz');
  cb = await callback(sExp.state, { src: sExp.src });
  const codeExp = new URL(cb.location).searchParams.get('google_code');
  dbWrite('UPDATE google_login_codes SET expires_at=? WHERE code_hash=?', Date.now() - 1000, createHash('sha256').update(codeExp).digest('hex'));
  r = await req('anon', 'POST', '/api/auth/google/complete', { code: codeExp });
  check('complete expired code → 401 CODE_EXPIRED', r.status === 401 && r.data.error === 'CODE_EXPIRED', JSON.stringify(r.data));
  // unknown code must fail
  r = await req('anon', 'POST', '/api/auth/google/complete', { code: 'deadbeef'.repeat(8) });
  check('complete unknown code → 401 CODE_EXPIRED', r.status === 401 && r.data.error === 'CODE_EXPIRED', JSON.stringify(r.data));

  // 10. admin + 2FA: callback → twofaId, NO session yet; /api/login/2fa
  //     with the emailed code completes the login.
  const sAdmin = await startFlow('admin');
  nextIdToken = makeIdToken('google-admin@blancoo.dz');
  cb = await callback(sAdmin.state, { src: sAdmin.src });
  const twofaId = cb.location ? new URL(cb.location).searchParams.get('twofaId') : null;
  check('callback admin+2FA → admin URL + twofaId', cb.status === 302 && !!cb.location && cb.location.startsWith('https://blancoo.xyz/') && !!twofaId, `loc=${cb.location}`);
  check('admin 2FA callback sets NO session cookie', !cb.setCookie, `set-cookie=${cb.setCookie}`);
  const twofaRow = dbRead('SELECT * FROM twofa_codes WHERE id=?', twofaId)[0];
  check('2FA row is login-purpose', !!twofaRow && twofaRow.purpose === 'login' && twofaRow.used === 0, JSON.stringify(twofaRow));
  const adminAudit = dbRead("SELECT * FROM audit_logs WHERE action='google_login_2fa'");
  check("audit 'google_login_2fa' recorded", adminAudit.length >= 1, JSON.stringify(adminAudit));
  const adminCode = readCodeFromOutbox('google-admin@blancoo.dz');
  r = await req('admin2', 'POST', '/api/login/2fa', { twofaId, code: adminCode });
  check('admin completes login via /api/login/2fa', r.status === 200 && r.data.user?.role === 'admin', JSON.stringify(r.data));
  const meAdmin = await req('admin2', 'GET', '/api/me');
  check('admin 2FA session works (/api/me)', meAdmin.status === 200 && meAdmin.data.user?.role === 'admin', JSON.stringify(meAdmin.data));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL GOOGLE-SIGNIN-SERVER CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
