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
//
// Phase 2, Step 4 (28 Dec 2026) — spatial search + H3. Same pattern:
//   - offline: h3Cell() returns the known cells for Oran centre
//     (res 7/8/9) and throws on an out-of-range resolution;
//     POI_CATEGORIES is the 17 verified names.
//   - server (DATABASE_URL still unset): the three new endpoints are
//     401 without a session, 403 FORBIDDEN for a non-admin (merchant)
//     session, 400 on bad parameters; nearby-pois and search are 503
//     GEO_UNAVAILABLE for the admin (they need the DB), while /api/geo/h3
//     answers 200 for the admin WITHOUT a database (pure computation).
//
// Phase 2, Step 6 (28 Dec 2026) — courier position history + trail:
//   - offline: sampledPoint() writes the first point, skips <50 m +
//     <60 s, writes >= 50 m or >= 60 s; recordCourierPosition()
//     returns false (never throws) when geo is unset or unreachable.
//   - server (DATABASE_URL still unset): /api/courier/gps still
//     returns 200 (sync skipped, SQLite live pointer updated) and
//     accepts optional accuracy_m; /api/geo/courier-trail is 401
//     without a session, 403 for a non-admin, 503 GEO_UNAVAILABLE
//     for the admin, 400 on bad parameters.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isGeoAvailable, h3Cell, POI_CATEGORIES, isZoneEnforcementOn, sampledPoint, recordCourierPosition } from '../src/geo.js';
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
check('three geo migrations on disk', migrations.length === 3, JSON.stringify(migrations.map((m) => m.name)));
check(
  'migrations are 001 + 002 + 003, in order',
  migrations[0]?.version === 1 && migrations[0]?.name === '001_geo_reference.sql'
    && migrations[1]?.version === 2 && migrations[1]?.name === '002_geo_zones_analytics.sql'
    && migrations[2]?.version === 3 && migrations[2]?.name === '003_geo_buildings_multipolygon.sql',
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
const sql003 = migrations[2]?.sql || '';
check('migration 003 widens geo_buildings.geom to MultiPolygon', sql003.includes('GEOMETRY(MultiPolygon, 4326)') && sql003.includes('USING ST_Multi(geom)'));
check('migration 003 repairs invalid rings with ST_MakeValid', sql003.includes('ST_MakeValid(geom)') && sql003.includes('WHERE NOT ST_IsValid(geom)'));
const sql002 = migrations[1]?.sql || '';
for (const t of ['delivery_zones', 'zone_audit', 'courier_positions', 'demand_hourly']) {
  check(`migration 002 creates ${t}`, sql002.includes(`CREATE TABLE IF NOT EXISTS ${t}`));
}
check('migrations live in migrations/geo', GEO_MIGRATIONS_DIR.endsWith(path.join('migrations', 'geo')));

// ---- Step 4 offline checks: H3 cells + POI categories (no database) ----
check('POI_CATEGORIES is the 17 verified names', POI_CATEGORIES.length === 17 && POI_CATEGORIES.includes('mosque') && POI_CATEGORIES.includes('restaurant') && POI_CATEGORIES[0] === 'restaurant' && POI_CATEGORIES[16] === 'attraction', JSON.stringify(POI_CATEGORIES));
check('h3Cell Oran centre res 8', (await h3Cell(35.678, -0.625, 8)) === '8838233341fffff');
check('h3Cell Oran centre res 7', (await h3Cell(35.678, -0.625, 7)) === '873823334ffffff');
check('h3Cell Oran centre res 9', (await h3Cell(35.678, -0.625, 9)) === '89382333413ffff');
let h3Bad = false;
try { await h3Cell(35.678, -0.625, 16); } catch { h3Bad = true; }
check('h3Cell throws on res 16', h3Bad);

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
check('import dry-run buildings SQL repairs rings (ST_MakeValid)', dryOut.includes('ST_MakeValid'));

// ---- Step 5 offline checks: zone flag + boundary files (no database) ----
const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
check('zone enforcement is off by default', isZoneEnforcementOn() === false);
process.env.GEO_ZONE_ENFORCEMENT = '1';
check('zone enforcement turns on with GEO_ZONE_ENFORCEMENT=1', isZoneEnforcementOn() === true);
process.env.GEO_ZONE_ENFORCEMENT = 'true';
check('zone enforcement stays off for GEO_ZONE_ENFORCEMENT=true', isZoneEnforcementOn() === false);
delete process.env.GEO_ZONE_ENFORCEMENT;
check('zone enforcement is off again after the flag is unset', isZoneEnforcementOn() === false);
check('ORAN_BBOX is the true wilaya extent (35.33-35.91, -1.14--0.11)',
  fs.readFileSync(path.join(repoRoot, 'src', 'util.js'), 'utf8')
    .includes('ORAN_BBOX = { latMin: 35.33, latMax: 35.91, lngMin: -1.14, lngMax: -0.11 }'));
const boundaryFiles = {
  communes: JSON.parse(fs.readFileSync(path.join(repoRoot, 'data', 'geo', 'oran-boundaries-communes.json'), 'utf8')),
  neighbourhoods: JSON.parse(fs.readFileSync(path.join(repoRoot, 'data', 'geo', 'oran-neighbourhoods.json'), 'utf8')),
};
check('committed boundary file has 26 communes', boundaryFiles.communes.features?.length === 26);
check('committed boundary file is OSM base 2026-12-28',
  boundaryFiles.communes.src === 'OpenStreetMap via Overpass, OSM base 2026-12-28');
check('committed neighbourhood file has 9 polygons', boundaryFiles.neighbourhoods.features?.length === 9);
check('all committed commune polygons are MultiPolygon',
  boundaryFiles.communes.features.every((f) => f.geometry?.type === 'MultiPolygon'));

// ---- import script dry-run on a synthetic boundaries fixture ----
const boundaryFixtures = {
  boundaries: {
    src: SRC, license: 'ODbL',
    features: [
      { type: 'Feature', properties: { name_en: 'Oran', name_ar: 'وهران', name_fr: 'Oran' }, geometry: { type: 'Polygon', coordinates: [[[-0.63, 35.69], [-0.62, 35.69], [-0.62, 35.70], [-0.63, 35.70], [-0.63, 35.69]]] } },
      { type: 'Feature', properties: { name_en: 'Arzew', name_ar: 'أرزيو', name_fr: 'Arzew' }, geometry: { type: 'Polygon', coordinates: [[[-0.34, 35.85], [-0.33, 35.85], [-0.33, 35.86], [-0.34, 35.86], [-0.34, 35.85]]] } },
    ],
  },
  neighbourhoods: {
    src: SRC, license: 'ODbL',
    features: [
      { type: 'Feature', properties: { name_ar: 'حي الاختبار', name_fr: 'Cité Test', commune: 'Oran' }, geometry: { type: 'Polygon', coordinates: [[[-0.63, 35.69], [-0.625, 35.69], [-0.625, 35.695], [-0.63, 35.695], [-0.63, 35.69]]] } },
    ],
  },
};
const boundaryPaths = {};
for (const [key, data] of Object.entries(boundaryFixtures)) {
  const p = path.join(fixtureDir, `${key}.json`);
  fs.writeFileSync(p, JSON.stringify(data));
  boundaryPaths[key] = p;
}
let dryBoundariesOut = '';
try {
  const r = await execFileAsync('node', [
    importScript, '--dry-run',
    '--boundaries', boundaryPaths.boundaries,
    '--neighbourhoods', boundaryPaths.neighbourhoods,
  ]);
  dryBoundariesOut = r.stdout + r.stderr;
} catch (e) {
  failures++;
  console.error('FAIL  boundaries dry-run exited non-zero:', e?.stdout || e?.message || e);
}
check('boundaries dry-run maps 2 communes', dryBoundariesOut.includes('boundaries: read 2, matched 2, unmatched 0'), dryBoundariesOut.slice(0, 300));
check('neighbourhoods dry-run maps 1 neighbourhood', dryBoundariesOut.includes('neighbourhoods: read 1, matched 1, unmatched 0'));
const importScriptSrc = fs.readFileSync(importScript, 'utf8');
check('import script repairs boundary rings (GEOM_POLYGON)', importScriptSrc.includes('GEOM_POLYGON') && importScriptSrc.includes("UPDATE geo_communes SET geom = ${GEOM_POLYGON('$1')}"));
check('import script fails loudly on invalid boundary geometry', importScriptSrc.includes('invalid boundary features (not imported)'));

// ---- Step 6 offline checks: sampling + fail-open (no server) ----
// Sampling: first point always written; <50 m + <60 s skipped;
// >= 50 m written; >= 60 s written. (1 deg latitude ~= 111.2 km at
// Oran, so 0.00018 deg ~= 20 m and 0.00055 deg ~= 61 m.)
const T0 = Date.now();
check('sampling: first point written', sampledPoint(null, 35.678, -0.625, T0) === true);
const lastHist = { lat: 35.678, lng: -0.625, at: T0 };
check('sampling: same point <60s skipped', sampledPoint(lastHist, 35.678, -0.625, T0 + 1000) === false);
check('sampling: 20 m <60s skipped', sampledPoint(lastHist, 35.67818, -0.625, T0 + 1000) === false);
check('sampling: 61 m <60s written', sampledPoint(lastHist, 35.67855, -0.625, T0 + 1000) === true);
check('sampling: same point >=60s written', sampledPoint(lastHist, 35.678, -0.625, T0 + 60000) === true);
// Fail-open: geo unconfigured -> skipped (false, never throws).
check('sync skipped when DATABASE_URL is unset', (await recordCourierPosition('c_geo', 35.678, -0.625, null)) === false);
// Fail-open: geo configured but unreachable -> false, never throws.
process.env.DATABASE_URL = 'postgres://u:p@127.0.0.1:1/db';
check('sync fail-open when geo pool fails', (await recordCourierPosition('c_geo', 35.678, -0.625, null)) === false);
delete process.env.DATABASE_URL;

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

  // ---- Step 4 server checks: the three new endpoints ----
  // a non-admin (merchant) user, approved by the admin, for the 403s
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Geo Shop', email: 'geo-shop@blancoo.dz', phone: '0550111999', password: 'GeoShop1@',
    trade_name: 'Geo SARL', shop_name: 'Geo', street: 'Rue Test, Akid Lotfi', commune: 'Bir El Djir',
    lat: 35.6969, lng: -0.6331, register_number: '16/00-1234599', specialty: 'fastfood',
  }, { captcha: true });
  check('register merchant for geo role checks', r.status === 200, JSON.stringify(r.data));
  const geoShopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'geo-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${geoShopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'geo-shop@blancoo.dz', 'GeoShop1@');
  await authed('shop');

  // nearby-pois: 401 anon, 403 merchant, 503 admin (no DATABASE_URL), 400s
  r = await req('anon', 'GET', '/api/geo/nearby-pois?lat=35.678&lng=-0.625');
  check('nearby-pois without session is 401', r.status === 401 && r.data.error === 'UNAUTHORIZED', JSON.stringify(r.data));
  r = await req('shop', 'GET', '/api/geo/nearby-pois?lat=35.678&lng=-0.625');
  check('nearby-pois as merchant is 403 FORBIDDEN', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/nearby-pois?lat=35.678&lng=-0.625');
  check('nearby-pois without DATABASE_URL is 503 GEO_UNAVAILABLE', r.status === 503 && r.data.error === 'GEO_UNAVAILABLE', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/nearby-pois?lat=35.678&lng=-0.625&category=nope');
  check('nearby-pois with unknown category is 400', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/nearby-pois?lat=35.678&lng=-0.625&limit=101');
  check('nearby-pois with limit 101 is 400', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/nearby-pois?lat=abc&lng=-0.625');
  check('nearby-pois with bad lat is 400', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));

  // search: 401 anon, 403 merchant, 503 admin (no DATABASE_URL), 400s
  r = await req('anon', 'GET', '/api/geo/search?q=rue');
  check('search without session is 401', r.status === 401 && r.data.error === 'UNAUTHORIZED', JSON.stringify(r.data));
  r = await req('shop', 'GET', '/api/geo/search?q=rue');
  check('search as merchant is 403 FORBIDDEN', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/search?q=rue');
  check('search without DATABASE_URL is 503 GEO_UNAVAILABLE', r.status === 503 && r.data.error === 'GEO_UNAVAILABLE', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/search');
  check('search without q is 400', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/search?q=a');
  check('search with 1-char q is 400', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));

  // h3: 401 anon, 403 merchant, 200 admin — WITHOUT a database
  r = await req('anon', 'GET', '/api/geo/h3?lat=35.678&lng=-0.625&res=8');
  check('h3 without session is 401', r.status === 401 && r.data.error === 'UNAUTHORIZED', JSON.stringify(r.data));
  r = await req('shop', 'GET', '/api/geo/h3?lat=35.678&lng=-0.625&res=8');
  check('h3 as merchant is 403 FORBIDDEN', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/h3?lat=35.678&lng=-0.625&res=8');
  check('h3 answers 200 without DATABASE_URL', r.status === 200 && r.data.cell === '8838233341fffff', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/h3?lat=35.678&lng=-0.625');
  check('h3 defaults to res 8', r.status === 200 && r.data.res === 8 && r.data.cell === '8838233341fffff', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/h3?lat=35.678&lng=-0.625&res=16');
  check('h3 with res 16 is 400', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));

  // ---- Step 5 server checks: zone endpoints + order eligibility (no live DB) ----
  // GET /api/geo/zones: 401 anon, 403 merchant, 503 admin (GEO_UNAVAILABLE).
  r = await req('anon', 'GET', '/api/geo/zones');
  check('zones list anon -> 401', r.status === 401);
  r = await req('shop', 'GET', '/api/geo/zones');
  check('zones list merchant -> 403', r.status === 403);
  r = await req('admin', 'GET', '/api/geo/zones');
  check('zones list admin without DATABASE_URL -> 503 GEO_UNAVAILABLE', r.status === 503 && r.data.error === 'GEO_UNAVAILABLE', JSON.stringify(r.data));

  // POST /api/geo/zones: 401 anon, 403 merchant, 400 admin (no name / bad geom), 503 admin (valid body, no DB).
  const zoneBody = { name_fr: 'Zone Test', geom: { type: 'Polygon', coordinates: [[[-0.63, 35.69], [-0.62, 35.69], [-0.62, 35.70], [-0.63, 35.70], [-0.63, 35.69]]] } };
  r = await req('anon', 'POST', '/api/geo/zones', zoneBody);
  check('zone create anon -> 401', r.status === 401);
  r = await req('shop', 'POST', '/api/geo/zones', zoneBody);
  check('zone create merchant -> 403', r.status === 403);
  r = await req('admin', 'POST', '/api/geo/zones', { geom: zoneBody.geom });
  check('zone create without a name -> 400', r.status === 400, JSON.stringify(r.data));
  r = await req('admin', 'POST', '/api/geo/zones', { name_fr: 'X', geom: { type: 'Point', coordinates: [-0.63, 35.69] } });
  check('zone create with a Point geometry -> 400', r.status === 400, JSON.stringify(r.data));
  r = await req('admin', 'POST', '/api/geo/zones', { name_fr: 'X', geom: { type: 'Polygon', coordinates: [[[-0.63, 35.69], [-0.62, 35.69], [-0.63, 35.69]]] } });
  check('zone create with a 3-point ring -> 400', r.status === 400, JSON.stringify(r.data));
  r = await req('admin', 'POST', '/api/geo/zones', zoneBody);
  check('zone create admin without DATABASE_URL -> 503 GEO_UNAVAILABLE', r.status === 503 && r.data.error === 'GEO_UNAVAILABLE', JSON.stringify(r.data));

  // PATCH / DELETE / dry-run: 401 anon, 403 merchant, 503 admin (no DB); bad geometry -> 400 before the DB check.
  r = await req('anon', 'PATCH', '/api/geo/zones/1', { name_fr: 'Y' });
  check('zone patch anon -> 401', r.status === 401);
  r = await req('shop', 'PATCH', '/api/geo/zones/1', { name_fr: 'Y' });
  check('zone patch merchant -> 403', r.status === 403);
  r = await req('admin', 'PATCH', '/api/geo/zones/1', { geom: { type: 'Point', coordinates: [-0.63, 35.69] } });
  check('zone patch with a Point geometry -> 400', r.status === 400, JSON.stringify(r.data));
  r = await req('admin', 'PATCH', '/api/geo/zones/1', { name_fr: 'Y' });
  check('zone patch admin without DATABASE_URL -> 503 GEO_UNAVAILABLE', r.status === 503 && r.data.error === 'GEO_UNAVAILABLE', JSON.stringify(r.data));
  r = await req('anon', 'DELETE', '/api/geo/zones/1');
  check('zone delete anon -> 401', r.status === 401);
  r = await req('shop', 'DELETE', '/api/geo/zones/1');
  check('zone delete merchant -> 403', r.status === 403);
  r = await req('admin', 'DELETE', '/api/geo/zones/1');
  check('zone delete admin without DATABASE_URL -> 503 GEO_UNAVAILABLE', r.status === 503 && r.data.error === 'GEO_UNAVAILABLE', JSON.stringify(r.data));
  r = await req('anon', 'GET', '/api/geo/zones/1/test?lat=35.678&lng=-0.625');
  check('zone dry-run anon -> 401', r.status === 401);
  r = await req('shop', 'GET', '/api/geo/zones/1/test?lat=35.678&lng=-0.625');
  check('zone dry-run merchant -> 403', r.status === 403);
  r = await req('admin', 'GET', '/api/geo/zones/1/test?lat=99&lng=-0.625');
  check('zone dry-run bad lat -> 400', r.status === 400, JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/zones/1/test?lat=35.678&lng=-0.625');
  check('zone dry-run admin without DATABASE_URL -> 503 GEO_UNAVAILABLE', r.status === 503 && r.data.error === 'GEO_UNAVAILABLE', JSON.stringify(r.data));

  // ---- Step 5 order checks: flag off (no geo call, behaviour unchanged) + flag on (fail-open, no DB) ----
  const orderBody = { customer_name: 'Geo Customer', customer_phone: '0661234567', customer_address: 'Rue Test', customer_commune: 'Oran', customer_lat: 35.678, customer_lng: -0.625, food_amount: 1000 };
  r = await req('shop', 'POST', '/api/orders', orderBody);
  check('order create with the flag off -> 200 (geo not consulted)', r.status === 200, JSON.stringify(r.data));
  process.env.GEO_ZONE_ENFORCEMENT = '1';
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234568' });
  check('order create with the flag on and no geo DB -> 200 (fail-open)', r.status === 200, JSON.stringify(r.data));
  delete process.env.GEO_ZONE_ENFORCEMENT;
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234569', customer_lat: 35.40, customer_lng: -0.625 });
  check('order create south of the old box (35.40) with the flag off -> 200 (widened bbox accepts it)', r.status === 200, JSON.stringify(r.data));

// ---- Step 6 server checks: GPS sync (fail-open) + trail ----
  // Courier created directly in the DB: /api/register for a courier
  // needs 9 document images, while the GPS handler only needs an
  // approved courier row. users.status must be 'active' to log in.
  // hashPassword is imported dynamically here (NOT at the top of the
  // file): util.js freezes config.port at import time, and a static
  // import would run before this file sets process.env.PORT.
  const { hashPassword } = await import('../src/util.js');
  {
    const wdb = new DatabaseSync(DB);
    wdb.exec('PRAGMA busy_timeout = 5000');
    wdb.prepare(`INSERT INTO users (id, role, email, name, phone, password_hash, status, created_at)
      VALUES ('u_geo_cour','courier','geo-cour@blancoo.dz','Geo Courier','+213500000099',?, 'active',?)`)
      .run(hashPassword('GeoCour1@'), Date.now());
    wdb.prepare(`INSERT INTO couriers (id, user_id, name, phone, vehicle, status, online, created_at)
      VALUES ('c_geo','u_geo_cour','Geo Courier','+213500000099','motorbike','approved',1,?)`).run(Date.now());
    wdb.close();
  }
  await loginAs('courier', 'geo-cour@blancoo.dz', 'GeoCour1@');
  await authed('courier');

  // GPS endpoint still returns 200 with DATABASE_URL unset (sync
  // skipped entirely); accuracy_m is optional and backwards compatible.
  r = await req('courier', 'POST', '/api/courier/gps', { lat: 35.678, lng: -0.625 });
  check('GPS endpoint returns 200 with DATABASE_URL unset', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
  r = await req('courier', 'POST', '/api/courier/gps', { lat: 35.679, lng: -0.624, accuracy_m: 12 });
  check('GPS endpoint accepts optional accuracy_m', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
  r = await req('courier', 'POST', '/api/courier/gps', { lat: 36.5, lng: -0.625 });
  check('GPS outside Oran still 400', r.status === 400 && r.data?.error === 'GPS_OUT_OF_ORAN', JSON.stringify(r.data));
  // The sync is skipped with DATABASE_URL unset, but the SQLite live
  // pointer (the source of truth) is still updated by the handler.
  {
    const rdb = new DatabaseSync(DB, { readOnly: true });
    const row = rdb.prepare('SELECT last_lat, last_lng FROM couriers WHERE id=?').get('c_geo');
    rdb.close();
    check('GPS updates SQLite live pointer', row && Math.abs(row.last_lat - 35.679) < 1e-9 && Math.abs(row.last_lng - (-0.624)) < 1e-9, JSON.stringify(row));
  }

  // courier-trail: 401 anon, 403 merchant, 503 admin (no DATABASE_URL), 400s
  r = await req('anon', 'GET', '/api/geo/courier-trail?courier_id=c_geo');
  check('courier-trail without session is 401', r.status === 401 && r.data?.error === 'UNAUTHORIZED', JSON.stringify(r.data));
  r = await req('shop', 'GET', '/api/geo/courier-trail?courier_id=c_geo');
  check('courier-trail as merchant is 403 FORBIDDEN', r.status === 403 && r.data?.error === 'FORBIDDEN', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/courier-trail?courier_id=c_geo');
  check('courier-trail without DATABASE_URL is 503 GEO_UNAVAILABLE', r.status === 503 && r.data?.error === 'GEO_UNAVAILABLE', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/courier-trail');
  check('courier-trail without courier_id is 400', r.status === 400 && r.data?.error === 'INVALID_INPUT', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/courier-trail?courier_id=c_geo&limit=1001');
  check('courier-trail with limit 1001 is 400', r.status === 400 && r.data?.error === 'INVALID_INPUT', JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/geo/courier-trail?courier_id=c_geo&from=not-a-date');
  check('courier-trail with bad from is 400', r.status === 400 && r.data?.error === 'INVALID_INPUT', JSON.stringify(r.data));

  // the geo route did not break any other route
  r = await req('admin', 'GET', '/api/admin/stats');
  check('admin stats still work alongside geo routes', r.status === 200, JSON.stringify(r.data));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL GEO FOUNDATION TESTS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
