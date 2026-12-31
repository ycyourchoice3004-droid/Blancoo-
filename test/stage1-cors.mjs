// Stage 1 — CORS (D-19, Option A): Blancoo origins only, WITH credentials.
// Full flow against a throwaway DB on a random port (same pattern as
// test/assetlinks.mjs). Run: npm test. Exits non-zero on the first failure.
//   OPTIONS preflight from a Blancoo origin → 204 + ACAO + credentials +
//        Allow-Methods/Allow-Headers.
//   OPTIONS preflight from any other origin → no CORS headers (falls
//        through to auth → 401).
//   GET /api/health with a Blancoo Origin → 200 + ACAO + credentials.
//   GET /api/health with another Origin → 200, no ACAO.
//   GET /api/me logged in, Origin: courier Pages app → 200 + ACAO
//        (proves credentialed cross-origin reads work server-side).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-stage1-cors-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3491;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-stage1-cors-7d3f9a2c4e6b8a1d5f0c3e7a9b2d4f6';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
const COURIER_ORIGIN = 'https://blancoo-courier.pages.dev';
const MERCHANT_ORIGIN = 'https://blancoo-merchant.pages.dev';
const ADMIN_ORIGIN = 'https://blancoo.xyz';
const EVIL_ORIGIN = 'https://evil.example.com';
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// tiny cookie jar
const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, forwardedFor = null, origin = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  if (origin) headers.Origin = origin;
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
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, forwardedFor, origin });
  }
  return { status: res.status, data, headers: res.headers };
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

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 1. Health still works without Origin.
  let r = await req('anon', 'GET', '/api/health');
  check('health (no Origin)', r.status === 200 && r.data.ok === true, `status=${r.status}`);

  // 2. Preflight from each Blancoo origin → 204 + CORS headers.
  for (const origin of [COURIER_ORIGIN, MERCHANT_ORIGIN, ADMIN_ORIGIN]) {
    const res = await fetch(BASE + '/api/login', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type, x-csrf-token',
      },
    });
    const h = res.headers;
    check(`preflight ${origin} → 204`, res.status === 204, `status=${res.status}`);
    check(`preflight ${origin} ACAO echoes origin`, h.get('access-control-allow-origin') === origin, h.get('access-control-allow-origin'));
    check(`preflight ${origin} Allow-Credentials`, h.get('access-control-allow-credentials') === 'true', h.get('access-control-allow-credentials'));
    check(`preflight ${origin} Allow-Methods has POST`, (h.get('access-control-allow-methods') || '').includes('POST'), h.get('access-control-allow-methods'));
    check(`preflight ${origin} Allow-Headers has X-CSRF-Token`, (h.get('access-control-allow-headers') || '').includes('X-CSRF-Token'), h.get('access-control-allow-headers'));
    check(`preflight ${origin} Allow-Headers has Idempotency-Key`, (h.get('access-control-allow-headers') || '').includes('Idempotency-Key'), h.get('access-control-allow-headers'));
    check(`preflight ${origin} Vary: Origin`, (h.get('vary') || '').includes('Origin'), h.get('vary'));
  }

  // 3. Preflight from a non-Blancoo origin → no CORS headers at all.
  {
    const res = await fetch(BASE + '/api/login', {
      method: 'OPTIONS',
      headers: { Origin: EVIL_ORIGIN, 'Access-Control-Request-Method': 'POST' },
    });
    check('preflight evil origin gets NO ACAO', !res.headers.get('access-control-allow-origin'), res.headers.get('access-control-allow-origin'));
    check('preflight evil origin gets NO Allow-Credentials', !res.headers.get('access-control-allow-credentials'), res.headers.get('access-control-allow-credentials'));
    check('preflight evil origin is NOT answered 204', res.status !== 204, `status=${res.status}`);
  }

  // 4. GET with a Blancoo Origin → ACAO + credentials; evil Origin → none.
  r = await req('anon', 'GET', '/api/health', null, { origin: COURIER_ORIGIN });
  check('GET health + courier Origin → ACAO', r.headers.get('access-control-allow-origin') === COURIER_ORIGIN, r.headers.get('access-control-allow-origin'));
  check('GET health + courier Origin → Allow-Credentials', r.headers.get('access-control-allow-credentials') === 'true', r.headers.get('access-control-allow-credentials'));
  r = await req('anon', 'GET', '/api/health', null, { origin: EVIL_ORIGIN });
  check('GET health + evil Origin → NO ACAO', !r.headers.get('access-control-allow-origin'), r.headers.get('access-control-allow-origin'));

  // 5. Credentialed cross-origin read: admin login, then GET /api/me with
  //    the courier Pages Origin + session cookie → 200 + ACAO.
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup-admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  r = await req('admin', 'GET', '/api/me', null, { origin: COURIER_ORIGIN });
  check('GET /api/me logged in + courier Origin → 200', r.status === 200, `status=${r.status}`);
  check('GET /api/me logged in + courier Origin → ACAO', r.headers.get('access-control-allow-origin') === COURIER_ORIGIN, r.headers.get('access-control-allow-origin'));
  check('GET /api/me logged in + courier Origin → Allow-Credentials', r.headers.get('access-control-allow-credentials') === 'true', r.headers.get('access-control-allow-credentials'));

  // 6. Non-API routes get no CORS headers (admin SPA is same-origin).
  {
    const res = await fetch(BASE + '/', { headers: { Origin: COURIER_ORIGIN } });
    check('GET / (SPA) gets NO ACAO', !res.headers.get('access-control-allow-origin'), res.headers.get('access-control-allow-origin'));
  }

  // 7. Test script wiring.
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends stage1-cors', pkg.scripts.test.includes('node test/stage1-cors.mjs'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL STAGE1-CORS CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
