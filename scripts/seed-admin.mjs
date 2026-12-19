// Create the first admin account from environment variables.
// Usage: ADMIN_EMAIL=... ADMIN_NAME=... ADMIN_PASSWORD=... node scripts/seed-admin.mjs
// Only works when no admin exists yet.
import { loadEnv } from '../src/util.js';
import { openDb } from '../src/db.js';
import { hashPassword, randomId, config } from '../src/util.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

loadEnv();
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const db = openDb(path.isAbsolute(config.dbPath) ? config.dbPath : path.join(ROOT, config.dbPath));

const email = (process.env.ADMIN_EMAIL || '').toLowerCase();
const name = process.env.ADMIN_NAME || 'Mohamed Aissaoui';
const password = process.env.ADMIN_PASSWORD || '';
if (!email || password.length < 8) {
  console.error('Usage: ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=at-least-8-chars node scripts/seed-admin.mjs');
  process.exit(1);
}
const exists = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='admin'").get().c;
if (exists) { console.error('An admin account already exists. Aborting.'); process.exit(1); }
const id = randomId('u_');
db.prepare('INSERT INTO users (id, role, email, name, phone, password_hash, status, twofa_enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
  .run(id, 'admin', email, name, '', hashPassword(password), 'active', 1, Date.now());
console.log(`Admin created: ${email} (2FA ON — a code is emailed at each login)`);
