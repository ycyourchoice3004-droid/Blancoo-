#!/usr/bin/env node
// Phase 2, Step 3 — run pending PostGIS migrations (28 Dec 2026).
// Usage: node scripts/migrate-geo.mjs [--dry-run] [--dir <dir>]
//   --dry-run: list pending migrations without applying them.
//   Requires DATABASE_URL (Railway variable in production).
//   Safe to re-run: applied versions are skipped.
import { getGeoPool, closeGeoPool, getGeoSchemaVersion } from '../src/geo.js';
import { listMigrations, migrateGeo, GEO_MIGRATIONS_DIR } from '../src/geo-migrate.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const dirIdx = args.indexOf('--dir');
const dir = dirIdx >= 0 ? args[dirIdx + 1] : GEO_MIGRATIONS_DIR;

const pool = await getGeoPool();
if (!pool) {
  console.error('DATABASE_URL is not set — nothing to migrate. Set it (Railway variable in production) and re-run.');
  process.exit(2);
}
const before = await getGeoSchemaVersion();
const all = listMigrations(dir);
const pending = all.filter((m) => m.version > before);
console.log(`geo schema version: ${before}; migrations on disk: ${all.length}; pending: ${pending.length}`);
for (const m of pending) console.log(`  pending: ${m.name}`);
if (dryRun) {
  console.log('dry-run: no changes made.');
  await closeGeoPool();
  process.exit(0);
}
const result = await migrateGeo(pool, dir);
console.log(`applied: ${result.applied.length ? result.applied.join(', ') : '(none)'}`);
console.log(`geo schema version now: ${await getGeoSchemaVersion()}`);
await closeGeoPool();
