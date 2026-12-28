-- Phase 2, Step 3 — PostGIS foundation, part 1: reference geography
-- for Oran (28 Dec 2026). Seeded from the verified OSM bake
-- (Overpass, OSM base 2026-12-28, ODbL).
--
-- Rollback (inverse of this file, in order):
--   DROP TABLE IF EXISTS geo_neighbourhoods;
--   DROP TABLE IF EXISTS geo_communes;
--   DROP TABLE IF EXISTS geo_entrances;
--   DROP TABLE IF EXISTS geo_pois;
--   DROP TABLE IF EXISTS geo_streets;
--   DROP TABLE IF EXISTS geo_buildings;
-- (geo_schema_version is owned by the migration runner, not this
-- file. The PostGIS extension itself is NOT dropped: other objects
-- may use it.)

CREATE EXTENSION IF NOT EXISTS postgis;

-- Buildings: urban-core footprints from the bake (>= 18 m2).
-- Feature in the bake = [kind, ring] or [kind, ring, levels];
-- levels is present only where OSM maps building:levels (1,993 of
-- 23,378); kind 0 = residential / unspecified, 1 = commercial,
-- 2 = industrial, 3 = public; levels 0 = unknown, never invented.
-- osm_id is NULL for every baked building: the compact bake does not
-- carry OSM ids for buildings. geom_hash (SHA-256 of the canonical
-- ring) is the dedup key instead; a future re-bake that preserves OSM
-- ids can fill osm_id.
CREATE TABLE IF NOT EXISTS geo_buildings (
  id BIGSERIAL PRIMARY KEY,
  osm_id TEXT,
  geom_hash TEXT NOT NULL UNIQUE,
  geom GEOMETRY(Polygon, 4326) NOT NULL,
  building_type TEXT NOT NULL,
  levels INT NOT NULL DEFAULT 0,
  name_ar TEXT,
  name_fr TEXT,
  commune TEXT,
  source TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_buildings_geom_idx ON geo_buildings USING GIST (geom);
CREATE INDEX IF NOT EXISTS geo_buildings_type_idx ON geo_buildings (building_type);

-- Streets: feature in the bake = [class, name_ar, name_fr, coords, oneway?].
-- class 0 = major, 1 = minor, 2 = residential, 3 = service/track,
-- 4 = pedestrian/alley; oneway 1 = yes, -1 = reverse, 0 = none
-- (absent = 0). highway stores the bake class label: the compact bake
-- does not preserve the original OSM highway tag. Same geom_hash
-- dedup as buildings (no OSM ids in the bake for roads).
CREATE TABLE IF NOT EXISTS geo_streets (
  id BIGSERIAL PRIMARY KEY,
  osm_id TEXT,
  geom_hash TEXT NOT NULL UNIQUE,
  geom GEOMETRY(LineString, 4326) NOT NULL,
  highway TEXT NOT NULL,
  name_ar TEXT,
  name_fr TEXT,
  oneway SMALLINT NOT NULL DEFAULT 0,
  commune TEXT,
  source TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_streets_geom_idx ON geo_streets USING GIST (geom);
CREATE INDEX IF NOT EXISTS geo_streets_highway_idx ON geo_streets (highway);

-- POIs: feature in the bake = [categoryCode, name_ar, name_fr, lon, lat, osm_ref].
-- categoryCode is a number 0–16; the file header's `categories`
-- array maps it to a name (0 restaurant … 10 mosque … 16 attraction).
-- osm_ref (e.g. n4317322011, w192079859) IS carried: it is the dedup
-- key. Categories are the 17 from the verified bake; unnamed features
-- are kept (name_ar / name_fr NULL, shown as dots only — no invented
-- name).
CREATE TABLE IF NOT EXISTS geo_pois (
  id BIGSERIAL PRIMARY KEY,
  osm_id TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  geom GEOMETRY(Point, 4326) NOT NULL,
  name_ar TEXT,
  name_fr TEXT,
  source TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_pois_geom_idx ON geo_pois USING GIST (geom);
CREATE INDEX IF NOT EXISTS geo_pois_category_idx ON geo_pois (category);

-- Entrances: feature in the bake = [name_ar, name_fr, lon, lat, osm_ref, is_main].
-- Only entrance=* nodes actually mapped in OSM (20 in the wilaya).
-- Never interpolate an entrance that is not in OSM.
CREATE TABLE IF NOT EXISTS geo_entrances (
  id BIGSERIAL PRIMARY KEY,
  osm_id TEXT NOT NULL UNIQUE,
  geom GEOMETRY(Point, 4326) NOT NULL,
  is_main BOOLEAN NOT NULL DEFAULT FALSE,
  name_ar TEXT,
  name_fr TEXT,
  source TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_entrances_geom_idx ON geo_entrances USING GIST (geom);

-- Communes: the 26 communes of Oran wilaya. Names come from the
-- server's own ORAN_COMMUNES list (src/util.js) + Arabic/French names
-- from the baked address file; geom is NULL until a commune-boundary
-- GeoJSON is imported (the 28 Dec 2026 bake carries names only, no
-- polygons). A boundary import upserts geom by name_en (see
-- scripts/import-geo.mjs --boundaries). The column is named `daira`
-- (ASCII): identifiers stay ASCII-safe; the French label is `daïra`.
CREATE TABLE IF NOT EXISTS geo_communes (
  id BIGSERIAL PRIMARY KEY,
  name_en TEXT NOT NULL UNIQUE,
  name_ar TEXT,
  name_fr TEXT,
  daira TEXT,
  geom GEOMETRY(MultiPolygon, 4326),
  source TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_communes_geom_idx ON geo_communes USING GIST (geom);

-- Neighbourhoods (suburb / quarter). No boundary or name list is in
-- the 28 Dec 2026 bake — the 93 names exist only as basemap labels —
-- so this table starts EMPTY. Seed it from a boundary GeoJSON file
-- (properties: name_ar, name_fr, commune = name_en) via
-- scripts/import-geo.mjs --neighbourhoods <file>. commune_id has no
-- cross-database foreign key: communes live in PostGIS, live users /
-- couriers / shops live in SQLite; the link is by name_en, enforced
-- by the import script, not by the database.
CREATE TABLE IF NOT EXISTS geo_neighbourhoods (
  id BIGSERIAL PRIMARY KEY,
  name_ar TEXT,
  name_fr TEXT,
  commune_id BIGINT REFERENCES geo_communes(id),
  geom GEOMETRY(MultiPolygon, 4326),
  source TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_neighbourhoods_geom_idx ON geo_neighbourhoods USING GIST (geom);
CREATE INDEX IF NOT EXISTS geo_neighbourhoods_commune_idx ON geo_neighbourhoods (commune_id);
