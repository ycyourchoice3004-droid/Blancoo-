-- Phase 2, Step 4 — 4.1 option A (28 Dec 2026): geo_buildings.geom
-- widens Polygon -> MultiPolygon, and the 25 invalid OSM footprints
-- (10x Self-intersection, 15x Ring Self-intersection — real OSM
-- source quirks, verified 28 Dec 2026) are repaired in place.
--
-- Why: ST_MakeValid returns MultiPolygon for 12 of the 25 and
-- GeometryCollection for 5, which the Polygon-typed column rejects
-- (Postgres 22023). OSM footprints are genuinely multi-polygonal,
-- so MultiPolygon is the correct type. The widening itself is
-- lossless (ST_Multi wraps each Polygon); the repair keeps all 25
-- rows as 25 rows (no dumping into pieces) and drops no area.
-- The import script applies the same repair on the way in
-- (ST_Multi(ST_CollectionExtract(ST_MakeValid(...), 3)) in
-- scripts/import-geo.mjs), so a future re-import stays valid.
--
-- Rollback (inverse of this file, in order):
--   1. Revert the import change in scripts/import-geo.mjs first
--      (buildings back to the plain ST_SetSRID(ST_GeomFromGeoJSON())
--      expression), otherwise a re-import would fail the typmod check.
--   2. ALTER TABLE geo_buildings ALTER COLUMN geom
--      TYPE GEOMETRY(Polygon, 4326) USING ST_GeometryN(geom, 1);
--      LOSSY for the 17 repaired rows: only the first polygon of each
--      MultiPolygon is kept (the other lobes are dropped).
--   3. Re-import from the bake (idempotent) to restore the original
--      invalid OSM rings.
-- (geo_schema_version is owned by the migration runner, not this
-- file. The PostGIS extension itself is NOT dropped: other objects
-- may use it.)

ALTER TABLE geo_buildings
  ALTER COLUMN geom TYPE GEOMETRY(MultiPolygon, 4326) USING ST_Multi(geom);

-- Repair only the invalid rings (25 rows). The emptiness guard keeps
-- a degenerate ring invalid instead of turning it into an empty
-- geometry — verification after the run must show 0 invalid rows.
UPDATE geo_buildings
   SET geom = ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3))
 WHERE NOT ST_IsValid(geom)
   AND NOT ST_IsEmpty(ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3)));
