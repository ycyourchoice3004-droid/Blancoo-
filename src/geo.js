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
