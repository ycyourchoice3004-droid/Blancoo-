// SQLite schema (node:sqlite, zero dependencies). WAL mode, FK on, indexes for
// the hot queries (orders by shop/courier/status, users by email, sessions).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin','merchant','courier')),
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended','rejected')),
  must_reset_password INTEGER NOT NULL DEFAULT 0,
  twofa_enabled INTEGER NOT NULL DEFAULT 0,
  email_verified_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);

CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  trade_name TEXT NOT NULL,
  shop_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  street TEXT NOT NULL,
  address_details TEXT NOT NULL DEFAULT '',
  commune TEXT NOT NULL,
  wilaya TEXT NOT NULL DEFAULT 'Oran',
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  open_hours TEXT NOT NULL DEFAULT '',
  register_number TEXT NOT NULL DEFAULT '',
  specialty TEXT NOT NULL DEFAULT 'fastfood',
  is_open INTEGER NOT NULL DEFAULT 1,
  logo_url TEXT NOT NULL DEFAULT '',
  register_document TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','suspended')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shops_status ON shops(status);

CREATE TABLE IF NOT EXISTS couriers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  vehicle TEXT NOT NULL CHECK (vehicle IN ('motorbike','car','bicycle')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','suspended')),
  online INTEGER NOT NULL DEFAULT 0,
  last_lat REAL,
  last_lng REAL,
  last_gps_at INTEGER,
  acceptance_rate REAL NOT NULL DEFAULT 100,
  declined_count INTEGER NOT NULL DEFAULT 0,
  cancels_week INTEGER NOT NULL DEFAULT 0,
  cancels_week_start INTEGER NOT NULL DEFAULT 0,
  commune TEXT NOT NULL DEFAULT '',
  offered_count INTEGER NOT NULL DEFAULT 0,
  accepted_count INTEGER NOT NULL DEFAULT 0,
  referral_code TEXT NOT NULL DEFAULT '',
  referred_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_couriers_status_online ON couriers(status, online);

CREATE TABLE IF NOT EXISTS rewards (
  id TEXT PRIMARY KEY,
  courier_id TEXT NOT NULL REFERENCES couriers(id),
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rewards_courier ON rewards(courier_id);

CREATE TABLE IF NOT EXISTS courier_documents (
  id TEXT PRIMARY KEY,
  courier_id TEXT NOT NULL REFERENCES couriers(id),
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_courier ON courier_documents(courier_id);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  shop_id TEXT NOT NULL REFERENCES shops(id),
  courier_id TEXT REFERENCES couriers(id),
  customer_name TEXT NOT NULL,
  customer_surname TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL,
  customer_address TEXT NOT NULL,
  customer_commune TEXT NOT NULL,
  customer_lat REAL NOT NULL,
  customer_lng REAL NOT NULL,
  pickup_lat REAL,
  pickup_lng REAL,
  delivery_photo TEXT NOT NULL DEFAULT '',
  distance_km REAL NOT NULL,
  food_amount INTEGER NOT NULL,
  delivery_amount INTEGER NOT NULL,
  total_amount INTEGER NOT NULL,
  items TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  prep_minutes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending_admin'
    CHECK (status IN ('pending_admin','searching','assigned','arrived_shop','picked_up','arrived_customer','delivered','rejected','cancelled')),
  delivery_code_hash TEXT NOT NULL,
  code_attempts INTEGER NOT NULL DEFAULT 0,
  code_locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  delivered_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_orders_shop ON orders(shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_courier ON orders(courier_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at DESC);
-- 26 Dec 2026 (systems concepts — indexing): the two hot queries that
-- had no covering index. (a) /api/customers groups one shop's orders
-- by customer phone (GROUP BY customer_phone WHERE shop_id=?); (b)
-- /api/admin/stats counts orders by created_at (ordersToday) and the
-- admin list sorts by created_at alone. The live DB gains them at boot
-- (CREATE INDEX IF NOT EXISTS runs on every openDb); a fresh DB gets
-- them from this schema. The admin search (LIKE '%term%' on phone /
-- name / email) cannot use a B-tree index — leading wildcards never
-- do; that would need FTS5, out of scope while the tables are small.
CREATE INDEX IF NOT EXISTS idx_orders_shop_customer ON orders(shop_id, customer_phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at);

CREATE TABLE IF NOT EXISTS order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  courier_id TEXT,
  status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_order ON order_events(order_id, at);

CREATE TABLE IF NOT EXISTS declines (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  courier_id TEXT NOT NULL REFERENCES couriers(id),
  at INTEGER NOT NULL,
  UNIQUE(order_id, courier_id)
);
CREATE INDEX IF NOT EXISTS idx_declines_courier ON declines(courier_id, order_id);

-- Stage 1 — courier-mutation idempotency (D-20, Option A): port of the
-- settlement pattern (settlement_ops.idempotency_key). The client may
-- send a key (body "idempotency_key" or the "Idempotency-Key" header)
-- with a courier mutation (accept / stage / deliver / deliver-photo /
-- cancel); the key + endpoint + user + stored response let a retry
-- replay the original success instead of an error. UNIQUE on
-- (user_id, endpoint, key): two couriers may use the same key, and the
-- same courier may reuse a key on a different endpoint — neither
-- collides. Keys are ephemeral (7-day TTL, pruned on store) and are NOT
-- backed up: a restore clears them (see RESTORE_CLEAR_TABLES in
-- src/backup.js), so a pre-restore response is never replayed.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL,
  key TEXT NOT NULL,
  order_id TEXT REFERENCES orders(id),
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, endpoint, key)
);
CREATE INDEX IF NOT EXISTS idx_idem_user ON idempotency_keys(user_id, created_at DESC);
-- Stage 1 — 40 s offer expiry (D-18, Option A): the client's 40 s
-- countdown expiring is a MISS, not a decline — it must NEVER be
-- recorded in the declines table (that would corrupt acceptance_rate).
-- One row per (order, courier); INSERT OR IGNORE dedupes repeats.
-- A missed order stops being offered to THAT courier (see the
-- available-orders / board queries) but stays searching for every
-- other courier and can still be accepted by anyone who has not
-- missed it. Durable offer state: backed up (SNAPSHOT_TABLES).
CREATE TABLE IF NOT EXISTS offer_misses (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  courier_id TEXT NOT NULL REFERENCES couriers(id),
  at INTEGER NOT NULL,
  UNIQUE(order_id, courier_id)
);
CREATE INDEX IF NOT EXISTS idx_misses_courier ON offer_misses(courier_id, order_id);
-- Stage 1 — server push / VAPID (D-06): Web Push subscriptions, one
-- row per (user, browser endpoint). endpoint is UNIQUE: re-subscribing
-- the same browser replaces its keys (INSERT ... ON CONFLICT in the
-- subscribe endpoint). p256dh/auth are the browser's encryption keys
-- for this subscription — stored so a payload can be encrypted later;
-- today's sends are tickles (no payload), so they are not used yet.
-- Durable: backed up (SNAPSHOT_TABLES) — a restore keeps the
-- subscriptions, so couriers keep receiving pushes.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  kind TEXT NOT NULL,
  order_id TEXT REFERENCES orders(id),
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status, created_at DESC);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  sender_id TEXT NOT NULL REFERENCES users(id),
  sender_role TEXT NOT NULL,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages(ticket_id, at);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  order_id TEXT REFERENCES orders(id),
  kind TEXT NOT NULL DEFAULT '',
  order_code TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS email_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_verif_user ON email_verifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_verif_token ON email_verifications(token_hash);

CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resets_user ON password_resets(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS twofa_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  purpose TEXT NOT NULL DEFAULT 'login',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_twofa_user ON twofa_codes(user_id, created_at DESC);

-- Google sign-in (idea #32, 22 Dec 2026): OAuth2 code flow state +
-- one-time login codes. Both single-use, short-lived, stored only as
-- hashes (like twofa_codes / email_verifications). The state row also
-- records which app started the flow, so the callback can only ever
-- redirect back to one of the three allowlisted Blancoo apps.
CREATE TABLE IF NOT EXISTS google_oauth_states (
  id TEXT PRIMARY KEY,
  state_hash TEXT NOT NULL,
  app TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_google_states_hash ON google_oauth_states(state_hash);

CREATE TABLE IF NOT EXISTS google_login_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_google_codes_hash ON google_login_codes(code_hash);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  rotated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS error_logs (
  id TEXT PRIMARY KEY,
  message TEXT NOT NULL,
  line TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_errors_at ON error_logs(at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs(at DESC);

CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sec_source ON security_events(source, at DESC);

-- 21 Dec 2026 (note #12): admin invites. An admin invites another person
-- to become an admin: the invite carries a single-use token (48 hex chars,
-- 72 h), emailed to the invitee. The invitee opens the link and sets their
-- OWN password — the account is created with that password, so the inviter
-- never knows it and the invitee holds it. token_hash only, like the
-- email_verifications table. Invites are NOT backed up (see
-- RESTORE_CLEAR_TABLES in src/backup.js): a restore retires them.
CREATE TABLE IF NOT EXISTS admin_invites (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  invited_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invites_email ON admin_invites(email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invites_token ON admin_invites(token_hash);

CREATE TABLE IF NOT EXISTS settlement_ops (
  id TEXT PRIMARY KEY,
  settlement_id TEXT NOT NULL REFERENCES settlements(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('pay_shop','keep_fee')),
  amount INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  by_admin TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_settle_ops_settlement ON settlement_ops(settlement_id, at);

-- FINAL EXECUTION (20 Dec 2026): settlement ledger. One row per delivered
-- order, created by the backfill below (and by the deliver handler going
-- forward — see src/api.js). Money model, unchanged: the customer pays the
-- courier the TOTAL; the courier gives the shop the FOOD price; Blancoo
-- keeps the DELIVERY fee. paid_to_shop is the running total of the
-- pay_shop settlement_ops rows; kept_blancoo is the delivery fee kept for
-- the order — booked automatically at delivery (21 Dec 2026, #10), plus
-- any manual keep_fee ops, capped at the delivery fee by the OVERPAY
-- guard, so the ledger can never drift above the fee. status: unpaid
-- (nothing paid to the shop yet) / partial / paid (food fully paid to
-- the shop).
CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  shop_id TEXT NOT NULL REFERENCES shops(id),
  courier_id TEXT REFERENCES couriers(id),
  food_amount INTEGER NOT NULL,
  delivery_amount INTEGER NOT NULL,
  total_amount INTEGER NOT NULL,
  paid_to_shop INTEGER NOT NULL DEFAULT 0,
  kept_blancoo INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','partial','paid')),
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_settlements_shop ON settlements(shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_settlements_courier ON settlements(courier_id, created_at DESC);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 22 Dec 2026 (admin prices): the delivery price the admin can edit
-- (GET/POST /api/admin/prices). Single row, id = 1. No row yet means the
-- defaults (55 DZD/km, minimum 250 DZD). It is business data, so it IS
-- backed up (SNAPSHOT_TABLES) and restored like orders — a restore never
-- silently resets the price. Old orders keep the delivery_amount stored
-- at creation; only new orders read this row.
CREATE TABLE IF NOT EXISTS delivery_prices (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  per_km REAL NOT NULL,
  min_fee REAL NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

// 21 Dec 2026 (note #10 — profit is AUTOMATIC): the delivery fee is
// Blancoo's kept profit, booked automatically when the order is delivered.
// Rule: for a delivered order, kept_blancoo = the full delivery fee — no
// manual keep_fee booking needed. Stored on the settlements row itself
// (NOT as a settlement_op: the ops log stays the log of payments the
// admin recorded by hand). The update never lowers kept_blancoo and never
// exceeds the delivery fee, so an admin who manually booked part (or all)
// of the fee before this change is never double-counted, and re-running is
// a no-op. Returns true when the stored value changed.
export function applyAutoKeepFee(db, settlementId, deliveryAmount) {
  const amount = Math.round(Number(deliveryAmount)) || 0;
  if (amount <= 0) return false;
  const res = db.prepare(`UPDATE settlements SET kept_blancoo = max(kept_blancoo, ?) WHERE id = ? AND kept_blancoo < ?`).run(amount, settlementId, amount);
  return res.changes > 0;
}

// FINAL EXECUTION (20 Dec 2026): settlement ledger backfill, shared by
// openDb (every boot) and by restoreBackup (after a restore, so an old
// snapshot that predates the ledger still leaves a complete ledger).
// Every delivered order gets exactly one settlement row (UNIQUE on
// order_id, so re-running is a no-op). This is what creates the ledger
// entry for the already-delivered order #1001 (1585 = 1200 food + 385
// fee) on the first boot after deploy — no data is deleted or rewritten.
export function backfillSettlements(db) {
  try {
    db.exec(`INSERT INTO settlements (id, order_id, shop_id, courier_id, food_amount, delivery_amount, total_amount, created_at)
      SELECT 'st_' || lower(hex(randomblob(8))), o.id, o.shop_id, o.courier_id, o.food_amount, o.delivery_amount, o.total_amount,
        COALESCE(o.delivered_at, o.updated_at, o.created_at)
      FROM orders o WHERE o.status='delivered'
        AND NOT EXISTS (SELECT 1 FROM settlements s WHERE s.order_id = o.id)`);
  } catch (e) { console.warn('[db] settlement backfill skipped:', e.message); }
  // 21 Dec 2026 (#10 automatic profit): orders delivered BEFORE this
  // change have settlement rows with kept_blancoo = 0 (the old code only
  // booked the fee on a manual keep_fee op). Fill the automatic fee for
  // every delivered order's settlement — idempotent (see
  // applyAutoKeepFee), logged, no other order data touched.
  try {
    const rows = db.prepare(`SELECT s.id, s.delivery_amount FROM settlements s JOIN orders o ON o.id = s.order_id WHERE o.status = 'delivered'`).all();
    let filled = 0;
    for (const row of rows) if (applyAutoKeepFee(db, row.id, row.delivery_amount)) filled++;
    if (filled) console.log(`[db] auto keep_fee applied to ${filled} delivered order(s)`);
  } catch (e) { console.warn('[db] auto keep_fee backfill skipped:', e.message); }
}

export function openDb(dbPath) {
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  // 26 Dec 2026 (reel 3 — load test): without a busy timeout, a real
  // concurrent write from a second process turns BEGIN IMMEDIATE into
  // SQLITE_BUSY -> 500. 5s of waiting is cheap insurance; the single
  // process case is unaffected.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  // 31 Dec 2026: CAPTCHA removed by owner order — drop the dead table on
  // old DBs too (it holds only one-time challenge state; no FK references it).
  db.exec('DROP TABLE IF EXISTS captchas');
  // F4 (Worker B, 20 Dec 2026): additive checksum column for backup files.
  // CREATE TABLE IF NOT EXISTS never adds a column to an existing DB, so add
  // it explicitly, guarded and idempotent — an old DB gains it once, and a
  // DB that already has it is untouched. Never throws on an old DB.
  try {
    const cols = db.prepare('PRAGMA table_info(backups)').all();
    if (!cols.some((c) => c.name === 'sha256')) db.exec('ALTER TABLE backups ADD COLUMN sha256 TEXT');
  } catch { /* checksum storage is best-effort; backups must never break on it */ }
  migrateShops(db);
  // Migration 002 (Phase 5, applied 20 Dec 2026): orders.delivered_at.
  // The deliver handler sets updated_at at the same moment it sets
  // status='delivered', so for existing delivered rows updated_at IS the
  // delivery time — the backfill below is the best available value.
  // Paired code change (Phase 11 wrong-day fix): the deliver handler sets
  // delivered_at on new deliveries, and the admin/shop "delivered today"
  // counts read delivered_at (falling back to created_at when NULL).
  {
    const cols = db.prepare('PRAGMA table_info(orders)').all();
    if (!cols.some((c) => c.name === 'delivered_at')) {
      db.exec('ALTER TABLE orders ADD COLUMN delivered_at INTEGER');
      db.exec("UPDATE orders SET delivered_at = updated_at WHERE status = 'delivered'");
    }
  }
  // D9 (20 Dec 2026): twofa_codes.purpose ('login' | 'restore'). A code
  // minted for a restore step-up must not be usable at login, and a login
  // code must not authorise a restore. Old DBs gain the column once.
  {
    const cols = db.prepare('PRAGMA table_info(twofa_codes)').all();
    if (!cols.some((c) => c.name === 'purpose')) db.exec("ALTER TABLE twofa_codes ADD COLUMN purpose TEXT NOT NULL DEFAULT 'login'");
  }
  // PHASE 13 (20 Dec 2026): orders.idempotency_key — the client-supplied
  // key that makes a repeated order-create return the original order
  // instead of a second order (double-submit, F3). Nullable: orders
  // created without a key store NULL and are unaffected.
  {
    const cols = db.prepare('PRAGMA table_info(orders)').all();
    if (!cols.some((c) => c.name === 'idempotency_key')) db.exec('ALTER TABLE orders ADD COLUMN idempotency_key TEXT');
  }
  // 21 Dec 2026 (notes #5, #17/#18): orders.pickup_lat / pickup_lng —
  // the shop GPS snapshot at order time (note #5) — and
  // orders.delivery_photo — the filename of the photo proving delivery
  // (notes #17/#18, replaces the delivery code entirely). Old DBs gain
  // the columns once; fresh DBs already have them from SCHEMA.
  {
    const cols = db.prepare('PRAGMA table_info(orders)').all();
    if (!cols.some((c) => c.name === 'pickup_lat')) db.exec('ALTER TABLE orders ADD COLUMN pickup_lat REAL');
    if (!cols.some((c) => c.name === 'pickup_lng')) db.exec('ALTER TABLE orders ADD COLUMN pickup_lng REAL');
    if (!cols.some((c) => c.name === 'delivery_photo')) db.exec("ALTER TABLE orders ADD COLUMN delivery_photo TEXT NOT NULL DEFAULT ''");
  }
  backfillSettlements(db);
  // CLOSURE 1 — A7 (20 Dec 2026): users.email_verified_at — NULL until
  // the owner clicks the verification link sent at registration. Old
  // rows gain the column once (NULL = unverified; existing accounts are
  // NOT retro-verified — the admin can see the status and the user can
  // request a link from /api/resend-verification after login).
  {
    const cols = db.prepare('PRAGMA table_info(users)').all();
    if (!cols.some((c) => c.name === 'email_verified_at')) db.exec('ALTER TABLE users ADD COLUMN email_verified_at INTEGER');
  }
  // CLOSURE 1 — A6 (20 Dec 2026): sessions.rotated_at — the last time
  // the session token was rotated (see getSession in src/api.js). Old
  // rows gain the column once, backfilled to created_at so a session
  // created before the deploy rotates on its next use after the
  // half-life, not immediately.
  {
    const cols = db.prepare('PRAGMA table_info(sessions)').all();
    if (!cols.some((c) => c.name === 'rotated_at')) {
      db.exec('ALTER TABLE sessions ADD COLUMN rotated_at INTEGER NOT NULL DEFAULT 0');
      db.exec('UPDATE sessions SET rotated_at = created_at WHERE rotated_at = 0');
    }
  }
  // CLOSURE 1 — F7 (20 Dec 2026): delivery codes are stored ONLY as
  // hashes (orders.delivery_code_hash). The plain-text column is removed:
  // 1) any order whose hash is missing but whose plain code survives gets
  //    its hash computed from the plain code first, so old orders (#1001
  //    delivered, #1002 pending_admin) still verify after the migration;
  // 2) the plain column is dropped; 3) VACUUM rewrites the DB file so no
  //    freed page still carries a plain code. Fresh DBs never have the
  //    column (SCHEMA above). Old backup FILES on disk still contain plain
  //    codes — they are scrubbed once, post-deploy, by
  //    scripts/scrub-delivery-codes.mjs (see runbook); new snapshots never
  //    contain the column (see createSnapshot in src/backup.js).
  {
    const cols = db.prepare('PRAGMA table_info(orders)').all();
    if (cols.some((c) => c.name === 'delivery_code_plain')) {
      const missing = db.prepare("SELECT id, delivery_code_plain FROM orders WHERE (delivery_code_hash IS NULL OR delivery_code_hash='') AND delivery_code_plain <> ''").all();
      for (const row of missing) {
        db.prepare('UPDATE orders SET delivery_code_hash=? WHERE id=?').run(hashCode(row.delivery_code_plain), row.id);
      }
      if (missing.length > 0) console.log(`[db] F7 migration: hashed ${missing.length} plain delivery code(s) before dropping the column`);
      db.exec('ALTER TABLE orders DROP COLUMN delivery_code_plain');
      db.exec('VACUUM');
    }
  }
  // PHASE 13 (20 Dec 2026): uniqueness backstops for the anti-fraud fixes.
  // Guarded + best-effort on purpose: a live DB that already contains
  // duplicate referral codes (or two referral rewards for one courier)
  // must still boot — the application-level checks in src/api.js enforce
  // the rules for new rows, and the warning names the index that could
  // not be created so the duplicates can be cleaned up by hand. Fresh
  // DBs always get all five indexes from this block. (Stage 1, D-17:
  // the fourth index is the backstop for one active order per courier —
  // a live DB with a courier already holding two active orders boots
  // fine and warns; the 409 guard in src/api.js enforces the rule for
  // new assignments. Stage 1, Q1–Q5: the fifth index is one first-week
  // reward per courier.)
  for (const [label, sql] of [
    ['idempotency', 'CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency ON orders(shop_id, idempotency_key) WHERE idempotency_key IS NOT NULL'],
    ['referral-code', "CREATE UNIQUE INDEX IF NOT EXISTS idx_couriers_referral_code ON couriers(referral_code) WHERE referral_code <> ''"],
    ['one-referral', "CREATE UNIQUE INDEX IF NOT EXISTS idx_rewards_one_referral ON rewards(courier_id) WHERE kind='referral'"],
    ['one-active-order', "CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_one_active_per_courier ON orders(courier_id) WHERE status IN ('assigned','arrived_shop','picked_up','arrived_customer')"],
    ['one-first-week', "CREATE UNIQUE INDEX IF NOT EXISTS idx_rewards_one_first_week ON rewards(courier_id) WHERE kind='first_week'"],
  ]) {
    try { db.exec(sql); } catch (e) { console.warn(`[db] Phase 13 unique index not created (${label}):`, e.message); }
  }
  // Additive migration: notification kind + order code (patch 03).
  // Idempotent; fresh DBs already have the columns from SCHEMA.
  {
    const cols = db.prepare('PRAGMA table_info(notifications)').all();
    const has = (name) => cols.some((c) => c.name === name);
    if (!has('kind')) db.exec("ALTER TABLE notifications ADD COLUMN kind TEXT NOT NULL DEFAULT ''");
    if (!has('order_code')) db.exec("ALTER TABLE notifications ADD COLUMN order_code TEXT NOT NULL DEFAULT ''");
  }
  // Additive migration: courier commune + offer/accept counters (patch 04).
  // Idempotent; fresh DBs already have the columns from SCHEMA.
  // NOTE: the older cancels_week / cancels_week_start columns are DEAD —
  // no code ever reads or writes them. cancelsThisWeek is computed from
  // order_events (the same query the cancel handler already uses), so the
  // dead columns are left untouched rather than removed.
  {
    const cols = db.prepare('PRAGMA table_info(couriers)').all();
    const has = (name) => cols.some((c) => c.name === name);
    if (!has('commune')) db.exec("ALTER TABLE couriers ADD COLUMN commune TEXT NOT NULL DEFAULT ''");
    if (!has('offered_count')) db.exec('ALTER TABLE couriers ADD COLUMN offered_count INTEGER NOT NULL DEFAULT 0');
    if (!has('accepted_count')) db.exec('ALTER TABLE couriers ADD COLUMN accepted_count INTEGER NOT NULL DEFAULT 0');
  }
  // Additive migration: cancelling courier on order_events (cancel-fix PR 9).
  // Idempotent; fresh DBs already have the column from SCHEMA.
  // Before this, the 5/week tally joined on the order's CURRENT courier_id,
  // but the courier-cancel handler sets courier_id=NULL — so a courier's own
  // cancel never counted and the 429 CANCEL_LIMIT could never trigger from
  // the courier endpoint. The event now records who cancelled, and the
  // tally counts the canceller's own 'cancelled' events. Events written
  // before this migration have courier_id NULL and stay uncounted — the
  // tally counts cancels from this deployment onward; no history rewrite.
  // NOTE: the index is created HERE, not in SCHEMA — SCHEMA runs before
  // this migration, so an index on the new column inside SCHEMA would kill
  // the boot on an old DB ("no such column"). (Caught by complete-all.mjs.)
  {
    const cols = db.prepare('PRAGMA table_info(order_events)').all();
    const has = (name) => cols.some((c) => c.name === name);
    if (!has('courier_id')) db.exec('ALTER TABLE order_events ADD COLUMN courier_id TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_events_courier_cancel ON order_events(courier_id, status, at)');
  }
  return db;
}

// Additive migration, idempotent, runs on every open (fresh DBs already
// have the columns from SCHEMA above, so this is a no-op for them).
// 1) Adds shops.is_open / logo_url / register_document when missing.
// 2) Makes shops.lat / shops.lng nullable: the Merchant app collects shop
//    GPS AFTER signup (updateShopLocation step), so registration must not
//    require GPS. SQLite cannot drop NOT NULL with ALTER TABLE, so the
//    table is rebuilt (copy -> drop -> rename) only when lat is still
//    NOT NULL. Existing rows keep their GPS values.
// (Phase 3 patch 02, adapted 20 Dec 2026: the openDb call site moved
// below the F4 sha256 block in main; the function itself is unchanged.)
function migrateShops(db) {
  const cols = db.prepare('PRAGMA table_info(shops)').all();
  const has = (name) => cols.some((c) => c.name === name);
  const latCol = cols.find((c) => c.name === 'lat');
  if (latCol && latCol.notnull === 1) {
    // A table rebuild must run with FK enforcement OFF: DROP TABLE shops
    // fails with FOREIGN KEY constraint failed while any order references
    // a shop (orders.shop_id -> shops.id) and FKs are ON. This is the
    // documented SQLite rebuild pattern: disable FKs, rebuild, re-enable,
    // then prove nothing was orphaned with foreign_key_check. (Caught by
    // the migration test, 20 Dec 2026: the first version crashed the
    // server at boot on any DB that already had a shop with orders.)
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(`CREATE TABLE shops_new (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
        trade_name TEXT NOT NULL,
        shop_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        street TEXT NOT NULL,
        address_details TEXT NOT NULL DEFAULT '',
        commune TEXT NOT NULL,
        wilaya TEXT NOT NULL DEFAULT 'Oran',
        lat REAL,
        lng REAL,
        open_hours TEXT NOT NULL DEFAULT '',
        register_number TEXT NOT NULL DEFAULT '',
        specialty TEXT NOT NULL DEFAULT 'fastfood',
        is_open INTEGER NOT NULL DEFAULT 1,
        logo_url TEXT NOT NULL DEFAULT '',
        register_document TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','suspended')),
        created_at INTEGER NOT NULL
      )`);
      db.exec(`INSERT INTO shops_new (id, user_id, trade_name, shop_name, phone, street, address_details, commune, wilaya, lat, lng, open_hours, register_number, specialty, status, created_at)
        SELECT id, user_id, trade_name, shop_name, phone, street, '' AS address_details, commune, wilaya, lat, lng, open_hours, register_number, specialty, status, created_at FROM shops`);
      db.exec('DROP TABLE shops');
      db.exec('ALTER TABLE shops_new RENAME TO shops');
      db.exec('CREATE INDEX IF NOT EXISTS idx_shops_status ON shops(status)');
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
    const bad = db.prepare('PRAGMA foreign_key_check').all();
    if (bad.length > 0) throw new Error('shops rebuild broke foreign keys: ' + JSON.stringify(bad.slice(0, 5)));
  } else {
    if (!has('is_open')) db.exec('ALTER TABLE shops ADD COLUMN is_open INTEGER NOT NULL DEFAULT 1');
    if (!has('logo_url')) db.exec("ALTER TABLE shops ADD COLUMN logo_url TEXT NOT NULL DEFAULT ''");
  
    if (!has('register_document')) db.exec("ALTER TABLE shops ADD COLUMN register_document TEXT NOT NULL DEFAULT ''");
    // 2 Jan 2027 (PR merchant-address-details): the Merchant app sends the
    // shop's precise finding details ("Adresse exacte et repère") as
    // address_details — stored as its own column, never appended to street.
    if (!has('address_details')) db.exec("ALTER TABLE shops ADD COLUMN address_details TEXT NOT NULL DEFAULT '');
  }
}

export function nextOrderNumber(db) {
  const row = db.prepare('SELECT MAX(number) AS m FROM orders').get();
  return (row?.m || 1000) + 1;
}

export function audit(db, userId, action, target = '', details = '') {
  db.prepare('INSERT INTO audit_logs (id, user_id, action, target, details, at) VALUES (?,?,?,?,?,?)')
    .run(randomId('a_'), userId, action, target, details, Date.now());
}

import { randomId, hashCode, PRICE_PER_KM, MIN_DELIVERY } from './util.js';
import { cache } from './cache.js';

// 22 Dec 2026 (admin prices): read the saved delivery price, or the
// defaults when nothing was ever saved. Returns { per_km, min_fee }.
// Cached 60 s (see src/cache.js): the price is read on EVERY order
// creation and changes only when the admin edits it, so a short cache
// removes a DB round-trip from the hottest write path.
export function getDeliveryPrices(db) {
  const cached = cache.get('delivery-prices');
  if (cached) return cached;
  const row = db.prepare('SELECT per_km, min_fee FROM delivery_prices WHERE id=1').get();
  const prices = row ? { per_km: row.per_km, min_fee: row.min_fee } : { per_km: PRICE_PER_KM, min_fee: MIN_DELIVERY };
  cache.set('delivery-prices', prices, 60000);
  return prices;
}

// 22 Dec 2026 (admin prices): save the delivery price (single row, id=1).
// Callers validate first (per_km > 0, min_fee >= 0, sane caps).
// Invalidates the cache, so the next order creation reads the new price.
export function setDeliveryPrices(db, perKm, minFee) {
  db.prepare(`INSERT INTO delivery_prices (id, per_km, min_fee, updated_at) VALUES (1,?,?,?)
    ON CONFLICT(id) DO UPDATE SET per_km=excluded.per_km, min_fee=excluded.min_fee, updated_at=excluded.updated_at`)
    .run(perKm, minFee, Date.now());
  cache.invalidate('delivery-prices');
}
