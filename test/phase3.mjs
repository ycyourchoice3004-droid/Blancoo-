// Blancoo Phase 3 security regression tests — Worker 3, 20 Dec 2026.
// Run: npm test   (from the repo root)
//  P3-1  CSRF token is an HMAC keyed by SESSION_SECRET (not bare SHA-256
//        of the session id).
//  P3-2  Courier registration with a path-traversal document kind
//        ('../../../tmp/phase3-evil') stores nothing outside the upload
//        dir and stores only known document kinds.
//  P3-3  Restore rejects a snapshot carrying an unknown / injected
//        column name, and the database is unchanged afterwards.
//  P3-4  The admin documents endpoint returns the courier name in JSON
//        (the UI renders it with esc()); the served /app.js never
//        interpolates a user name into an onclick JS string.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac } from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-'));
const DB = path.join(TMP, 'test.db');
const UPLOADS = path.join(TMP, 'uploads');
const BACKUPS = path.join(TMP, 'backups');
const PORT = 3459;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.UPLOAD_DIR = UPLOADS;
process.env.BACKUP_DIR = BACKUPS;
process.env.SESSION_SECRET = 'phase3-test-secret';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

const jars = new Map();
async function req(role, method, p, body = null, { captcha = false, forwardedFor = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  const jar = jars.get(role);
  if (jar?.cookie) headers.Cookie = jar.cookie;
  if (jar?.csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  let res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : null });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) jars.set(role, { ...jar, cookie: setCookie.split(';')[0] });
  let data = await res.json().catch(() => ({}));
  if (captcha && data.error === 'CAPTCHA_REQUIRED') {
    const h2 = {};
    if (forwardedFor) h2['X-Forwarded-For'] = forwardedFor;
    const c = await (await fetch(BASE + '/api/captcha', { headers: h2 })).json();
    const ans = solveCaptcha(c.id);
    return req(role, method, p, { ...body, captchaId: c.id, captchaAnswer: ans }, { captcha: false, forwardedFor });
  }
  return { status: res.status, data };
}
function solveCaptcha(id) {
  const db = new DatabaseSync(DB, { readOnly: true });
  const row = db.prepare('SELECT answer_hash FROM captchas WHERE id=?').get(id);
  db.close();
  if (!row) throw new Error('captcha row not found: ' + id);
  const [salt, h] = row.answer_hash.split('$');
  for (let ans = -7; ans <= 18; ans++) {
    if (createHash('sha256').update(salt + ':' + String(ans)).digest('hex') === h) return ans;
  }
  throw new Error('could not brute-force captcha answer');
}
function readCodeFromOutbox(email) {
  const files = fs.readdirSync('./data/outbox').sort();
  for (let i = files.length - 1; i >= 0; i--) {
    const j = JSON.parse(fs.readFileSync(path.join('./data/outbox', files[i]), 'utf8'));
    if (j.to === email) {
      const m = j.text.match(/(\d{6})/);
      if (m) return m[1];
    }
  }
  throw new Error('no code in outbox for ' + email);
}
async function loginAs(role, email, password) {
  const r = await req(role, 'POST', '/api/login', { email, password }, { captcha: true });
  if (r.data.need2fa) {
    const code = readCodeFromOutbox(email);
    const r2 = await req(role, 'POST', '/api/login/2fa', { twofaId: r.data.twofaId, code });
    check(`login ${role} (2FA)`, r2.status === 200, JSON.stringify(r2.data));
    return r2;
  }
  check(`login ${role}`, r.status === 200, JSON.stringify(r.data));
  return r;
}
async function authed(role) {
  const me = await req(role, 'GET', '/api/me');
  if (me.data?.user?.csrf) jars.set(role, { ...jars.get(role), csrf: me.data.user.csrf });
  return me;
}
// minimal JPEG bytes (magic bytes only — the server checks bytes, not pixels)
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const KNOWN_KINDS = ['id', 'vehicle_photo', 'bag_photo', 'licence', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie'];

// ---- P3-1: CSRF token is HMAC(SESSION_SECRET) — no server needed ----
{
  const { makeCsrfToken } = await import('../src/security.js');
  const got = makeCsrfToken('se_testsessionid');
  const expected = createHmac('sha256', 'phase3-test-secret').update('se_testsessionid:csrf').digest('hex').slice(0, 32);
  const bare = createHash('sha256').update('se_testsessionid:csrf').digest('hex').slice(0, 32);
  check('P3-1 CSRF token is HMAC keyed by SESSION_SECRET', got === expected && got !== bare);
}

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  let r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'AdminPass123!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin@blancoo.dz', 'AdminPass123!');
  await authed('admin');

  // ---- P3-2: traversal document kind at courier registration ----
  const docs = KNOWN_KINDS.map(kind => ({ kind, data: jpegB64 }));
  docs.push({ kind: '../../../tmp/phase3-evil', data: jpegB64 });
  docs.push({ kind: 'id', data: jpegB64 }); // duplicate known kind: last wins, still known
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: "X');alert(1);//", email: 'evil-courier@blancoo.dz', phone: '0550999888',
    password: 'CourierPass123!', vehicle: 'motorbike', commune: 'Oran', documents: docs,
  }, { captcha: true });
  check('P3-2 register with traversal kind still succeeds (kind ignored)', r.status === 200, JSON.stringify(r.data));
  const escaped = fs.readdirSync('/tmp').filter(f => f.startsWith('phase3-evil'));
  check('P3-2 no file escaped the upload dir', escaped.length === 0, escaped.join(','));
  const storedFiles = fs.existsSync(UPLOADS) ? fs.readdirSync(UPLOADS) : [];
  check('P3-2 stored filenames are safe basenames', storedFiles.every(f => /^[A-Za-z0-9_-]+\.(jpeg|png|webp)$/.test(f)), storedFiles.join(','));
  const db = new DatabaseSync(DB, { readOnly: true });
  const storedKinds = db.prepare('SELECT kind FROM courier_documents').all().map(x => x.kind);
  db.close();
  check('P3-2 only known document kinds stored', storedKinds.length > 0 && storedKinds.every(k => KNOWN_KINDS.includes(k)), storedKinds.join(','));

  // ---- P3-4: documents endpoint returns the name in JSON; /app.js is clean ----
  const accounts = await req('admin', 'GET', '/api/admin/accounts?role=courier');
  const courierUser = accounts.data.items.find(u => u.email === 'evil-courier@blancoo.dz');
  check('P3-4 courier in admin list', !!courierUser);
  const docRes = await req('admin', 'GET', `/api/admin/accounts/${courierUser.id}/documents`);
  check('P3-4 documents endpoint returns the courier name in JSON', docRes.status === 200 && docRes.data.name === "X');alert(1);//", JSON.stringify(docRes.data).slice(0, 200));
  const appJs = await (await fetch(BASE + '/app.js')).text();
  // CSP-safe form: act('adminDocuments', u.id) — id only, no name argument.
  check('P3-4 served app.js passes only the id to adminDocuments', appJs.includes("act('adminDocuments', u.id)") && !appJs.includes("act('adminDocuments', u.id,"));

  // ---- P3-3: restore rejects an injected snapshot column ----
  const { createSnapshot, restoreSnapshot } = await import('../src/backup.js');
  const { openDb } = await import('../src/db.js');
  const live = openDb(DB);
  const usersBefore = live.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const snap = createSnapshot(live);
  snap.tables.users[0]['x) VALUES (1); DROP TABLE users; --'] = 'pwn';
  let threw = null;
  try { restoreSnapshot(live, snap); } catch (e) { threw = e; }
  check('P3-3 restore rejects injected snapshot column', !!threw && /BACKUP_INVALID/.test(threw.message), threw ? threw.message : 'no throw');
  const usersAfter = live.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  check('P3-3 database unchanged after rejected restore', usersAfter === usersBefore, `${usersBefore} -> ${usersAfter}`);
  live.close();
} catch (e) {
  failures++;
  console.error('FAIL  phase3 test crashed', e);
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

if (failures > 0) { console.error(`${failures} Phase 3 check(s) FAILED`); process.exit(1); }
console.log('Phase 3 checks: all passed');
process.exit(0);
