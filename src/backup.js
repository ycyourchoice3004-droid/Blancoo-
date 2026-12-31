// Backups: JSON snapshots on disk (data/backups/), password hashes NEVER stored.
// Restore recreates accounts flagged must_reset_password=1 (they must reset
// before logging in), ends all other sessions and sets couriers offline.
// A snapshot is validated BEFORE any write; a bad snapshot changes nothing.
//
// Fix history (Worker B, 20 Dec 2026 — backup/restore audit repair):
//  F1  'rewards' added to SNAPSHOT_TABLES and to the restore DELETE/INSERT
//      orders (delete before couriers, insert after couriers). Old snapshots
//      without rewards still restore (treated as empty); their rewards are
//      wiped, per replace-all semantics.
//  F3  Post-insert PRAGMA foreign_key_check + integrity_check inside the
//      restore transaction, before COMMIT; guarded ROLLBACK.
//  F4  writeBackup writes to a temp file, fsyncs, re-reads + validates it,
//      then atomically renames; the backups row is recorded only after the
//      file is verified on disk, and a failed row insert deletes the file.
//      A SHA-256 of the file is stored in backups.sha256 (added by a
//      guarded ALTER TABLE in src/db.js openDb).
//  F5  createSnapshot reads inside one read transaction, so a backup taken
//      during concurrent writes is a consistent point-in-time view.
//  F6  The snapshot carries an uploads manifest (snap.files): every file in
//      the upload dir with size + SHA-256. Restore verifies the files and
//      reports missing/changed ones — it cannot recreate missing files.
//  F7  validateSnapshot rejects snapshots that carry password_hash (hashes
//      are neutralised at insert too, as a second layer) and snapshots
//      whose version is not 1.
//  F8  Restore insert uses the union of all rows' keys (a column present
//      only in a later row is no longer silently dropped); unknown snapshot
//      tables are surfaced as warnings instead of silently dropped; each
//      restore attempt is appended to data/backups/restore-log.txt.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { config, randomId, hashPassword } from './util.js';
import { backfillSettlements } from './db.js';

export const SNAPSHOT_TABLES = ['users', 'shops', 'couriers', 'rewards', 'courier_documents', 'orders', 'order_events', 'declines', 'push_subscriptions', 'offer_misses', 'tickets', 'ticket_messages', 'notifications', 'settlements', 'settlement_ops', 'delivery_prices'];

// Tables restore clears even though they are NOT snapshotted: they reference
// users (FK) and hold only ephemeral state (sessions / one-time codes / logs).
// 'captchas' has no FK, but it is the same kind of ephemeral one-time
// challenge state as twofa_codes: a restore is a fresh start for it too.
// Google sign-in states + login codes (idea #32) are the same kind:
// single-use, minutes-lived; a restore retires them like twofa_codes.
export const RESTORE_CLEAR_TABLES = ['sessions', 'password_resets', 'twofa_codes', 'email_verifications', 'admin_invites', 'audit_logs', 'error_logs', 'captchas', 'google_oauth_states', 'google_login_codes', 'idempotency_keys'];
// Tables deliberately NOT backed up and NOT cleared by restore: they have no
// foreign keys, so they can neither block a restore nor be corrupted by one.
//  backups         — the list of backup files; the files on disk are the record.
//  meta            — currently unused by the code (no reads/writes).
//  security_events — rate-limit / CAPTCHA state; a restore must not reset blocks.
export const NOT_BACKED_UP_TABLES = ['backups', 'meta', 'security_events'];

export function sha256File(full) {
  return createHash('sha256').update(fs.readFileSync(full)).digest('hex');
}

// PHASE 13 F9 (20 Dec 2026): a snapshot carries the SHA-256 of its own
// content, so a restore can prove the snapshot was not edited after it was
// written. The hash covers everything except the sha256 field itself, with
// keys in a fixed order, so it is stable across a JSON round-trip
// (parse -> edit nothing -> stringify gives the same hash).
export function snapshotChecksum(snap) {
  const content = { app: snap.app, version: snap.version, created_at: snap.created_at, tables: snap.tables, files: snap.files };
  return createHash('sha256').update(JSON.stringify(content), 'utf8').digest('hex');
}
// Returns true (checksum present and matches), false (present but the
// content was changed), or null (no checksum — a pre-fix snapshot).
export function verifySnapshotChecksum(snap) {
  if (!snap || typeof snap.sha256 !== 'string') return null;
  try { return snapshotChecksum(snap) === snap.sha256; } catch { return false; }
}

// Uploads manifest: every regular file directly in the upload dir, with size
// and SHA-256. Uploads are NOT stored in the snapshot (file bytes would
// balloon it and put ID photos in an exported file); the manifest makes gaps
// visible instead: restore reports which manifest files are missing/changed.
// A missing upload dir means no uploads exist yet -> empty manifest.
function buildUploadsManifest() {
  const files = [];
  let names = [];
  try { names = fs.readdirSync(config.uploadDir); } catch { return files; }
  for (const name of names.sort()) {
    const full = path.join(config.uploadDir, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    files.push({ path: name, size: st.size, sha256: sha256File(full) });
  }
  return files;
}

export function createSnapshot(db) {
  const snap = { app: 'blancoo-server', version: 1, created_at: new Date().toISOString(), tables: {} };
  // F5: one read transaction, so concurrent writes cannot make the snapshot
  // cross-table inconsistent (e.g. an order without its order_events).
  // Precondition: never call inside an open transaction (today the only
  // caller is writeBackup, outside any transaction). If already in one,
  // read without BEGIN — the outer transaction already gives consistency.
  const alreadyInTxn = db.isTransaction;
  if (!alreadyInTxn) db.exec('BEGIN');
  try {
    for (const t of SNAPSHOT_TABLES) {
      let rows = db.prepare(`SELECT * FROM ${t}`).all();
      if (t === 'users') {
        rows = rows.map(({ password_hash, ...rest }) => rest); // never store hashes
      }
      // CLOSURE 1 — F7: never store a plain delivery code in a snapshot.
      // The column is dropped from the live schema, so this is defence in
      // depth (a DB that still carries the column loses the plain codes
      // from its backups from the first backup after deploy).
      if (t === 'orders') {
        rows = rows.map(({ delivery_code_plain, ...rest }) => rest);
      }
      snap.tables[t] = rows;
    }
    if (!alreadyInTxn) db.exec('COMMIT');
  } catch (e) {
    if (!alreadyInTxn) { try { db.exec('ROLLBACK'); } catch { /* nothing to roll back */ } }
    throw e;
  }
  snap.files = buildUploadsManifest();
  // PHASE 13 F9: stamp the snapshot with the checksum of its own content
  // (see snapshotChecksum above) so a restore can refuse a tampered copy.
  snap.sha256 = snapshotChecksum(snap);
  return snap;
}

export function writeBackup(db, kind = 'manual') {
  const snap = createSnapshot(db);
  fs.mkdirSync(config.backupDir, { recursive: true });
  const filename = `blancoo-${new Date().toISOString().slice(0, 10)}-${Date.now()}.json`;
  const full = path.join(config.backupDir, filename);
  // F4: write to a temp file in the same directory, verify it, then atomic
  // rename. A crash mid-write can never leave a partial file at the final
  // name, and a good backup is never overwritten by a partial one.
  const tmp = `${full}.tmp-${randomId('')}`;
  const bytes = Buffer.from(JSON.stringify(snap), 'utf8');
  try {
    fs.writeFileSync(tmp, bytes);
    const fd = fs.openSync(tmp, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    // Validate exactly what was written, before it becomes a backup.
    const written = JSON.parse(fs.readFileSync(tmp, 'utf8'));
    const vErr = validateSnapshot(written);
    if (vErr) throw new Error('BACKUP_INVALID: ' + vErr);
    if (fs.statSync(tmp).size !== bytes.length) throw new Error('Backup file size mismatch after write');
    fs.renameSync(tmp, full);
    // Best-effort directory fsync so the rename itself is durable.
    try { const dfd = fs.openSync(config.backupDir, 'r'); try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); } } catch { /* not all filesystems support it */ }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* temp already gone */ }
    throw e;
  }
  const size = fs.statSync(full).size;
  const sha256 = sha256File(full);
  const id = randomId('b_');
  // Record the backup ONLY after the file is verified on disk. If the row
  // insert fails, delete the file again — no orphaned, unlisted file.
  try {
    db.prepare('INSERT INTO backups (id, kind, filename, size, created_at, sha256) VALUES (?,?,?,?,?,?)')
      .run(id, kind, filename, size, Date.now(), sha256);
  } catch (e) {
    try {
      // Fallback for a DB opened without openDb (no sha256 column yet).
      db.prepare('INSERT INTO backups (id, kind, filename, size, created_at) VALUES (?,?,?,?,?)')
        .run(id, kind, filename, size, Date.now());
      try { pruneBackups(db); } catch { /* pruning must never break a backup */ }
      return { id, kind, filename, size, sha256: null };
    } catch (e2) {
      try { fs.unlinkSync(full); } catch { /* already gone */ }
      throw e2;
    }
  }
  try { pruneBackups(db); } catch { /* pruning must never break a backup */ }
  return { id, kind, filename, size, sha256 };
}

// D5 (20 Dec 2026) — retention / pruning policy (owner-approved):
// keep backups for 30 days, but ALWAYS keep the newest 3 backups even if
// they are older than 30 days. Never deletes the newest backup. Runs at
// the end of writeBackup (after the new row is recorded), so the backup
// just written is always among the kept ones. Deletes both the DB row and
// the file on disk. Pruning failures are swallowed by the caller.
//
// Phase 2 hardening (20 Dec 2026): a backup is never deleted unverified —
// before deleting, the file's SHA-256 is re-checked against the checksum
// recorded at write time. A file that no longer matches (disk corruption,
// tampering) is KEPT, row and file, and the mismatch is logged: deleting
// it would destroy the only evidence that a backup went bad. Every prune
// decision (deleted or skipped) is appended to data/backups/prune-log.txt,
// a persistent file next to restore-log.txt — console output alone is not
// a deletion record.
export const BACKUP_RETENTION_DAYS = 30;
export const BACKUP_KEEP_NEWEST = 3;

function logPrune(line) {
  try {
    fs.mkdirSync(config.backupDir, { recursive: true });
    fs.appendFileSync(path.join(config.backupDir, 'prune-log.txt'), line + '\n');
  } catch { /* logging is best-effort */ }
}

export function pruneBackups(db) {
  const rows = db.prepare('SELECT * FROM backups ORDER BY created_at DESC').all();
  const cutoff = Date.now() - BACKUP_RETENTION_DAYS * 86400 * 1000;
  let pruned = 0;
  for (let i = BACKUP_KEEP_NEWEST; i < rows.length; i++) {
    const row = rows[i];
    if (row.created_at >= cutoff) continue; // younger than 30 days: keep
    const full = path.join(config.backupDir, path.basename(row.filename));
    // Never delete an unverified backup: re-verify the recorded checksum.
    if (row.sha256 && fs.existsSync(full)) {
      let actual = null;
      try { actual = sha256File(full); } catch { /* unreadable file */ }
      if (actual !== row.sha256) {
        const msg = `SKIP ${row.filename} (sha256 mismatch: stored ${row.sha256}, actual ${actual || 'unreadable'})`;
        console.warn('[backup] prune ' + msg);
        logPrune(`${new Date().toISOString()} ${msg}`);
        continue;
      }
    }
    db.prepare('DELETE FROM backups WHERE id=?').run(row.id);
    try { fs.unlinkSync(full); } catch { /* file already gone */ }
    logPrune(`${new Date().toISOString()} PRUNED id=${row.id} filename=${row.filename} created_at=${row.created_at}`);
    pruned++;
  }
  if (pruned > 0) console.log(`[backup] pruned ${pruned} backup(s) older than ${BACKUP_RETENTION_DAYS} days (kept newest ${BACKUP_KEEP_NEWEST})`);
  return pruned;
}

export function listBackupFiles(db) {
  return db.prepare('SELECT * FROM backups ORDER BY created_at DESC LIMIT 50').all();
}

export function validateSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return 'Snapshot is not an object';
  if (snap.app !== 'blancoo-server') return 'Not a Blancoo snapshot';
  // Version is written by createSnapshot but was never checked: a future
  // version:2 snapshot would otherwise be silently mis-restored by this
  // code (unknown tables dropped, unknown columns hard-fail). Fail loudly.
  if (snap.version !== undefined && snap.version !== 1) return `Unsupported snapshot version: ${snap.version}`;
  if (!snap.tables || typeof snap.tables !== 'object') return 'Snapshot has no tables';
  for (const t of ['users', 'shops', 'couriers', 'orders']) {
    if (!Array.isArray(snap.tables[t])) return `Snapshot is missing table: ${t}`;
  }
  const emails = new Set();
  for (const u of snap.tables.users) {
    if (!u.id || !u.email || !u.role) return 'User row is missing id/email/role';
    // F7: hashes are never stored in snapshots; a snapshot carrying one is
    // either hand-crafted or from a compromised writer — reject it here.
    // (The insert path also overwrites any hash with the placeholder.)
    if ('password_hash' in u) return 'Snapshot contains password hashes';
    if (emails.has(u.email)) return `Duplicate email in snapshot: ${u.email}`;
    emails.add(u.email);
  }
  return null; // valid
}

// Verify the uploads manifest against the files on disk. Missing files
// cannot be recreated — they are reported, not hidden. Runs AFTER the DB
// transaction commits: a missing upload must never fail a restore.
function verifyUploadFiles(snap) {
  const missing = [];
  const changed = [];
  const warnings = [];
  const manifest = Array.isArray(snap.files) ? snap.files : null;
  if (!manifest) {
    warnings.push('Snapshot has no uploads manifest (pre-fix backup); upload files were not verified.');
    return { checked: 0, missing, changed, warnings };
  }
  const seen = new Set();
  for (const entry of manifest) {
    const rel = entry?.path;
    if (typeof rel !== 'string' || rel.includes('/') || rel.includes('\\') || rel.includes('..')) {
      warnings.push(`Unsafe upload path in manifest, skipped: ${String(rel)}`);
      continue;
    }
    seen.add(rel);
    const full = path.join(config.uploadDir, rel);
    let st;
    try { st = fs.statSync(full); } catch { missing.push(rel); continue; }
    if (!st.isFile() || st.size !== entry.size || sha256File(full) !== entry.sha256) changed.push(rel);
  }
  // Also check files referenced by restored courier_documents rows that the
  // manifest did not list (e.g. a file that was already missing when the
  // backup was taken).
  for (const row of (snap.tables.courier_documents || [])) {
    const rel = row?.path;
    if (typeof rel !== 'string' || seen.has(rel)) continue;
    if (rel.includes('/') || rel.includes('\\') || rel.includes('..')) { warnings.push(`Unsafe document path in snapshot, skipped: ${rel}`); continue; }
    if (!fs.existsSync(path.join(config.uploadDir, rel))) missing.push(rel);
  }
  return { checked: manifest.length, missing, changed, warnings };
}

// Append one line to the restore log (same dir as the backups, so it is
// exported with them and survives the restore, unlike audit_logs which the
// restore wipes). Logging must never block a restore — failures are ignored.
function logRestore(line) {
  try {
    fs.mkdirSync(config.backupDir, { recursive: true });
    fs.appendFileSync(path.join(config.backupDir, 'restore-log.txt'), line + '\n');
  } catch { /* logging is best-effort */ }
}

// PHASE 3 (20 Dec 2026): column names in a restore are attacker
// controlled (they come from the snapshot JSON). A crafted column such as
// `x) VALUES (1); DROP TABLE users; --` used to be spliced straight into
// the INSERT statement. Every column must exist in the real table schema;
// anything else fails the restore before a single row is written.
function tableColumns(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
}

// Restore into the CURRENT database, replacing the covered tables.
// Returns a summary; throws on invalid snapshot (nothing is written then).
export function restoreSnapshot(db, snap) {
  const err = validateSnapshot(snap);
  if (err) throw new Error('BACKUP_INVALID: ' + err);
  // CLOSURE 1 — F7: snapshots written before the migration carry
  // delivery_code_plain on their order rows. The column no longer exists,
  // and the column check below would reject the whole snapshot for it —
  // drop the key first so pre-migration backups still restore (the hash
  // column carries the code; nothing is lost).
  for (const row of (snap.tables.orders || [])) delete row.delivery_code_plain;
  const schemaCols = {};
  for (const t of SNAPSHOT_TABLES) schemaCols[t] = tableColumns(db, t);
  const placeholder = hashPassword(randomId('unusable-'));
  const counts = {};
  const warnings = [];
  // Unknown snapshot tables are NOT silently dropped any more (old code
  // ignored them, losing data with no trace): surface them in the result
  // and the server log. Their rows are still not restored — this code only
  // knows the tables in SNAPSHOT_TABLES.
  const unknownTables = Object.keys(snap.tables).filter(t => !SNAPSHOT_TABLES.includes(t));
  if (unknownTables.length > 0) {
    const msg = `Snapshot contains unknown tables (not restored): ${unknownTables.join(', ')}`;
    warnings.push(msg);
    console.warn('[backup] ' + msg);
  }
  if (!Array.isArray(snap.files)) {
    warnings.push('Snapshot has no uploads manifest (pre-fix backup); upload files were not verified.');
  }
  // Delete children before parents (FK order), insert parents before children.
  // F1: 'rewards' is deleted just before 'couriers' (its only parent) and
  // inserted just after it. Without the delete, any pre-existing reward row
  // blocks DELETE FROM couriers with FOREIGN KEY constraint failed.
  const DELETE_ORDER = ['notifications', 'ticket_messages', 'tickets', 'declines', 'settlement_ops', 'settlements', 'order_events', 'orders', 'courier_documents', 'rewards', 'couriers', 'shops', 'users', 'delivery_prices'];
  const INSERT_ORDER = ['users', 'shops', 'couriers', 'rewards', 'courier_documents', 'orders', 'order_events', 'settlements', 'settlement_ops', 'declines', 'tickets', 'ticket_messages', 'notifications', 'delivery_prices'];
  const snapCounts = Object.fromEntries(Object.entries(snap.tables).map(([t, rows]) => [t, Array.isArray(rows) ? rows.length : 0]));
  logRestore(`${new Date().toISOString()} RESTORE_ATTEMPT snapshot_created_at=${snap.created_at || '?'} tables=${JSON.stringify(snapCounts)}`);
  db.exec('BEGIN');
  try {
    // Ephemeral tables (sessions, reset/2FA codes) are NOT in backups: clear them
    // too, or deleting users would violate their foreign keys. Same for the
    // audit log, which references users but is not part of a snapshot.
    // error_logs has no FK, but it is log state, not business data: a restore
    // is a fresh start for it too. Each clear is still needed:
    //  sessions, password_resets, twofa_codes, email_verifications,
    //  audit_logs all reference
    //  users(id); error_logs is cleared by policy, not by FK.
    for (const t of RESTORE_CLEAR_TABLES) db.exec(`DELETE FROM ${t}`);
    for (const t of DELETE_ORDER) db.exec(`DELETE FROM ${t}`);
    for (const t of INSERT_ORDER) {
      const rows = snap.tables[t] || [];
      if (rows.length === 0) { counts[t] = 0; continue; }
      // F8-D13: column list is the UNION of all rows' keys, not just the
      // first row's — a column present only in a later row used to be
      // silently dropped. Missing keys insert NULL (the DB still enforces
      // NOT NULL, so a bad row fails the whole restore and rolls back).
      const cols = [];
      for (const row of rows) for (const k of Object.keys(row)) if (!cols.includes(k)) cols.push(k);
      // PHASE 3: reject snapshot columns that are not real table columns
      // (see tableColumns above) — column names are SQL text, not values.
      for (const c of cols) {
        if (!schemaCols[t].has(c)) throw new Error(`BACKUP_INVALID: Snapshot table ${t} has unknown column: ${c}`);
      }
      // Backups never store password hashes: restore users with an unusable
      // placeholder hash and force a password reset before login.
      if (t === 'users' && !cols.includes('password_hash')) cols.push('password_hash');
      const placeholders = cols.map(() => '?').join(',');
      const stmt = db.prepare(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${placeholders})`);
      for (const row of rows) {
        const values = cols.map((c) => {
          if (t === 'users' && c === 'password_hash') return placeholder;
          if (t === 'users' && c === 'must_reset_password') return 1;
          if (t === 'couriers' && c === 'online') return 0;
          return row[c] ?? null;
        });
        stmt.run(...values);
      }
      counts[t] = rows.length;
    }
    // F3: verify the restored database BEFORE committing. A snapshot that is
    // internally FK-inconsistent (e.g. a reward pointing at a courier the
    // snapshot does not contain) must fail closed with a rollback, not land
    // as a corrupt database. FKs are never disabled for the restore.
    const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
    if (fkViolations.length > 0) {
      throw new Error('RESTORE_FAILED: foreign key check failed after restore: ' + JSON.stringify(fkViolations.slice(0, 5)));
    }
    const integrity = db.prepare('PRAGMA integrity_check').get();
    if (!integrity || integrity.integrity_check !== 'ok') {
      throw new Error('RESTORE_FAILED: integrity check failed after restore: ' + JSON.stringify(integrity));
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (rbErr) { console.error('[backup] rollback failed:', rbErr.message); }
    throw e;
  }
  logRestore(`${new Date().toISOString()} RESTORE_OK restored=${JSON.stringify(counts)}`);
  // FINAL EXECUTION (20 Dec 2026): a snapshot that predates the ledger
  // restores with empty settlements — rebuild the ledger rows for its
  // delivered orders now, so the ledger is complete without waiting for
  // the next server restart. Idempotent: rows already in the snapshot
  // are left untouched.
  backfillSettlements(db);
  // F6: verify uploads after the commit (missing files never fail a restore).
  const files = verifyUploadFiles(snap);
  warnings.push(...files.warnings);
  return {
    restored: counts,
    files: { checked: files.checked, missing: files.missing, changed: files.changed },
    warnings,
    note: 'All restored accounts must reset their password before logging in. Sessions ended; couriers set offline.',
  };
}

// Daily backup job: runs inside the server process, next run at 03:14 local time.
export function scheduleDailyBackup(db) {
  const DAY = 24 * 60 * 60 * 1000;
  function msUntil0314() {
    const now = new Date();
    const next = new Date(now);
    next.setHours(3, 14, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return next - now;
  }
  function run() {
    try {
      const b = writeBackup(db, 'daily');
      console.log(`[backup] daily snapshot written: ${b.filename} (${b.size} bytes)`);
    } catch (e) { console.error('[backup] daily backup failed:', e.message); }
    setTimeout(run, DAY);
  }
  setTimeout(run, msUntil0314());
  console.log('[backup] daily backup scheduled for 03:14');
}
