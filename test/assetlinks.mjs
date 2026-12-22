// Blancoo App Links (note #34, 22 Dec 2026) — GET /.well-known/
// assetlinks.json serves the Android App Links statement for the Admin
// app (package xyz.blancoo.admin) so the Google sign-in return lands
// back inside the app instead of the browser. No code change: server.js
// serveStatic() already serves any file under public/ as .json.
// Full flow against a throwaway DB on a random port (same pattern as
// test/privacy-page.mjs). Run: npm test. Exits non-zero on the first
// failure.
//   GET  /.well-known/assetlinks.json → 200 application/json, one entry:
//        relation delegate_permission/common.handle_all_urls,
//        namespace android_app, package xyz.blancoo.admin, the debug
//        signing fingerprint shared by all three APKs.
//   GET  /api/health                 → 200 {ok} — /api still works.
//   GET  /                           → 200, admin SPA still served.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-assetlinks-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3472;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-assetlinks-9f2c4e7a1b5d0a3f6c8e2b4d7a9c';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';

const BASE = `http://localhost:${PORT}`;
const FINGERPRINT = 'D7:D1:CC:D2:6E:3D:8A:8C:54:71:54:9B:4E:32:64:5D:71:D6:3D:6A:B3:E1:F6:C8:EC:EF:BC:09:1F:7F:2A:FA';
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 1. /api/health still works.
  let res = await fetch(BASE + '/api/health');
  let data = await res.json().catch(() => ({}));
  check('health', res.status === 200 && data.ok === true, `status=${res.status}`);

  // 2. /.well-known/assetlinks.json → 200 application/json, Admin entry.
  res = await fetch(BASE + '/.well-known/assetlinks.json');
  const body = await res.text();
  check('GET /.well-known/assetlinks.json → 200', res.status === 200, `status=${res.status}`);
  check('assetlinks content-type is application/json', (res.headers.get('content-type') || '').includes('application/json'), res.headers.get('content-type'));
  let links = null;
  try { links = JSON.parse(body); } catch { /* checked below */ }
  check('assetlinks parses as JSON array with one entry', Array.isArray(links) && links.length === 1, body.slice(0, 120));
  const entry = links?.[0];
  check('assetlinks relation is handle_all_urls', entry?.relation?.includes('delegate_permission/common.handle_all_urls'), JSON.stringify(entry?.relation));
  check('assetlinks namespace is android_app', entry?.target?.namespace === 'android_app', JSON.stringify(entry?.target));
  check('assetlinks package is xyz.blancoo.admin', entry?.target?.package_name === 'xyz.blancoo.admin', JSON.stringify(entry?.target));
  check('assetlinks fingerprint matches the APK debug key', entry?.target?.sha256_cert_fingerprints?.includes(FINGERPRINT), JSON.stringify(entry?.target?.sha256_cert_fingerprints));
  check('assetlinks body matches the file on disk', body === fs.readFileSync('./public/.well-known/assetlinks.json', 'utf8'), `live=${body.length} file=${fs.readFileSync('./public/.well-known/assetlinks.json', 'utf8').length}`);
  check('assetlinks does NOT claim the Railway host', !body.includes('blancoo-production.up.railway.app'));

  // 3. Admin SPA still served at /.
  res = await fetch(BASE + '/');
  const index = await res.text();
  check('GET / → 200 admin SPA', res.status === 200 && index.includes('<title>Blancoo — Oran</title>'), `status=${res.status}`);

  // 4. Test script wiring.
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends assetlinks',
    pkg.scripts.test.includes('node test/assetlinks.mjs'));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL ASSETLINKS CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
