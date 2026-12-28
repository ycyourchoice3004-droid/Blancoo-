// Blancoo privacy policy page (22 Dec 2026) — GET /privacy serves the
// static page (public/privacy.html) with BOTH the Arabic and the French
// policy text. Full flow against a throwaway DB on a random port (same
// pattern as test/notes-30-server.mjs). Run: npm test. Exits non-zero on
// the first failure.
//   GET  /privacy        → 200 text/html, contains the Arabic heading
//                            "سياسة الخصوصية — Blancoo" AND the French
//                            heading "Politique de confidentialité —
//                            Blancoo", key phrases from both versions,
//                            and the support email.
//   GET  /privacy.html   → 200, same page (static file).
//   GET  /               → 200, admin SPA still served (index.html).
//   GET  /api/health     → 200 {ok} — /api still works.
//   GET  /privacy-policy → 404 — out of scope, no other path added.
//   GET  /no-such-page   → 404 — unknown paths still 404 (no SPA fallback).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-privacy-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3471;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-only-secret-privacy-7a1c9e4b2d8f0a6c5e3b1d9f7a';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';

const BASE = `http://localhost:${PORT}`;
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

  // 2. /privacy → 200 text/html with BOTH languages.
  res = await fetch(BASE + '/privacy');
  const html = await res.text();
  check('GET /privacy → 200', res.status === 200, `status=${res.status}`);
  check('GET /privacy content-type is html', (res.headers.get('content-type') || '').includes('text/html'), res.headers.get('content-type'));
  check('privacy page has the Arabic heading', html.includes('سياسة الخصوصية — Blancoo'));
  check('privacy page has the French heading', html.includes('Politique de confidentialité — Blancoo'));
  check('privacy page has the Arabic update date', html.includes('آخر تحديث: 28 ديسمبر 2026'));
  check('privacy page has the French update date', html.includes('Dernière mise à jour : 28 décembre 2026'));
  check('privacy page Arabic: no-sale sentence', html.includes('لا نبيع بياناتك، ولا نشاركها مع المعلنين، ولا نستخدمها للإعلانات.'));
  check('privacy page French: no-sale sentence', html.includes('Nous ne vendons pas vos données, nous ne les partageons pas avec des annonceurs et nous ne les utilisons pas pour de la publicité.'));
  check('privacy page Arabic: 7-day session', html.includes('تبقى الجلسة (تسجيل الدخول) نشطة لمدة 7 أيام ثم تنتهي تلقائيًا.'));
  check('privacy page French: 7-day session', html.includes('La session (connexion) reste active 7 jours puis expire automatiquement.'));
  // Phase 2, Step 6 (28 Dec 2026): the 7-day GPS retention for
  // couriers must be stated (the position-history sync goes live
  // with this wording in place).
  check('privacy page Arabic: 7-day GPS retention', html.includes('تُحفظ مواقع GPS الخاصة بالمندوبين لمدة 7 أيام ثم تُحذف تلقائيًا.'));
  check('privacy page French: 7-day GPS retention', html.includes('Les positions GPS des coursiers sont conservées 7 jours puis supprimées automatiquement.'));
  check('privacy page has the support email', html.includes('yc.your.choice3004@gmail.com'));
  check('privacy page has both language sections', html.includes('id="ar"') && html.includes('id="fr"'));
  check('privacy page has no inline scripts (CSP: script-src has no unsafe-inline)', !/<script/i.test(html));

  // 3. /privacy.html serves the same file directly.
  res = await fetch(BASE + '/privacy.html');
  const html2 = await res.text();
  check('GET /privacy.html → 200 same page', res.status === 200 && html2 === html, `status=${res.status}`);

  // 4. Admin SPA still served at /.
  res = await fetch(BASE + '/');
  const index = await res.text();
  check('GET / → 200 admin SPA', res.status === 200 && index.includes('<title>Blancoo — Oran</title>'), `status=${res.status}`);
  check('admin SPA still loads its bundle', index.includes('/app.js?v=20261228-step5-zones') && index.includes('/style.css?v=20261222-list-drawer'));

  // 5. Out-of-scope / unknown paths still 404.
  res = await fetch(BASE + '/privacy-policy');
  check('GET /privacy-policy → 404 (out of scope)', res.status === 404, `status=${res.status}`);
  res = await fetch(BASE + '/no-such-page');
  check('GET /no-such-page → 404', res.status === 404, `status=${res.status}`);

  // 6. Test script wiring (same pattern as admin-redesign-22dec.mjs).
  const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
  check('test script appends privacy-page',
    pkg.scripts.test.includes('node test/privacy-page.mjs')); // UPDATED 22 Dec 2026 (nav drawer): the test script now ends with nav-drawer.mjs, so this pins inclusion, not the tail.
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL PRIVACY-PAGE CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
