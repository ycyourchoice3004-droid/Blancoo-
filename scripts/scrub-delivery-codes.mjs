// One-time scrub (CLOSURE 1 — F7, 20 Dec 2026): remove plain delivery
// codes from backup JSON files written before the F7 migration.
//
// WHY: pre-migration snapshots carry orders.delivery_code_plain. New
// snapshots never do (see createSnapshot in src/backup.js), and the live
// DB loses the column at boot (see openDb in src/db.js) — but the old
// FILES on disk still hold the plain codes until the 30-day prune drops
// them. This script rewrites those files in place, stripping the key,
// and re-stamps each file's snapshot checksum + the backups-table row
// (size + sha256) so the prune verifier still trusts them.
//
// SAFE: it never deletes a file or a row, never touches the live DB
// orders, and rewrites via temp-file + atomic rename (same pattern as
// writeBackup). A file that fails to parse or validate after stripping
// is left untouched and reported. Run once, from the repo root, on the
// live server via SSH after the F7 deploy:
//   node scripts/scrub-delivery-codes.mjs
// It is idempotent: a second run finds nothing to strip.
import fs from 'node:fs';
import path from 'node:path';
import { loadEnv, config } from '../src/util.js';
import { openDb } from '../src/db.js';
import { snapshotChecksum, validateSnapshot } from '../src/backup.js';

loadEnv();
const dir = path.isAbsolute(config.backupDir) ? config.backupDir : path.join(process.cwd(), config.backupDir);
const dbPath = path.isAbsolute(config.dbPath) ? config.dbPath : path.join(process.cwd(), config.dbPath);
const db = openDb(dbPath);

let scrubbed = 0, clean = 0, skipped = 0;
for (const name of fs.readdirSync(dir).sort()) {
  if (!name.endsWith('.json')) continue;
  const full = path.join(dir, name);
  let snap;
  try { snap = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { console.log(`SKIP ${name}: not valid JSON`); skipped++; continue; }
  const orders = snap?.tables?.orders;
  if (!Array.isArray(orders)) { console.log(`SKIP ${name}: no orders table`); skipped++; continue; }
  const dirty = orders.filter((r) => r && 'delivery_code_plain' in r).length;
  if (dirty === 0) { clean++; continue; }
  for (const row of orders) delete row.delivery_code_plain;
  snap.sha256 = snapshotChecksum(snap);
  const vErr = validateSnapshot(snap);
  if (vErr) { console.log(`SKIP ${name}: invalid after strip (${vErr})`); skipped++; continue; }
  const bytes = Buffer.from(JSON.stringify(snap), 'utf8');
  const tmp = `${full}.tmp-scrub-${Date.now()}`;
  fs.writeFileSync(tmp, bytes);
  const written = JSON.parse(fs.readFileSync(tmp, 'utf8'));
  if (validateSnapshot(written) || written.sha256 !== snap.sha256) {
    fs.unlinkSync(tmp);
    console.log(`SKIP ${name}: rewrite verification failed`);
    skipped++;
    continue;
  }
  fs.renameSync(tmp, full);
  const { createHash } = await import('node:crypto');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const row = db.prepare('SELECT id FROM backups WHERE filename=?').get(name);
  if (row) db.prepare('UPDATE backups SET size=?, sha256=? WHERE id=?').run(bytes.length, sha256, row.id);
  console.log(`SCRUBBED ${name}: stripped ${dirty} plain code(s), new size ${bytes.length}`);
  scrubbed++;
}
console.log(`done: scrubbed=${scrubbed} already-clean=${clean} skipped=${skipped}`);
db.close();
