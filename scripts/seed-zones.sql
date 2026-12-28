-- Phase 2, Step 5 (28 Dec 2026), 5.2 — seed delivery zones 1:1 from communes.
--
-- Zones are the OPERATIONAL layer on top of reference geography:
-- one zone per commune, active, no rules. The admin can deactivate a
-- zone to pause deliveries in that commune, or create custom zones
-- through POST /api/geo/zones (Step 5.3). Seeding copies name + geom
-- from geo_communes (OSM boundaries, imported in 5.1); nothing is
-- invented. One zone_audit row per zone records the seed.
--
-- Idempotent: re-running inserts nothing (the NOT EXISTS guards skip
-- zones and audit rows that already exist), so test-then-main and
-- re-runs are safe.
--
-- Rollback: DELETE FROM delivery_zones WHERE created_by =
-- 'seed:osm-communes'; DELETE FROM zone_audit WHERE action = 'seed'
-- AND detail LIKE 'Seeded 1:1%'. (Zones created by the admin through
-- the API are never touched by this rollback.)
--
-- Run over HTTPS (the Neon serverless driver) — raw Postgres TCP is
-- blocked from this VM. Runner: ~/workspace/geo-import-gen/run-seed-zones.mjs.
-- Each statement below is ONE line: the runner splits on newlines.
BEGIN;
INSERT INTO delivery_zones (name_ar, name_fr, geom, active, rules, created_by) SELECT c.name_ar, c.name_fr, c.geom, TRUE, '{}'::jsonb, 'seed:osm-communes' FROM geo_communes c WHERE c.geom IS NOT NULL AND NOT EXISTS (SELECT 1 FROM delivery_zones z WHERE z.created_by = 'seed:osm-communes' AND z.name_fr = c.name_fr);
INSERT INTO zone_audit (zone_id, admin_id, action, detail) SELECT z.id, 'seed:osm-communes', 'seed', 'Seeded 1:1 from OSM commune boundary (28 Dec 2026)' FROM delivery_zones z WHERE z.created_by = 'seed:osm-communes' AND NOT EXISTS (SELECT 1 FROM zone_audit a WHERE a.zone_id = z.id AND a.action = 'seed');
COMMIT;
