// Blancoo Google sign-in, disabled case (idea #32, 22 Dec 2026).
// No GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET in this process, so the
// feature must report itself off and refuse to start a flow. The
// enabled=true side is covered by test/google-signin-server.mjs.
// Run: npm test. Exits non-zero on the first failure.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// NOTE: dynamic src imports (after the env assignments) — see
// test/google-signin-server.mjs for why.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-google-off-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3471;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-google-signin-off';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}
async function req(method, p, body = null) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : null,
    redirect: 'manual',
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, location: res.headers.get('location') };
}

await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  let r = await req('GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('GET', '/api/auth/google/enabled');
  check('enabled=false with no client configured', r.status === 200 && r.data.enabled === false, JSON.stringify(r.data));
  r = await req('GET', '/api/auth/google/start?app=admin');
  check('start with no client → 503 GOOGLE_NOT_CONFIGURED', r.status === 503 && r.data.error === 'GOOGLE_NOT_CONFIGURED', JSON.stringify(r.data));
  r = await req('GET', '/api/auth/google/callback?code=x&state=y');
  check('callback with no client → 503 GOOGLE_NOT_CONFIGURED', r.status === 503 && r.data.error === 'GOOGLE_NOT_CONFIGURED', JSON.stringify(r.data));
  r = await req('POST', '/api/auth/google/complete', { code: 'deadbeef'.repeat(8) });
  check('complete unknown code → 401 CODE_EXPIRED', r.status === 401 && r.data.error === 'CODE_EXPIRED', JSON.stringify(r.data));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL GOOGLE-SIGNIN-DISABLED CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
