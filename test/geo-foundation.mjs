// Phase 2, Step 3 — PostGIS foundation test (28 Dec 2026).
//
// Boots the real server against a throwaway SQLite DB with
// DATABASE_URL UNSET and checks the geo fail-closed behaviour:
//   - /api/health still 200 (geo never breaks boot)
//   - /api/geo/containment without a session is 401
//   - with a session but no DATABASE_URL it is 503 GEO_UNAVAILABLE
//   - bad lat/lng is 400, unknown /api/geo/* path is 404
// Plus offline checks that need no database at all:
//   - isGeoAvailable() is false when DATABASE_URL is unset
//   - listMigrations() finds 001 + 002, in order, with rollback notes
//   - scripts/import-geo.mjs --dry-run maps a synthetic baked-format
//     fixture to the expected per-table counts
// Live-DB checks (migrations + import + containment against Neon)
// are NOT in this file: they need DATABASE_URL and are a manual
// pre-merge step (see the PR description).
// Run: npm test   (or: node test/geo-foundation.mjs)

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isGeoAvailable } from '../src/geo.js';
import { listMigrations, GEO_MIGRATIONS_DIR } from '../src/geo-migrate.js';

const execFileAsync = promisify(execFile);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-geo-test-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3458;

delete process.env.DATABASE_URL;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-for-geo-test-only';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';

// clean dev outbox so 2FA codes are unambiguous
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// tiny cookie jar (same shape as test/smoke.mjs)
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

// Brute-force a CAPTCHA answer from its salted hash (same as smoke.mjs).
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

// ---- offline checks (no database, no server) ----
check('geo unavailable when DATABASE_URL is unset', isGeoAvailable() === false);
const migrations = listMigrations();
check('two geo migrations on disk', migrations.length === 2, JSON.stringify(migrations.map((m) => m.name)));
check(
  'migrations are 001_geo_reference + 002_geo_zones_analytics, in order',
  migrations[0]?.version === 1 && migrations[0]?.name === '001_geo_reference.sql'
    && migrations[1]?.version === 2 && migrations[1]?.name === '002_geo_zones_analytics.sql',
);
for (const m of migrations) {
  check(`migration ${m.name} carries a rollback note`, /Rollback/i.test(m.sql));
}
const sql001 = migrations[0]?.sql || '';
for (const t of ['geo_buildings', 'geo_streets', 'geo_pois', 'geo_entrances', 'geo_communes', 'geo_neighbourhoods']) {
  check(`migration 001 creates ${t}`, sql001.includes(`CREATE TABLE IF NOT EXISTS ${t}`));
}
check('migration 001 enables PostGIS', sql001.includes('CREATE EXTENSION IF NOT EXISTS postgis'));
check('migration 001 uses GiST indexes', (sql001.match(/USING GIST/g) || []).length >= 6);
const sql002 = migrations[1]?.sql || '';
for (const t of ['delivery_zones', 'zone_audit', 'courier_positions', 'demand_hourly']) {
  check(`migration 002 creates ${t}`, sql002.includes(`CREATE TABLE IF NOT EXISTS ${t}`));
}
check('migrations live in migrations/geo', GEO_MIGRATIONS_DIR.endsWith(path.join('migrations', 'geo')));

// ---- import script dry-run on a synthetic baked-format fixture ----
const fixtureDir = path.join(TMP, 'fixtures');
fs.mkdirSync(fixtureDir, { recursive: true });
const SRC = 'OpenStreetMap via Overpass, OSM base 2026-12-28';
const fixtures = {
  buildings: {
    src: SRC, license: 'ODbL', counts: { 0: 1, 3: 1 },
    features: [
      [0, [[-0.63, 35.69], [-0.62, 35.69], [-0.62, 35.70], [-0.63, 35.70], [-0.63, 35.69]], 2],
      [3, [[-0.64, 35.69], [-0.63, 35.69], [-0.63, 35.70], [-0.64, 35.70]]],
    ],
  },
  roads: {
    src: SRC, license: 'ODbL', counts: { 0: 1, 2: 1 },
    features: [
      [0, 'شارع الاختبار', 'Rue Test', [[-0.63, 35.69], [-0.62, 35.69]], 1],
      [2, null, null, [[-0.63, 35.69], [-0.63, 35.70]]],
    ],
  },
  pois: {
    src: SRC, license: 'ODbL', counts: { restaurant: 1, mosque: 1 }, categories: ['restaurant', 'cafe', 'bakery', 'grocery', 'pharmacy', 'clothing', 'fuel', 'hotel', 'healthcare', 'education', 'mosque', 'market', 'park', 'square', 'shop_other', 'service', 'attraction'],
    features: [
      [0, 'مطعم', 'Restaurant', -0.63, 35.69, 'n123'],
      [10, null, null, -0.62, 35.70, 'n456'],
    ],
  },
  entrances: {
    src: SRC, license: 'ODbL',
    features: [[null, null, -0.63, 35.69, 'n789', 1]],
  },
  addresses: {
    source: SRC,
    communes: [['وهران', 'Oran'], ['أرزيو', 'Arzew']],
  },
};
const fixturePaths = {};
for (const [key, data] of Object.entries(fixtures)) {
  const p = path.join(fixtureDir, `${key}.json`);
  fs.writeFileSync(p, JSON.stringify(data));
  fixturePaths[key] = p;
}
const importScript = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'import-geo.mjs');
let dryOut = '';
try {
  const r = await execFileAsync('node', [
    importScript, '--dry-run',
    '--buildings', fixturePaths.buildings,
    '--roads', fixturePaths.roads,
    '--pois', fixturePaths.pois,
    '--entrances', fixturePaths.entrances,
    '--addresses', fixturePaths.addresses,
  ]);
  dryOut = r.stdout + r.stderr;
} catch (e) {
  failures++;
  console.error('FAIL  import dry-run exited non-zero:', e?.stdout || e?.message || e);
}
check('import dry-run maps 2 buildings', dryOut.includes('buildings: read 2, valid 2, skipped 0'), dryOut.slice(0, 300));
check('import dry-run maps 2 roads', dryOut.includes('roads: read 2, valid 2, skipped 0'));
check('import dry-run maps 2 pois', dryOut.includes('pois: read 2, valid 2, skipped 0'));
check('import dry-run maps 1 entrance', dryOut.includes('entrances: read 1, valid 1, skipped 0'));
check('import dry-run matches 2 communes', dryOut.includes('communes: read 2, matched 2, unmatched 0'));
check('import dry-run prints generated SQL', dryOut.includes('INSERT INTO geo_buildings'));

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  let r = await req('anon', 'GET', '/api/health');
  check('health (geo unset)', r.status === 200 && r.data.ok);

  // containment without a session is 401 — same as every other authed route
  r = await req('anon', 'GET', '/api/geo/containment?lat=35.69&lng=-0.63');
  check('containment without session is 401', r.status === 401 && r.data.error === 'UNAUTHORIZED', JSON.stringify(r.data));

  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');

  // with a session but no DATABASE_URL: 503 GEO_UNAVAILABLE (fail closed)
  r = await req('admin', 'GET', '/api/geo/containment?lat=35.69&lng=-0.63');
  check('containment without DATABASE_URL is 503 GEO_UNAVAILABLE', r.status === 503 && r.data.error === 'GEO_UNAVAILABLE', JSON.stringify(r.data));

  // bad coordinates are 400, checked before the geo lookup
  r = await req('admin', 'GET', '/api/geo/containment?lat=abc&lng=-0.63');
  check('containment with bad lat is 400', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/containment?lat=35.69');
  check('containment with missing lng is 400', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));

  // unknown geo path is 404
  r = await req('admin', 'GET', '/api/geo/unknown');
  check('unknown geo endpoint is 404', r.status === 404 && r.data.error === 'NOT_FOUND', JSON.stringify(r.data));

  // the geo route did not break any other route
  r = await req('admin', 'GET', '/api/admin/stats');
  check('admin stats still work alongside geo routes', r.status === 200, JSON.stringify(r.data));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL GEO FOUNDATION TESTS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
