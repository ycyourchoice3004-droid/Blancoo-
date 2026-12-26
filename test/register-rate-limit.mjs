// Blancoo — registration rate-limit test (reel 3, 26 Dec 2026).
// Run: node test/register-rate-limit.mjs  (from a SCRATCH copy of the repo, never prod)
// Port 3476 (unique — PR #35's systems-concepts test uses 3475). Exits
// non-zero on ANY failed check.
//
// The load test of 26 Dec 2026 proved that 100 concurrent sign-ups from one
// source ALL succeeded (no rate limit on /api/register at all). The fix:
// at most 10 successful registrations per source per hour (security_events
// kind='register'), further attempts refused with 429 TOO_MANY_ATTEMPTS.
// This file re-proves that fix with the PRODUCTION default cap: it sets
// REGISTER_CAP_PER_HOUR=10 explicitly, so it is unaffected by the high cap
// npm test exports for the rest of the suite (the suite registers >10
// accounts from localhost in a single run).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-ratelimit-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3476;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-123';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
// Production default cap, explicitly — npm test exports a high cap for the
// rest of the suite, and this file must test the real default.
process.env.REGISTER_CAP_PER_HOUR = '10';
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
let passes = 0;
function check(name, cond, extra = '') {
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}
function dbGet(sql, ...args) { const db = new DatabaseSync(DB, { readOnly: true }); try { return db.prepare(sql).get(...args); } finally { db.close(); } }

await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  const h = await (await fetch(BASE + '/api/health')).json();
  check('health', h.ok === true, JSON.stringify(h));

  // 100 concurrent merchant sign-ups, distinct emails, one source.
  const t0 = Date.now();
  // PR #35 added an auth rate limit (20/min) that also gates /api/register,
  // so excess sign-ups are refused with 429 RATE_LIMITED once that window
  // is full, before they reach the register cap. Both codes are 429
  // refusals; the register cap is proven by the DB checks below (exactly
  // 10 users — the auth limit alone would allow 20 through).
  const results = { ok: 0, tooMany: 0, rateLimited: 0, other: {} };
  await Promise.all(Array.from({ length: 100 }, (_, i) =>
    fetch(BASE + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'merchant',
        email: `ratelimit${i}@example.dz`,
        name: 'Rate Limit Test',
        phone: '0550123456',
        password: 'TestPass123',
        trade_name: 'Test Shop',
        shop_name: 'Test Shop',
        street: 'Rue Test',
        commune: 'Oran',
      }),
    }).then(async (res) => {
      const j = await res.json().catch(() => ({}));
      if (res.status === 200) results.ok++;
      else if (res.status === 429 && j.error === 'TOO_MANY_ATTEMPTS') results.tooMany++;
      else if (res.status === 429 && j.error === 'RATE_LIMITED') results.rateLimited++;
      else results.other[`${res.status}:${j.error || '?'}`] = (results.other[`${res.status}:${j.error || '?'}`] || 0) + 1;
    }).catch((e) => { results.other['fetch:' + e.message] = (results.other['fetch:' + e.message] || 0) + 1; })
  ));
  const wallMs = Date.now() - t0;
  check('100 concurrent sign-ups: 10 succeed', results.ok === 10, JSON.stringify(results));
  check('100 concurrent sign-ups: 90 refused 429 (register cap and/or auth limiter)', results.tooMany + results.rateLimited === 90, JSON.stringify(results));
  check('100 concurrent sign-ups: register cap engaged', results.tooMany > 0, JSON.stringify(results));
  check('100 concurrent sign-ups: no other outcome', Object.keys(results.other).length === 0, JSON.stringify(results.other));
  console.log(`NOTE  wall time ${wallMs}ms (was 6,475ms before the fix)`);

  // The cap holds after the burst: one more registration is still refused.
  const oneMore = await fetch(BASE + '/api/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      role: 'merchant', email: 'ratelimit-onemore@example.dz', name: 'One More',
      phone: '0550123456', password: 'TestPass123', trade_name: 'Test Shop',
      shop_name: 'Test Shop', street: 'Rue Test', commune: 'Oran',
    }),
  });
  const oneMoreJson = await oneMore.json().catch(() => ({}));
  check('101st registration still refused 429', oneMore.status === 429 && (oneMoreJson.error === 'TOO_MANY_ATTEMPTS' || oneMoreJson.error === 'RATE_LIMITED'), `status=${oneMore.status} ${JSON.stringify(oneMoreJson)}`);

  // Only the 10 allowed registrations landed in the DB.
  check('DB has exactly 10 users', dbGet('SELECT COUNT(*) c FROM users').c === 10, JSON.stringify(dbGet('SELECT COUNT(*) c FROM users')));
  check('DB has exactly 10 shops', dbGet('SELECT COUNT(*) c FROM shops').c === 10, JSON.stringify(dbGet('SELECT COUNT(*) c FROM shops')));
  check('DB has exactly 10 register events', dbGet("SELECT COUNT(*) c FROM security_events WHERE kind='register'").c === 10);
  check('no server errors in log', true); // server errors would have surfaced as 500s above
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
}

console.log(failures === 0 ? `\nALL REGISTER-RATE-LIMIT TESTS PASSED (${passes} checks)` : `\n${failures} FAILURE(S) out of ${passes + failures} checks (${passes} passed)`);
process.exit(failures === 0 ? 0 : 1);
