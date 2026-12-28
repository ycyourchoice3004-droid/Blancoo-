-- Phase 2, Step 3 — PostGIS foundation, part 2: delivery zones +
-- operational analytics tables (28 Dec 2026).
--
-- Rollback (inverse of this file, in order):
--   DROP TABLE IF EXISTS demand_hourly;
--   DROP TABLE IF EXISTS courier_positions;
--   DROP TABLE IF EXISTS zone_audit;
--   DROP TABLE IF EXISTS delivery_zones;

-- Delivery zones. Boundaries are NEVER invented: a zone is created
-- only by an admin (Step 5) from a verified polygon, or seeded from
-- OSM commune boundaries. Empty until Step 5 activates zones; the
-- containment endpoint returns an empty zones list until then.
CREATE TABLE IF NOT EXISTS delivery_zones (
  id BIGSERIAL PRIMARY KEY,
  name_ar TEXT,
  name_fr TEXT,
  geom GEOMETRY(MultiPolygon, 4326) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS delivery_zones_geom_idx ON delivery_zones USING GIST (geom);
CREATE INDEX IF NOT EXISTS delivery_zones_active_idx ON delivery_zones (active);

-- Audit trail for zone changes (who did what, when). Reuses the
-- audit_logs pattern from SQLite; the admin id is the SQLite user id.
CREATE TABLE IF NOT EXISTS zone_audit (
  id BIGSERIAL PRIMARY KEY,
  zone_id BIGINT REFERENCES delivery_zones(id),
  admin_id TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS zone_audit_zone_idx ON zone_audit (zone_id);

-- Courier position history (append-only feed for analytics). This is
-- NOT the live position: the live position stays couriers.last_lat /
-- last_lng in SQLite. The retention policy is decided in Step 6;
-- until then nothing writes here.
CREATE TABLE IF NOT EXISTS courier_positions (
  id BIGSERIAL PRIMARY KEY,
  courier_id TEXT NOT NULL,
  geom GEOMETRY(Point, 4326) NOT NULL,
  accuracy_m REAL,
  recorded_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS courier_positions_geom_idx ON courier_positions USING GIST (geom);
CREATE INDEX IF NOT EXISTS courier_positions_courier_idx ON courier_positions (courier_id, recorded_at);

-- Hourly demand aggregates by H3 cell. Counts ONLY — no customer
-- name, phone, address or coordinates ever enter this table.
-- h3_cell is the H3 index as text (resolutions 7/8/9, computed in
-- Node with h3-js in Step 4; Step 3 only creates the table).
CREATE TABLE IF NOT EXISTS demand_hourly (
  h3_cell TEXT NOT NULL,
  hour TIMESTAMPTZ NOT NULL,
  orders INT NOT NULL DEFAULT 0,
  couriers_online_avg REAL,
  PRIMARY KEY (h3_cell, hour)
);
