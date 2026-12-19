// Blancoo backup/restore regression tests — Worker B, 20 Dec 2026.
// Run: node test/backup.mjs   (from the server root; also run by `npm test`)
// Covers the fix-plan Tests A–J that the fixed code implements:
//  A rewards restore succeeds over a rewards-bearing target
//  B rewards carried over exactly (referral + first-week)
//  C old snapshot (no rewards key) still restores; rewards wiped, no FK error
//  D passwords still safe (no hash in snapshot, forced reset, hash rejected)
//  E rollback on bad snapshots (missing parent, duplicate email, unknown
//    column, dangling reward); unknown tables warned, not silently dropped
//  F post-restore FK + integrity verification runs (see note in test F)
//  G backup write safety (temp+rename, validated file, SHA-256 recorded)
//  H uploads manifest (present, correct; missing/changed files reported)
//  I snapshot consistency under concurrent writes (writer child process)
//  J no forgotten table (every schema table accounted for)
// Exits non-zero on the first failure; prints PASS lines otherwise.
// All data is fake (test.blancoo emails, +21350000000x phones).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-backup-test-'));
const UPLOADS = path.join(TMP, 'uploads');
const BACKUPS = path.join(TMP, 'backups');
fs.mkdirSync(UPLOADS, { recursive: true });
fs.mkdirSync(BACKUPS, { recursive: true });
process.env.UPLOAD_DIR = UPLOADS;
process.env.BACKUP_DIR = BACKUPS;
process.env.SESSION_SECRET = 'test-secret-for-backup-test-only';

const { openDb } = await import('../src/db.js');
const { createSnapshot, writeBackup, restoreSnapshot, validateSnapshot, listBackupFiles,
  SNAPSHOT_TABLES, RESTORE_CLEAR_TABLES, NOT_BACKED_UP_TABLES } = await import('../src/backup.js');
const { hashPassword, hashCode, verifyPassword } = await import('../src/util.js');

const T = 1797700000000;
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); process.exitCode = 1; }
}
function counts(db) {
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
    out[name] = db.prepare(`SELECT COUNT(*) AS c FROM ${name}`).get().c;
  }
  return out;
}
function fkClean(db) { return db.prepare('PRAGMA foreign_key_check').all().length === 0; }
function integOk(db) { return db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok'; }
function freshDb(name) {
  const p = path.join(TMP, name);
  for (const suf of ['', '-wal', '-shm']) { try { fs.unlinkSync(p + suf); } catch {} }
  return { db: openDb(p), path: p };
}
function closeDb(db) { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); }

// Seed a realistic DB. opts.rewards controls reward rows; opts.extraOrder
// adds one post-backup order (to prove replace-all semantics).
function seed(db, { rewards = true, extraOrder = false } = {}) {
  const pw = hashPassword('TestPass123!');
  db.prepare(`INSERT INTO users (id, role, email, name, phone, password_hash, status, must_reset_password, twofa_enabled, created_at)
    VALUES ('u_admin','admin','admin@test.blancoo','Test Admin','+213500000001',?,'active',0,1,?)`).run(pw, T);
  db.prepare(`INSERT INTO users (id, role, email, name, phone, password_hash, status, must_reset_password, twofa_enabled, created_at)
    VALUES ('u_shop','merchant','shop@test.blancoo','Test Shop Owner','+213500000002',?,'active',0,0,?)`).run(pw, T);
  db.prepare(`INSERT INTO users (id, role, email, name, phone, password_hash, status, must_reset_password, twofa_enabled, created_at)
    VALUES ('u_cour','courier','courier1@test.blancoo','Test Courier One','+213500000003',?,'active',0,0,?)`).run(pw, T);
  db.prepare(`INSERT INTO shops (id, user_id, trade_name, shop_name, phone, street, commune, wilaya, lat, lng, status, created_at)
    VALUES ('s_1','u_shop','Test Shop SARL','Test Shop','+213500000002','1 Rue Test','Oran','Oran',35.6969,-0.6331,'approved',?)`).run(T);
  db.prepare(`INSERT INTO couriers (id, user_id, name, phone, vehicle, status, online, referral_code, referred_by, created_at)
    VALUES ('c_1','u_cour','Test Courier One','+213500000003','motorbike','approved',1,'BLANCOO-AAAA1111','',?)`).run(T);
  if (rewards) {
    db.prepare('INSERT INTO rewards (id, courier_id, kind, amount, at) VALUES (?,?,?,?,?)').run('r_1', 'c_1', 'referral', 2000, T);
    db.prepare('INSERT INTO rewards (id, courier_id, kind, amount, at) VALUES (?,?,?,?,?)').run('r_2', 'c_1', 'firstweek', 1500, T);
  }
  fs.writeFileSync(path.join(UPLOADS, 'id_card_test1.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x66, 0x61, 0x6b, 0x65, 0x2d, 0x69, 0x64]));
  db.prepare('INSERT INTO courier_documents (id, courier_id, kind, path, created_at) VALUES (?,?,?,?,?)').run('d_1', 'c_1', 'id_card', 'id_card_test1.jpg', T);
  const mkOrder = (id, n, status, courier) => db.prepare(`INSERT INTO orders
    (id, number, shop_id, courier_id, customer_name, customer_phone, customer_address, customer_commune,
     customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount,
     status, delivery_code_hash, delivery_code_plain, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, n, 's_1', courier, 'Test Customer', '+213500000011', '5 Rue Test', 'Oran',
    35.71, -0.64, 3.2, 1200, 250, 1450, status, hashCode('1234'), '1234', T, T);
  mkOrder('o_1', 1001, 'delivered', 'c_1');
  mkOrder('o_2', 1002, 'searching', null);
  if (extraOrder) mkOrder('o_9', 1009, 'pending_admin', null);
  db.prepare('INSERT INTO order_events (id, order_id, status, at) VALUES (?,?,?,?)').run('e_1', 'o_1', 'delivered', T);
  db.prepare('INSERT INTO declines (id, order_id, courier_id, at) VALUES (?,?,?,?)').run('x_1', 'o_2', 'c_1', T);
  db.prepare(`INSERT INTO tickets (id, user_id, role, kind, order_id, subject, status, created_at)
    VALUES ('t_1','u_shop','merchant','order','o_1','Test ticket','open',?)`).run(T);
  db.prepare('INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, body, at) VALUES (?,?,?,?,?,?)')
    .run('m_1', 't_1', 'u_shop', 'merchant', 'Test message', T);
  db.prepare('INSERT INTO notifications (id, user_id, title, body, order_id, created_at) VALUES (?,?,?,?,?,?)')
    .run('n_1', 'u_shop', 'Test note', 'Test body', 'o_1', T);
  db.prepare('INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?,?)')
    .run('s_1', 'deadbeef', 'u_admin', T + 604800000, T);
  db.prepare('INSERT INTO audit_logs (id, user_id, action, target, details, at) VALUES (?,?,?,?,?,?)')
    .run('a_1', 'u_admin', 'test_seed', '', '', T);
  db.prepare('INSERT INTO error_logs (id, message, at) VALUES (?,?,?)').run('er_1', 'Test error', T);
}

// ---------- Test A + B: rewards restore, carried over exactly ----------
{
  const src = freshDb('a-src.sqlite'); seed(src.db);
  const snap = createSnapshot(src.db);
  check('A snapshot includes rewards', Array.isArray(snap.tables.rewards) && snap.tables.rewards.length === 2);
  check('A snapshot users have no password_hash', !JSON.stringify(snap).includes('password_hash'));
  const tgt = freshDb('a-tgt.sqlite'); seed(tgt.db, { extraOrder: true });
  const before = counts(tgt.db);
  check('A target has rewards before restore', before.rewards === 2 && before.orders === 3);
  const res = restoreSnapshot(tgt.db, snap);
  check('A restore succeeds over a rewards-bearing target', res.restored.rewards === 2);
  check('B rewards carried over exactly', JSON.stringify(tgt.db.prepare('SELECT * FROM rewards ORDER BY id').all())
    === JSON.stringify(snap.tables.rewards.slice().sort((a, b) => a.id.localeCompare(b.id))));
  check('A post-backup order wiped (replace-all)', counts(tgt.db).orders === 2);
  check('A FK check clean after restore', fkClean(tgt.db));
  check('A integrity ok after restore', integOk(tgt.db));
  check('A sessions/audit/error logs cleared by restore',
    counts(tgt.db).sessions === 0 && counts(tgt.db).audit_logs === 0 && counts(tgt.db).error_logs === 0);
  check('A couriers set offline', tgt.db.prepare('SELECT online FROM couriers').get().online === 0);
  closeDb(src.db); closeDb(tgt.db);
}

// ---------- Test C: old snapshot (no rewards, no files) still restores ----------
{
  const src = freshDb('c-src.sqlite'); seed(src.db);
  const snap = createSnapshot(src.db);
  delete snap.tables.rewards; delete snap.files; // simulate a pre-fix backup
  const tgt = freshDb('c-tgt.sqlite'); seed(tgt.db);
  const res = restoreSnapshot(tgt.db, snap);
  check('C old snapshot restores without FK error', res.restored.users === 3);
  check('C old snapshot wipes target rewards (documented)', counts(tgt.db).rewards === 0);
  check('C old snapshot warns about missing manifest', res.warnings.some(w => w.includes('no uploads manifest')));
  check('C FK check clean after old-snapshot restore', fkClean(tgt.db));
  closeDb(src.db); closeDb(tgt.db);
}

// ---------- Test D: passwords still safe ----------
{
  const src = freshDb('d-src.sqlite'); seed(src.db);
  const snap = createSnapshot(src.db);
  const tgt = freshDb('d-tgt.sqlite'); seed(tgt.db, { rewards: false });
  restoreSnapshot(tgt.db, snap);
  const users = tgt.db.prepare('SELECT * FROM users').all();
  check('D all restored users must_reset_password=1', users.every(u => u.must_reset_password === 1));
  check('D old password does not verify after restore',
    users.every(u => !verifyPassword('TestPass123!', u.password_hash)));
  const bad = JSON.parse(JSON.stringify(snap));
  bad.tables.users[0].password_hash = 'scrypt$00$00';
  check('D snapshot carrying a hash is rejected by validation',
    (validateSnapshot(bad) || '').includes('password hashes'));
  let threw = false;
  try { restoreSnapshot(tgt.db, bad); } catch (e) { threw = /BACKUP_INVALID/.test(e.message); }
  check('D restore of hash-carrying snapshot throws BACKUP_INVALID', threw);
  const badVer = JSON.parse(JSON.stringify(snap)); badVer.version = 2;
  check('D snapshot version 2 is rejected', (validateSnapshot(badVer) || '').includes('Unsupported snapshot version'));
  closeDb(src.db); closeDb(tgt.db);
}

// ---------- Test E: rollback on bad snapshots; unknown tables warned ----------
{
  const mkTarget = () => { const t = freshDb(`e-tgt-${Math.random().toString(36).slice(2)}.sqlite`); seed(t.db); return t; };
  const base = freshDb('e-src.sqlite'); seed(base.db);
  const good = createSnapshot(base.db);
  const cases = [];
  const missingShop = JSON.parse(JSON.stringify(good));
  missingShop.tables.orders[0].shop_id = 's_ghost'; cases.push(['order referencing a missing shop', missingShop]);
  const dupEmail = JSON.parse(JSON.stringify(good));
  dupEmail.tables.users.push({ ...dupEmail.tables.users[1], id: 'u_dup' }); cases.push(['duplicate user email', dupEmail]);
  const unknownCol = JSON.parse(JSON.stringify(good));
  unknownCol.tables.users[0].nickname = 'x'; cases.push(['unknown column', unknownCol]);
  const danglingReward = JSON.parse(JSON.stringify(good));
  danglingReward.tables.rewards.push({ id: 'r_ghost', courier_id: 'c_ghost', kind: 'referral', amount: 2000, at: T });
  cases.push(['dangling reward (courier missing)', danglingReward]);
  for (const [name, snap] of cases) {
    const tgt = mkTarget();
    const before = counts(tgt.db);
    let threw = false;
    try { restoreSnapshot(tgt.db, snap); } catch { threw = true; }
    const after = counts(tgt.db);
    check(`E bad snapshot rolls back: ${name}`, threw && JSON.stringify(before) === JSON.stringify(after) && fkClean(tgt.db));
    closeDb(tgt.db);
  }
  const unknownTable = JSON.parse(JSON.stringify(good));
  unknownTable.tables.future_table = [{ id: 'f_1', note: 'from the future' }];
  const tgt = mkTarget();
  const res = restoreSnapshot(tgt.db, unknownTable);
  check('E unknown table restore succeeds but warns', res.restored.users === 3
    && res.warnings.some(w => w.includes('future_table')));
  closeDb(tgt.db); closeDb(base.db);
}

// ---------- Test F: post-restore verification runs ----------
// Note: with FKs ON, an inconsistent snapshot already fails at INSERT, so
// the post-insert check is defence-in-depth. What is observable here is
// that a restore that passes the check leaves a provably clean DB, and that
// a DB made FK-dirty by hand IS caught by the same PRAGMA the code runs.
{
  const src = freshDb('f-src.sqlite'); seed(src.db);
  const snap = createSnapshot(src.db);
  const tgt = freshDb('f-tgt.sqlite'); seed(tgt.db);
  restoreSnapshot(tgt.db, snap);
  check('F restored DB passes foreign_key_check', fkClean(tgt.db));
  check('F restored DB passes integrity_check', integOk(tgt.db));
  tgt.db.exec('PRAGMA foreign_keys=OFF');
  tgt.db.prepare('INSERT INTO rewards (id, courier_id, kind, amount, at) VALUES (?,?,?,?,?)').run('r_dirty', 'c_ghost', 'referral', 2000, T);
  tgt.db.exec('PRAGMA foreign_keys=ON');
  check('F foreign_key_check detects a hand-made dangling reward',
    tgt.db.prepare('PRAGMA foreign_key_check').all().some(r => r.table === 'rewards'));
  closeDb(src.db); closeDb(tgt.db);
}

// ---------- Test G: backup write safety ----------
{
  const src = freshDb('g-src.sqlite'); seed(src.db);
  const beforeFiles = fs.readdirSync(BACKUPS);
  const b = writeBackup(src.db, 'manual');
  check('G writeBackup returns sha256', typeof b.sha256 === 'string' && b.sha256.length === 64);
  const full = path.join(BACKUPS, b.filename);
  const { createHash } = await import('node:crypto');
  const fileHash = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  check('G stored sha256 matches file bytes', fileHash === b.sha256);
  check('G file size matches recorded size', fs.statSync(full).size === b.size);
  check('G written file validates', validateSnapshot(JSON.parse(fs.readFileSync(full, 'utf8'))) === null);
  check('G no temp files left behind', !fs.readdirSync(BACKUPS).some(f => f.includes('.tmp-')));
  check('G backups row recorded', listBackupFiles(src.db).some(r => r.filename === b.filename && r.sha256 === b.sha256));
  check('G no extra files created', fs.readdirSync(BACKUPS).length === beforeFiles.length + 1);
  closeDb(src.db);
}

// ---------- Test H: uploads manifest ----------
{
  const src = freshDb('h-src.sqlite'); seed(src.db);
  const snap = createSnapshot(src.db);
  check('H manifest lists upload files with size+sha256',
    Array.isArray(snap.files) && snap.files.length === 1
    && typeof snap.files[0].sha256 === 'string' && typeof snap.files[0].size === 'number');
  const tgt = freshDb('h-tgt.sqlite'); seed(tgt.db);
  fs.unlinkSync(path.join(UPLOADS, 'id_card_test1.jpg')); // simulate a lost upload
  const res = restoreSnapshot(tgt.db, snap);
  check('H restore succeeds with a missing upload file', res.restored.users === 3);
  check('H missing upload is reported, not hidden', res.files.missing.includes('id_card_test1.jpg'));
  check('H manifest checked count', res.files.checked === 1);
  // Changed file: recreate it with different content.
  fs.writeFileSync(path.join(UPLOADS, 'id_card_test1.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x63, 0x68, 0x61, 0x6e, 0x67, 0x65, 0x64]));
  const res2 = restoreSnapshot(tgt.db, snap);
  check('H changed upload is reported', res2.files.changed.includes('id_card_test1.jpg'));
  closeDb(src.db); closeDb(tgt.db);
}

// ---------- Test I: snapshot consistency under concurrent writes ----------
// A writer child inserts order+event as TWO separate statements (with a
// small gap), while the main process takes snapshots. Every snapshot must
// restore cleanly with no FK violation.
{
  const shared = freshDb('i-shared.sqlite'); seed(shared.db);
  const writerCode = `
    const { openDb } = await import(${JSON.stringify(path.join(ROOT, 'src', 'db.js'))});
    const db = openDb(${JSON.stringify(shared.path)});
    const shop = 's_1'; let n = 2000;
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    while (true) {
      n++;
      const id = 'o_w' + n;
      db.prepare("INSERT INTO orders (id, number, shop_id, customer_name, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount, status, delivery_code_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, n, shop, 'Writer Customer', '+213500000099', '9 Rue Test', 'Oran', 35.71, -0.64, 2.0, 500, 250, 750, 'searching', 'hash', Date.now(), Date.now());
      sleep(3); // widen the window: order exists, event not yet written
      db.prepare('INSERT INTO order_events (id, order_id, status, at) VALUES (?,?,?,?)').run('e_w' + n, id, 'searching', Date.now());
    }
  `;
  const writerPath = path.join(TMP, 'writer.mjs');
  fs.writeFileSync(writerPath, writerCode);
  const child = spawn(process.execPath, [writerPath], { stdio: 'ignore' });
  let bad = 0;
  try {
    for (let i = 0; i < 20; i++) {
      const snap = createSnapshot(shared.db);
      const t = freshDb(`i-restore-${i}.sqlite`);
      try {
        restoreSnapshot(t.db, snap);
        if (!fkClean(t.db) || !integOk(t.db)) bad++;
      } catch { bad++; }
      closeDb(t.db);
    }
  } finally { child.kill(); }
  check('I 20 snapshots taken during concurrent writes all restore cleanly', bad === 0, `bad=${bad}`);
  closeDb(shared.db);
}

// ---------- Test J: no forgotten table ----------
{
  const { db } = freshDb('j.sqlite');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  const accounted = new Set([...SNAPSHOT_TABLES, ...RESTORE_CLEAR_TABLES, ...NOT_BACKED_UP_TABLES]);
  const forgotten = tables.filter(t => !accounted.has(t) && !t.startsWith('sqlite_'));
  check('J every schema table is accounted for (snapshot / clear / allow-list)', forgotten.length === 0, forgotten.join(','));
  let allowListFkBad = [];
  for (const t of NOT_BACKED_UP_TABLES) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${t})`).all()) {
      if (SNAPSHOT_TABLES.includes(fk.table) || RESTORE_CLEAR_TABLES.includes(fk.table)) allowListFkBad.push(`${t} -> ${fk.table}`);
    }
  }
  check('J allow-listed tables have no FK to a table restore deletes', allowListFkBad.length === 0, allowListFkBad.join(','));
  check('J rewards is in SNAPSHOT_TABLES', SNAPSHOT_TABLES.includes('rewards'));
  closeDb(db);
}

console.log(failures === 0 ? 'ALL BACKUP TESTS PASSED' : `${failures} TEST(S) FAILED`);
