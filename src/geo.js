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

// Deterministic content hash for baked features that carry no OSM id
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
