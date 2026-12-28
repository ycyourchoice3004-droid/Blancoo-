// Phase 2, Step 3 — PostGIS migration runner (28 Dec 2026).
//
// Versioned SQL migrations in migrations/geo/, one file per version:
//   001_geo_reference.sql, 002_geo_zones_analytics.sql, ...
// Filename format: ^(\d+)_([a-z0-9_]+)\.sql$ — the number is the
// version. Each file runs inside ONE transaction (BEGIN/COMMIT around
// it here); files must NOT contain their own transaction control.
// Applied versions are recorded in geo_schema_version (created by
// the runner if missing). Re-running is a no-op for applied versions.
// Rollback: the inverse SQL of each file is written in its header
// comment; the operational rollback is: stop the geo endpoints
// (unset DATABASE_URL / redeploy the previous commit) — SQLite data
// is never touched by geo migrations, so no live data is at risk.
// Run: node scripts/migrate-geo.mjs [--dry-run] [--dir <dir>]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GEO_MIGRATIONS_DIR = path.join(
  path.dirname(path.dirname(fileURLToPath(import.meta.url))),
  'migrations',
  'geo',
);

const FILE_RE = /^(\d+)_([a-z0-9_]+)\.sql$/;

export function listMigrations(dir = GEO_MIGRATIONS_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => FILE_RE.test(f))
    .map((f) => {
      const [, version] = f.match(FILE_RE);
      const file = path.join(dir, f);
      return { version: Number(version), name: f, file, sql: fs.readFileSync(file, 'utf8') };
    })
    .sort((a, b) => a.version - b.version);
}

export async function migrateGeo(pool, dir = GEO_MIGRATIONS_DIR) {
  const migrations = listMigrations(dir);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `CREATE TABLE IF NOT EXISTS geo_schema_version (
         version INT PRIMARY KEY,
         name TEXT NOT NULL,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
    );
    const applied = new Set(
      (await client.query('SELECT version FROM geo_schema_version')).rows.map((r) => r.version),
    );
    const appliedNow = [];
    for (const m of migrations) {
      if (applied.has(m.version)) continue;
      await client.query(m.sql);
      await client.query('INSERT INTO geo_schema_version (version, name) VALUES ($1, $2)', [m.version, m.name]);
      appliedNow.push(m.name);
    }
    await client.query('COMMIT');
    return { applied: appliedNow, total: migrations.length };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
