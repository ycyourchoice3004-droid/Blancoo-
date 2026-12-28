// Phase 2, Step 3 — PostGIS access (28 Dec 2026).
//
// Postgres (Neon, free tier) is the geospatial sidecar: it owns
// REFERENCE geography (buildings, streets, POIs, entrances, commune /
// neighbourhood boundaries, delivery zones) and DERIVED analytics
// (H3 demand aggregates). SQLite keeps owning ALL live operational
// state (users, shops, couriers, orders, sessions, settlements).
// There is exactly one source of truth per domain — never two.
//
// Boot safety: the server MUST boot and serve exactly as before when
// DATABASE_URL is unset — geo features are simply unavailable
// (isGeoAvailable() === false, /api/geo/* answers 503
// GEO_UNAVAILABLE). The `pg` package is therefore imported LAZILY
// (dynamic import inside getGeoPool, only when a URL is configured),
// so a checkout without `npm install` still boots.
//
// The connection string comes from process.env.DATABASE_URL only
// (Railway variable in production; .env locally). It is read LAZILY
// (on first use, after loadEnv() has run) and never printed, logged
// or stored anywhere else. Neon URLs carry sslmode=require; the pool
// relies on that (pg honours sslmode from the connection string).
// No pgRouting: routing stays OSRM (see src/api.js /api/admin/route).

import { createHash } from 'node:crypto';

let pool = null; // pg Pool, once created

function databaseUrl() {
  return process.env.DATABASE_URL || '';
}

export function isGeoAvailable() {
  return Boolean(databaseUrl());
}

// Lazy pool: created on first use, only when DATABASE_URL is set.
// Returns null when geo is not configured (callers answer 503).
// Throws when the driver is missing or the first connect fails —
// the API handler converts that to 503 GEO_ERROR.
export async function getGeoPool() {
  if (!databaseUrl()) return null;
  if (pool) return pool;
  let pg;
  try {
    pg = (await import('pg')).default;
  } catch (e) {
    throw new Error('GEO_DRIVER_MISSING: pg package is not installed (run npm install)');
  }
  const created = new pg.Pool({
    connectionString: databaseUrl(),
    max: 5, // Neon free tier: keep the connection count small
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  // An idle-client error without a listener crashes the process
  // (node-postgres throws). Log it, drop the pool so the next call
  // rebuilds it — a dead pool must never take the server down.
  created.on('error', (err) => {
    console.error('[geo] pool error, dropping pool:', err?.message || err);
    pool = null;
  });
  // Verify the pool can actually connect before handing it out: a
  // bad URL must fail fast here, not halfway through a request.
  try {
    const client = await created.connect();
    try {
      await client.query('SELECT 1');
    } finally {
      client.release();
    }
  } catch (e) {
    await created.end().catch(() => {});
    throw new Error('GEO_CONNECT_FAILED: ' + (e?.message || e));
  }
  pool = created;
  return pool;
}

export async function closeGeoPool() {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end().catch(() => {});
  }
}

// Run one query against the geo database. Throws GEO_UNAVAILABLE
// when geo is not configured (caller answers 503) or the query
// fails (caller answers 503 GEO_ERROR — never leak the error text).
export async function geoQuery(text, params = []) {
  const p = await getGeoPool();
  if (!p) throw new Error('GEO_UNAVAILABLE');
  return p.query(text, params);
}

// Highest applied migration version (0 when the version table does
// not exist yet — i.e. migrations never ran).
export async function getGeoSchemaVersion() {
  try {
    const r = await geoQuery('SELECT MAX(version) AS v FROM geo_schema_version');
    return r.rows[0]?.v ?? 0;
  } catch {
    return 0;
  }
}

// Containment: which commune / neighbourhood / active delivery zones
// contain the point. One round trip; all three lookups are ST_Within
// against geometry columns, the point built with
// ST_SetSRID(ST_MakePoint(lng, lat), 4326) — note the (lng, lat)
// order. Distance work elsewhere in this module must use
// ::geography casts for metre accuracy (ST_DWithin(geom::geography,
// ...)); containment needs no distance and uses plain geometry.
// Returns nulls (not errors) when no boundary is stored yet — Step 3
// seeds names only for communes and no neighbourhood boundaries, so
// both are null until a boundary import lands.
export async function containment(lat, lng) {
  const point = 'ST_SetSRID(ST_MakePoint($2, $1), 4326)';
  const r = await geoQuery(
    `SELECT
       (SELECT json_build_object('name_en', name_en, 'name_ar', name_ar, 'name_fr', name_fr, 'daira', daira)
          FROM geo_communes
         WHERE geom IS NOT NULL AND ST_Within(${point}, geom) LIMIT 1) AS commune,
       (SELECT json_build_object('name_ar', name_ar, 'name_fr', name_fr)
          FROM geo_neighbourhoods
         WHERE geom IS NOT NULL AND ST_Within(${point}, geom) LIMIT 1) AS neighbourhood,
       (SELECT COALESCE(json_agg(json_build_object('id', id, 'name_ar', name_ar, 'name_fr', name_fr, 'rules', rules) ORDER BY id), '[]'::json)
          FROM delivery_zones
         WHERE active AND geom IS NOT NULL AND ST_Within(${point}, geom)) AS zones`,
    [lat, lng],
  );
  const row = r.rows[0] || {};
  return {
    commune: row.commune || null,
    neighbourhood: row.neighbourhood || null,
    zones: row.zones || [],
  };
}

// Phase 2, Step 5 — list delivery zones (28 Dec 2026).
//
// Admin-only list for the zone map preview (5.5) and zone management.
// Geometries are simplified to ~100 m (ST_SimplifyPreserveTopology
// 0.001°) — the full boundaries are ~820 KB and must not be shipped
// to the browser; the preview only needs the shape. ST_AsGeoJSON
// returns the geometry as a JSON object (pg parses json columns).
export async function listZones() {
  const r = await geoQuery(
    `SELECT id, name_ar, name_fr, active, rules,
            ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, 0.001))::json AS geom
       FROM delivery_zones
      ORDER BY name_fr NULLS LAST, name_ar NULLS LAST`,
  );
  return (r.rows || []).map((row) => ({
    id: Number(row.id),
    name_ar: row.name_ar,
    name_fr: row.name_fr,
    active: row.active,
    rules: row.rules || {},
    geom: row.geom || null,
  }));
}

// Phase 2, Step 5 — delivery-zone eligibility (28 Dec 2026).
//
// ST_Covers (boundary-inclusive): a customer exactly on a shared
// commune border is covered by every zone meeting there (the
// quadripoint at (-0.7296348, 35.7080691) is covered by four
// communes), so a border customer is never denied by a metre.
// Containment keeps ST_Within for display; eligibility uses Covers.
// Returns { inside, zones } where zones are the covering ACTIVE
// zones (id + names). When no active zone exists at all the caller
// must NOT deny every order — see the flag-enable rule in
// zoneEnforcementOn() and the fail-open hook in src/api.js.
export async function zoneEligible(lat, lng) {
  const point = 'ST_SetSRID(ST_MakePoint($2, $1), 4326)';
  const r = await geoQuery(
    `SELECT
       (SELECT count(*)::int FROM delivery_zones WHERE active) AS active_count,
       (SELECT COALESCE(json_agg(json_build_object('id', id, 'name_ar', name_ar, 'name_fr', name_fr) ORDER BY id), '[]'::json)
          FROM delivery_zones
         WHERE active AND geom IS NOT NULL AND ST_Covers(geom, ${point})) AS zones`,
    [lat, lng],
  );
  const row = r.rows[0] || {};
  const zones = row.zones || [];
  return { inside: zones.length > 0, zones, activeCount: Number(row.active_count || 0) };
}

// Phase 2, Step 5 — zone-enforcement flag (28 Dec 2026).
//
// Env var GEO_ZONE_ENFORCEMENT, default OFF. Read lazily on every
// call (like DATABASE_URL), so tests can flip it without a restart.
// Only the exact value '1' enables enforcement — any other value
// (including 'true') leaves it off, so a stray variable cannot turn
// on order blocking by accident. The flag is NEVER set by the code;
// it is a Railway variable the admin sets after the "verified before
// flag-on" checklist passes (see the Step 5 PR description).
export function isZoneEnforcementOn() {
  return process.env.GEO_ZONE_ENFORCEMENT === '1';
}

// Phase 2, Step 5 — zone CRUD helpers (28 Dec 2026).
//
// All geometry arrives as a GeoJSON Polygon/MultiPolygon object
// already structurally validated by the API layer (type, rings,
// finite coordinates, point-count cap). The SQL layer re-validates
// what only PostGIS can know: ST_IsValid, area > 0, and intersection
// with the wilaya — a zone entirely outside Oran is rejected.
// ST_Multi normalises Polygon -> MultiPolygon (the column typmod);
// it does NOT repair: an invalid ring is a 400, not a silent fix
// (contrast the OSM import, which repairs known source quirks).
// Every mutation also writes a zone_audit row (see writeZoneAudit);
// the audit trail is never deleted.
function zoneRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name_ar: row.name_ar,
    name_fr: row.name_fr,
    active: row.active,
    rules: row.rules || {},
    created_by: row.created_by,
    geom: row.geom || null,
  };
}

async function validateZoneGeometry(geojsonText) {
  const r = await geoQuery(
    `WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS geom)
     SELECT ST_IsValid(g.geom) AS valid,
            ST_Area(g.geom::geography) AS area_m2,
            EXISTS (SELECT 1 FROM geo_communes c WHERE c.geom IS NOT NULL AND ST_Intersects(c.geom, g.geom)) AS intersects_wilaya
       FROM g`,
    [geojsonText],
  );
  return r.rows[0] || {};
}

export async function writeZoneAudit(zoneId, adminId, action, detail) {
  await geoQuery(
    'INSERT INTO zone_audit (zone_id, admin_id, action, detail) VALUES ($1, $2, $3, $4)',
    [zoneId, adminId, action, JSON.stringify(detail)],
  );
}

export async function getZone(id) {
  const r = await geoQuery(
    `SELECT id, name_ar, name_fr, active, rules, created_by,
            ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, 0.001))::json AS geom
       FROM delivery_zones WHERE id = $1`,
    [id],
  );
  return zoneRow(r.rows[0]);
}

export async function createZone({ nameAr, nameFr, geomGeoJSON, rules, createdBy, adminId }) {
  const geojsonText = JSON.stringify(geomGeoJSON);
  const v = await validateZoneGeometry(geojsonText);
  if (!v.valid) throw new Error('ZONE_GEOM_INVALID');
  if (!(Number(v.area_m2) > 0)) throw new Error('ZONE_GEOM_EMPTY');
  if (!v.intersects_wilaya) throw new Error('ZONE_OUTSIDE_ORAN');
  const r = await geoQuery(
    `INSERT INTO delivery_zones (name_ar, name_fr, geom, active, rules, created_by)
     VALUES ($1, $2, ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($3), 4326)), TRUE, $4::jsonb, $5)
     RETURNING id, name_ar, name_fr, active, rules, created_by,
               ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, 0.001))::json AS geom`,
    [nameAr, nameFr, geojsonText, JSON.stringify(rules || {}), createdBy],
  );
  const zone = zoneRow(r.rows[0]);
  await writeZoneAudit(zone.id, adminId, 'create', { name_fr: nameFr, name_ar: nameAr });
  return zone;
}

export async function updateZone(id, { nameAr, nameFr, active, rules, geomGeoJSON, adminId }) {
  const sets = [];
  const values = [];
  let n = 0;
  const push = (sql, value) => { values.push(value); sets.push(sql.replace('$?', `$${++n}`)); };
  if (nameAr !== undefined) push('name_ar = $?', nameAr);
  if (nameFr !== undefined) push('name_fr = $?', nameFr);
  if (active !== undefined) push('active = $?', active);
  if (rules !== undefined) push('rules = $?::jsonb', JSON.stringify(rules));
  if (geomGeoJSON !== undefined) {
    const geojsonText = JSON.stringify(geomGeoJSON);
    const v = await validateZoneGeometry(geojsonText);
    if (!v.valid) throw new Error('ZONE_GEOM_INVALID');
    if (!(Number(v.area_m2) > 0)) throw new Error('ZONE_GEOM_EMPTY');
    if (!v.intersects_wilaya) throw new Error('ZONE_OUTSIDE_ORAN');
    values.push(geojsonText);
    sets.push(`geom = ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($${++n}), 4326))`);
  }
  if (!sets.length) throw new Error('ZONE_NO_CHANGES');
  values.push(id);
  const r = await geoQuery(
    `UPDATE delivery_zones SET ${sets.join(', ')}, updated_at = now() WHERE id = $${++n}
     RETURNING id, name_ar, name_fr, active, rules, created_by,
               ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, 0.001))::json AS geom`,
    values,
  );
  const zone = zoneRow(r.rows[0]);
  if (!zone) throw new Error('ZONE_NOT_FOUND');
  await writeZoneAudit(zone.id, adminId, 'update', {
    ...(nameAr !== undefined ? { name_ar: nameAr } : {}),
    ...(nameFr !== undefined ? { name_fr: nameFr } : {}),
    ...(active !== undefined ? { active } : {}),
    ...(rules !== undefined ? { rules } : {}),
    ...(geomGeoJSON !== undefined ? { geom: 'updated' } : {}),
  });
  return zone;
}

// DELETE is a soft delete: the zone is deactivated, never
// hard-deleted. Two reasons: zone_audit.zone_id references the zone
// (a hard delete would break the audit trail), and deactivation is
// exactly the operation the admin needs to pause a commune. A
// deactivated zone can be re-activated with PATCH.
export async function deleteZone(id, adminId) {
  const r = await geoQuery(
    `UPDATE delivery_zones SET active = FALSE, updated_at = now() WHERE id = $1
     RETURNING id, name_ar, name_fr, active, rules, created_by,
               ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, 0.001))::json AS geom`,
    [id],
  );
  const zone = zoneRow(r.rows[0]);
  if (!zone) throw new Error('ZONE_NOT_FOUND');
  await writeZoneAudit(zone.id, adminId, 'delete', { deactivated: true });
  return zone;
}

// Phase 2, Step 5 — dry-run for one point (28 Dec 2026).
//
// Simulates the order-create eligibility check WITHOUT creating an
// order: what the admin sees before turning the flag on. The
// decision follows the hook exactly: inside an active zone -> allow;
// no active zones at all -> allow (fail-open: the check cannot deny
// when there is nothing to check against); otherwise deny.
// inside_wilaya / commune are informational (a custom zone may stick
// out past the coastline, so they do not decide anything).
export async function zoneTest(lat, lng, zoneId = null) {
  const c = await containment(lat, lng);
  const e = await zoneEligible(lat, lng);
  let decision;
  let reason;
  if (e.inside) { decision = 'allow'; reason = 'inside-zone'; }
  else if (e.activeCount === 0) { decision = 'allow'; reason = 'no-active-zones'; }
  else { decision = 'deny'; reason = 'outside-delivery-area'; }
  // covers_point is purely geometric (does it cover the point,
  // regardless of active) — the decision above is the eligibility
  // answer, which only counts ACTIVE zones.
  let coversPoint = null;
  if (zoneId !== null && zoneId !== undefined) {
    const r = await geoQuery(
      'SELECT ST_Covers(geom, ST_SetSRID(ST_MakePoint($2, $1), 4326)) AS covers FROM delivery_zones WHERE id = $3',
      [lat, lng, zoneId],
    );
    coversPoint = r.rows[0] ? Boolean(r.rows[0].covers) : null;
  }
  return {
    inside_wilaya: c.commune !== null,
    commune: c.commune,
    neighbourhood: c.neighbourhood,
    zones: e.zones,
    decision,
    reason,
    covers_point: coversPoint,
  };
}
// (buildings, roads): SHA-256 of the canonical JSON of the geometry
// (+ class for roads). Used as the ON CONFLICT target so re-imports
// update instead of duplicating. OSM ids are used wherever the bake
// carries them (POIs, entrances).
export function geomHash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Phase 2, Step 4 — POI categories (28 Dec 2026).
//
// The 17 category names stored in geo_pois.category (verified bake).
// MUST match POI_CATEGORY_NAMES in scripts/import-geo.mjs (same order,
// same names — the import script maps the bake's numeric codes through
// the file header, falling back to that list). The API validates the
// ?category= filter against this list, so an unknown category is a
// 400, not a silent empty result.
export const POI_CATEGORIES = [
  'restaurant', 'cafe', 'bakery', 'grocery', 'pharmacy', 'clothing',
  'fuel', 'hotel', 'healthcare', 'education', 'mosque', 'market',
  'park', 'square', 'shop_other', 'service', 'attraction',
];

// Phase 2, Step 4 — H3 cells (28 Dec 2026).
//
// H3 is computed in Node (h3-js), NOT in Postgres: the audit found
// pg_h3 v4.2.3 available on Neon, but H3 is only an aggregation key
// (Step 7 demand_hourly.h3_cell), not a search mechanism — radius /
// KNN search does not need it, so no DB extension is installed.
// h3-js is imported LAZILY, like pg: a checkout without `npm install`
// still boots, and /api/geo/h3 answers 503 GEO_ERROR instead of
// crashing. Res 8 (~0.7 km²) is the primary resolution; res 7 is the
// overview, res 9 the hotspots. This helper needs NO database at all.
let h3 = null; // h3-js module, once loaded
export async function h3Cell(lat, lng, res) {
  if (!h3) {
    try {
      h3 = await import('h3-js');
    } catch (e) {
      throw new Error('GEO_H3_MISSING: h3-js package is not installed (run npm install)');
    }
  }
  return h3.latLngToCell(lat, lng, res);
}

// Phase 2, Step 4 — nearby POIs (28 Dec 2026).
//
// KNN over geo_pois: ST_DWithin (metre radius, ::geography) filters,
// ORDER BY ST_Distance (metres, ::geography) orders nearest-first.
// NOTE (28 Dec 2026): ordering by geom <-> point (planar degrees)
// was tried first and is WRONG here — degrees and metres order
// differently (a degree of longitude is ~0.81x a degree of latitude
// at Oran), so the page was not nearest-first in the metres the API
// returns. The ::geography distance sorts the ≤220 filtered rows
// (sub-2 ms server-side at 3,632 rows, measured); the GiST index is
// not used by either the cast filter or this sort, which is fine at
// this scale. COUNT(*) OVER() returns the total in the same round trip.
// category is a validated name from POI_CATEGORIES or null (all).
// limit/offset are capped by the caller (hard cap 100).
export async function nearbyPois(lat, lng, radiusM, category, limit, offset) {
  const point = 'ST_SetSRID(ST_MakePoint($2, $1), 4326)';
  const r = await geoQuery(
    `SELECT osm_id, category, name_ar, name_fr,
            ST_X(geom) AS lng, ST_Y(geom) AS lat,
            ST_Distance(geom::geography, ${point}::geography) AS distance_m,
            COUNT(*) OVER() AS total
       FROM geo_pois
      WHERE ST_DWithin(geom::geography, ${point}::geography, $3)
        AND ($4::text IS NULL OR category = $4)
      ORDER BY ST_Distance(geom::geography, ${point}::geography)
      LIMIT $5 OFFSET $6`,
    [lat, lng, radiusM, category, limit, offset],
  );
  const rows = r.rows || [];
  return {
    items: rows.map((row) => ({
      osm_id: row.osm_id,
      category: row.category,
      name_ar: row.name_ar,
      name_fr: row.name_fr,
      lat: Number(row.lat),
      lng: Number(row.lng),
      distance_m: Math.round(Number(row.distance_m)),
    })),
    total: rows.length ? Number(rows[0].total) : 0,
  };
}

// Escape LIKE wildcards in user input: % _ and the escape char itself.
// The query stays parameterized (no injection); escaping only stops a
// search term from acting as a pattern.
function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

// Phase 2, Step 4 — name search over streets + POIs (28 Dec 2026).
//
// ILIKE over name_ar / name_fr (both languages, no language parameter
// needed). Seq scan, measured 28 Dec 2026 on the test DB: 0.97 ms for
// POIs, 1.68 ms for streets (EXPLAIN ANALYZE) — no trigram index is
// added in Step 4 (pg_trgm 1.6 is available if a future measurement
// ever shows the scan itself is slow; the earlier 923 ms wall time
// was HTTPS/driver overhead, not the scan). Streets return their
// centroid as the pin position (a street has no single point); POIs
// return their exact point. POIs sort before streets.
export async function searchGeo(q, limit) {
  const like = `%${escapeLike(q)}%`;
  const r = await geoQuery(
    `SELECT 'poi' AS kind, osm_id, category, name_ar, name_fr,
            ST_X(geom) AS lng, ST_Y(geom) AS lat
       FROM geo_pois
      WHERE name_ar ILIKE $1 ESCAPE '\\' OR name_fr ILIKE $1 ESCAPE '\\'
      UNION ALL
     SELECT 'street' AS kind, NULL AS osm_id, NULL AS category, name_ar, name_fr,
            ST_X(ST_Centroid(geom)) AS lng, ST_Y(ST_Centroid(geom)) AS lat
       FROM geo_streets
      WHERE name_ar ILIKE $1 ESCAPE '\\' OR name_fr ILIKE $1 ESCAPE '\\'
      ORDER BY kind, name_fr NULLS LAST, name_ar NULLS LAST
      LIMIT $2`,
    [like, limit],
  );
  return (r.rows || []).map((row) => ({
    kind: row.kind,
    osm_id: row.osm_id,
    category: row.category,
    name_ar: row.name_ar,
    name_fr: row.name_fr,
    lat: row.lat == null ? null : Number(row.lat),
    lng: row.lng == null ? null : Number(row.lng),
  }));
}
