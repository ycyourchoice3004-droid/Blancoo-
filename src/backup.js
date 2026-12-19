// Backups: JSON snapshots on disk (data/backups/), password hashes NEVER stored.
// Restore recreates accounts flagged must_reset_password=1 (they must reset
// before logging in), ends all other sessions and sets couriers offline.
// A snapshot is validated BEFORE any write; a bad snapshot changes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { config, randomId, hashPassword } from './util.js';

const SNAPSHOT_TABLES = ['users', 'shops', 'couriers', 'courier_documents', 'orders', 'order_events', 'declines', 'tickets', 'ticket_messages', 'notifications'];

export function createSnapshot(db) {
  const snap = { app: 'blancoo-server', version: 1, created_at: new Date().toISOString(), tables: {} };
  for (const t of SNAPSHOT_TABLES) {
    let rows = db.prepare(`SELECT * FROM ${t}`).all();
    if (t === 'users') {
      rows = rows.map(({ password_hash, ...rest }) => rest); // never store hashes
    }
    snap.tables[t] = rows;
  }
  return snap;
}

export function writeBackup(db, kind = 'manual') {
  const snap = createSnapshot(db);
  fs.mkdirSync(config.backupDir, { recursive: true });
  const filename = `blancoo-${new Date().toISOString().slice(0, 10)}-${Date.now()}.json`;
  const full = path.join(config.backupDir, filename);
  fs.writeFileSync(full, JSON.stringify(snap));
  const size = fs.statSync(full).size;
  const id = randomId('b_');
  db.prepare('INSERT INTO backups (id, kind, filename, size, created_at) VALUES (?,?,?,?,?)')
    .run(id, kind, filename, size, Date.now());
  return { id, kind, filename, size };
}

export function listBackupFiles(db) {
  return db.prepare('SELECT * FROM backups ORDER BY created_at DESC LIMIT 50').all();
}

export function validateSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return 'Snapshot is not an object';
  if (snap.app !== 'blancoo-server') return 'Not a Blancoo snapshot';
  if (!snap.tables || typeof snap.tables !== 'object') return 'Snapshot has no tables';
  for (const t of ['users', 'shops', 'couriers', 'orders']) {
    if (!Array.isArray(snap.tables[t])) return `Snapshot is missing table: ${t}`;
  }
  const emails = new Set();
  for (const u of snap.tables.users) {
    if (!u.id || !u.email || !u.role) return 'User row is missing id/email/role';
    if (emails.has(u.email)) return `Duplicate email in snapshot: ${u.email}`;
    emails.add(u.email);
  }
  return null; // valid
}

// Restore into the CURRENT database, replacing the covered tables.
// Returns a summary; throws on invalid snapshot (nothing is written then).
export function restoreSnapshot(db, snap) {
  const err = validateSnapshot(snap);
  if (err) throw new Error('BACKUP_INVALID: ' + err);
  const placeholder = hashPassword(randomId('unusable-'));
  const counts = {};
  // Delete children before parents (FK order), insert parents before children.
  const DELETE_ORDER = ['notifications', 'ticket_messages', 'tickets', 'declines', 'order_events', 'orders', 'courier_documents', 'couriers', 'shops', 'users'];
  const INSERT_ORDER = ['users', 'shops', 'couriers', 'courier_documents', 'orders', 'order_events', 'declines', 'tickets', 'ticket_messages', 'notifications'];
  db.exec('BEGIN');
  try {
    // Ephemeral tables (sessions, reset/2FA codes) are NOT in backups: clear them
    // too, or deleting users would violate their foreign keys. Same for the
    // audit log, which references users but is not part of a snapshot.
    db.exec('DELETE FROM sessions');
    db.exec('DELETE FROM password_resets');
    db.exec('DELETE FROM twofa_codes');
    db.exec('DELETE FROM audit_logs');
    db.exec('DELETE FROM error_logs');
    for (const t of DELETE_ORDER) db.exec(`DELETE FROM ${t}`);
    for (const t of INSERT_ORDER) {
      const rows = snap.tables[t] || [];
      if (rows.length === 0) { counts[t] = 0; continue; }
      const cols = Object.keys(rows[0]);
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
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { restored: counts, note: 'All restored accounts must reset their password before logging in. Sessions ended; couriers set offline.' };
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
