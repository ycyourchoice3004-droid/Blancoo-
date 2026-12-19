// Blancoo API — all routes. JSON only. Session = HttpOnly cookie + CSRF header.
// Roles: admin / merchant (shop) / courier. Prices are ALWAYS computed server-side.
import fs from 'node:fs';
import path from 'node:path';
import { config, hashPassword, verifyPassword, makeCode, makeDeliveryCode, hashCode, verifyCode, makeToken, tokenHash, randomId, haversineKm, deliveryPrice, isEmail, isPhone, cleanStr, isNum, inOran, ORAN_COMMUNES } from './util.js';
import { audit, nextOrderNumber } from './db.js';
import { recordSecurityEvent, sourceBlocked, captchaRequired, accountSpacingOk, makeCaptcha, verifyCaptcha, imageBytesOk, MAX_UPLOAD_BYTES, makeCsrfToken, errorLogAllowed } from './security.js';
import { sendMail, codeMail } from './mail.js';
import { writeBackup, listBackupFiles, restoreSnapshot, validateSnapshot } from './backup.js';

const SESSION_DAYS = 7;
const DUMMY_HASH = hashPassword('dummy-password-for-timing');

export function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
export function err(res, status, code, message) { return json(res, status, { ok: false, error: code, message }); }

export async function readBody(req, limit = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('BAD_JSON'); }
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function setSessionCookie(res, token) {
  const secure = config.baseUrl.startsWith('https://') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `blancoo_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}
export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'blancoo_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
}

export function getSession(db, req) {
  const token = parseCookies(req).blancoo_session;
  if (!token) return null;
  const row = db.prepare('SELECT s.*, u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?').get(tokenHash(token));
  if (!row || row.expires_at < Date.now() || row.status === 'suspended') return null;
  return { user: { id: row.user_id, role: row.role, email: row.email, name: row.name, phone: row.phone, status: row.status, must_reset_password: row.must_reset_password, twofa_enabled: row.twofa_enabled }, sessionId: row.id, token };
}

function requireAuth(db, req, res) {
  const s = getSession(db, req);
  if (!s) { err(res, 401, 'UNAUTHORIZED', 'Login required'); return null; }
  if (s.user.must_reset_password) { err(res, 403, 'MUST_RESET_PASSWORD', 'Password reset required'); return null; }
  return s;
}
function requireRole(s, res, ...roles) {
  if (!roles.includes(s.user.role)) { err(res, 403, 'FORBIDDEN', 'Not allowed'); return false; }
  return true;
}
function csrfOk(req, s) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const sent = req.headers['x-csrf-token'];
  return sent && sent === makeCsrfToken(s.sessionId);
}

function pageOf(q) {
  const page = Math.max(1, Number(q.page) || 1);
  return { page, limit: 20, offset: (page - 1) * 20 };
}

function notify(db, userId, title, body, orderId = null) {
  db.prepare('INSERT INTO notifications (id, user_id, title, body, order_id, created_at) VALUES (?,?,?,?,?,?)')
    .run(randomId('n_'), userId, title, body, orderId, Date.now());
}

function addEvent(db, orderId, status, note = '') {
  db.prepare('INSERT INTO order_events (id, order_id, status, note, at) VALUES (?,?,?,?,?)')
    .run(randomId('e_'), orderId, status, note, Date.now());
}

function setOrderStatus(db, order, status, note = '') {
  db.prepare('UPDATE orders SET status=?, updated_at=? WHERE id=?').run(status, Date.now(), order.id);
  addEvent(db, order.id, status, note);
}

// Role-scoped order view: couriers never see customer data or the delivery code
// before they are the assigned courier, and never see the code at all.
function orderView(db, o, viewer) {
  const isCourier = viewer.role === 'courier';
  const assigned = isCourier && o.courier_id === viewer.courierId;
  const shop = db.prepare('SELECT trade_name, shop_name, street, commune FROM shops WHERE id=?').get(o.shop_id);
  const view = {
    id: o.id, number: '#' + o.number, shop_id: o.shop_id,
    shop_name: shop?.shop_name || '', trade_name: shop?.trade_name || '',
    shop_address: shop ? `${shop.trade_name} — ${shop.street}, ${shop.commune}, Oran` : '',
    distance_km: o.distance_km, food_amount: o.food_amount,
    delivery_amount: o.delivery_amount, total_amount: o.total_amount,
    items: JSON.parse(o.items || '[]'), notes: o.notes, prep_minutes: o.prep_minutes,
    status: o.status, created_at: o.created_at, updated_at: o.updated_at,
    courier_id: o.courier_id || null,
  };
  if (!isCourier || assigned) {
    view.customer_name = o.customer_name; view.customer_surname = o.customer_surname;
    view.customer_phone = o.customer_phone; view.customer_address = o.customer_address;
    view.customer_commune = o.customer_commune; view.customer_lat = o.customer_lat; view.customer_lng = o.customer_lng;
  }
  // The plain code is stored so the shop (who gives it to the customer) and the
  // admin can see it again later. It is NEVER shown to a courier: the courier
  // must type the code the customer gives them, and the server checks the hash.
  if (viewer.role !== 'courier') view.delivery_code = o.delivery_code_plain || null;
  return view;
}

function saveUpload(kind, b64) {
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > MAX_UPLOAD_BYTES) throw new Error('FILE_TOO_LARGE');
  const ext = imageBytesOk(buf);
  if (!ext) throw new Error('IMAGE_INVALID');
  fs.mkdirSync(config.uploadDir, { recursive: true });
  const name = `${randomId(kind + '_')}.${ext}`;
  fs.writeFileSync(path.join(config.uploadDir, name), buf);
  return name;
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
export async function handleApi(db, req, res, url) {
  const p = url.pathname;
  const q = Object.fromEntries(url.searchParams);
  const source = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
  try {
    // ---- public ----
    if (p === '/api/health' && req.method === 'GET') return json(res, 200, { ok: true, app: 'blancoo-server', time: new Date().toISOString() });
    if (p === '/api/setup-needed' && req.method === 'GET') {
      const c = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='admin'").get().c;
      return json(res, 200, { ok: true, needed: c === 0 });
    }
    if (p === '/api/communes' && req.method === 'GET') return json(res, 200, { ok: true, communes: ORAN_COMMUNES });
    if (p === '/api/captcha' && req.method === 'GET') return json(res, 200, { ok: true, ...makeCaptcha() });
    if (p === '/api/log-error' && req.method === 'POST') {
      const b = await readBody(req);
      if (!errorLogAllowed(db)) return err(res, 429, 'ERROR_LOG_FULL', 'Too many error reports');
      db.prepare('INSERT INTO error_logs (id, message, line, device, at) VALUES (?,?,?,?,?)')
        .run(randomId('er_'), cleanStr(b.message, 500), cleanStr(b.line, 200), cleanStr(b.device, 200), Date.now());
      return json(res, 200, { ok: true });
    }

    // ---- first admin setup (only when no admin exists) ----
    if (p === '/api/setup-admin' && req.method === 'POST') {
      const b = await readBody(req);
      const exists = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='admin'").get().c;
      if (exists) return err(res, 403, 'ADMIN_EXISTS', 'An admin account already exists');
      if (!isEmail(b.email) || !b.name || !b.password || b.password.length < 8) {
        return err(res, 400, 'INVALID_INPUT', 'Email, name and a password of 8+ characters are required');
      }
      const id = randomId('u_');
      db.prepare('INSERT INTO users (id, role, email, name, phone, password_hash, status, twofa_enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, 'admin', b.email.toLowerCase(), cleanStr(b.name, 100), cleanStr(b.phone || ''), hashPassword(b.password), 'active', 1, Date.now());
      audit(db, id, 'setup_admin', b.email);
      return json(res, 200, { ok: true, message: 'Admin account created. Two-factor authentication is ON: a code will be emailed at each login.' });
    }

    // ---- register (merchant / courier only; documents validated BEFORE the account is created) ----
    if (p === '/api/register' && req.method === 'POST') {
      const b = await readBody(req);
      if (sourceBlocked(db, source)) return err(res, 429, 'SOURCE_BLOCKED', 'Too many attempts from this network. Try again in 15 minutes.');
      if (captchaRequired(db, source) && !verifyCaptcha(b.captchaId, b.captchaAnswer)) {
        return json(res, 429, { ok: false, error: 'CAPTCHA_REQUIRED', message: 'Solve the CAPTCHA to continue' });
      }
      if (!['merchant', 'courier'].includes(b.role)) return err(res, 400, 'INVALID_ROLE', 'Role must be merchant or courier');
      if (!isEmail(b.email) || !b.name || !b.password || b.password.length < 8 || !isPhone(b.phone || '')) {
        return err(res, 400, 'INVALID_INPUT', 'Email, name, phone and a password of 8+ characters are required');
      }
      const email = b.email.toLowerCase();
      if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return err(res, 409, 'EMAIL_TAKEN', 'This email is already registered');
      // Validate everything (including document bytes) before creating the account.
      let shop = null, courier = null, docs = [];
      if (b.role === 'merchant') {
        if (!b.trade_name || b.trade_name.trim().length < 2) return err(res, 400, 'INVALID_INPUT', 'Trade name is required (2+ characters)');
        if (!b.shop_name || !b.street || !ORAN_COMMUNES.includes(b.commune)) return err(res, 400, 'INVALID_INPUT', 'Shop name, street and an Oran commune are required');
        if (!isNum(b.lat) || !isNum(b.lng) || !inOran(b.lat, b.lng)) return err(res, 400, 'GPS_OUT_OF_ORAN', 'The exact shop GPS location is mandatory and must be inside Oran');
        shop = b;
      } else {
        if (!['motorbike', 'car', 'bicycle'].includes(b.vehicle)) return err(res, 400, 'INVALID_INPUT', 'Vehicle is required (motorbike, car or bicycle)');
        const need = ['id', 'vehicle_photo', 'bag_photo'];
        if (b.vehicle !== 'bicycle') need.push('licence');
        need.push('face_front', 'face_right', 'face_left', 'face_up', 'id_selfie');
        const got = {};
        for (const d of (b.documents || [])) { if (d && d.kind && d.data) got[d.kind] = d.data; }
        for (const k of need) if (!got[k]) return err(res, 400, 'MISSING_DOCUMENT', `Missing document: ${k}`);
        docs = Object.entries(got).map(([kind, data]) => ({ kind, data }));
        courier = b;
      }
      // All validation passed — now store files, then create the account.
      const savedDocs = [];
      try {
        for (const d of docs) savedDocs.push({ kind: d.kind, path: saveUpload(d.kind, d.data) });
      } catch (e) {
        if (e.message === 'IMAGE_INVALID') return err(res, 400, 'IMAGE_INVALID', 'A document is not a real image (JPEG, PNG or WebP only)');
        if (e.message === 'FILE_TOO_LARGE') return err(res, 400, 'FILE_TOO_LARGE', 'A document is larger than 5 MB');
        throw e;
      }
      const userId = randomId('u_');
      db.exec('BEGIN');
      try {
        db.prepare('INSERT INTO users (id, role, email, name, phone, password_hash, status, created_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(userId, b.role, email, cleanStr(b.name, 100), cleanStr(b.phone, 30), hashPassword(b.password), 'pending', Date.now());
        if (shop) {
          const shopId = randomId('s_');
          db.prepare('INSERT INTO shops (id, user_id, trade_name, shop_name, phone, street, commune, lat, lng, open_hours, register_number, specialty, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(shopId, userId, cleanStr(shop.trade_name, 100), cleanStr(shop.shop_name, 100), cleanStr(shop.phone, 30), cleanStr(shop.street, 200), shop.commune, shop.lat, shop.lng, cleanStr(shop.open_hours || ''), cleanStr(shop.register_number || ''), cleanStr(shop.specialty || 'fastfood', 30), 'pending', Date.now());
        } else {
          const courierId = randomId('c_');
          const refCode = 'BLANCOO-' + String(b.phone).replace(/\D/g, '').slice(-4);
          db.prepare('INSERT INTO couriers (id, user_id, name, phone, vehicle, status, referral_code, referred_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
            .run(courierId, userId, cleanStr(courier.name, 100), cleanStr(courier.phone, 30), courier.vehicle, 'pending', refCode, cleanStr(courier.referred_by || ''), Date.now());
          for (const d of savedDocs) {
            db.prepare('INSERT INTO courier_documents (id, courier_id, kind, path, created_at) VALUES (?,?,?,?,?)')
              .run(randomId('d_'), courierId, d.kind, d.path, Date.now());
          }
          if (courier.referred_by) {
            const inviter = db.prepare('SELECT id FROM couriers WHERE referral_code=?').get(courier.referred_by);
            if (inviter) {
              db.prepare('INSERT INTO rewards (id, courier_id, kind, amount, at) VALUES (?,?,?,?,?)')
                .run(randomId('r_'), inviter.id, 'referral', 2000, Date.now());
            }
          }
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      audit(db, userId, 'register', email, b.role);
      const admins = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active'").all();
      for (const a of admins) notify(db, a.id, 'New registration', `${b.role === 'merchant' ? 'Shop' : 'Courier'} ${b.name} is waiting for approval`);
      return json(res, 200, { ok: true, message: 'Registration received. An admin must approve your account before you can log in.' });
    }

    // ---- login (with 2FA step for admins) ----
    if (p === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      if (sourceBlocked(db, source)) return err(res, 429, 'SOURCE_BLOCKED', 'Too many attempts from this network. Try again in 15 minutes.');
      if (captchaRequired(db, source) && !verifyCaptcha(b.captchaId, b.captchaAnswer)) {
        return json(res, 429, { ok: false, error: 'CAPTCHA_REQUIRED', message: 'Solve the CAPTCHA to continue' });
      }
      const email = (b.email || '').toLowerCase();
      const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      const hashToCheck = user ? user.password_hash : DUMMY_HASH; // same work for unknown emails (no enumeration)
      const pwOk = user && verifyPassword(b.password || '', hashToCheck);
      if (!pwOk) {
        recordSecurityEvent(db, source, 'auth_fail', email);
        return err(res, 401, 'BAD_CREDENTIALS', 'Wrong email or password');
      }
      if (!accountSpacingOk(db, email)) return err(res, 429, 'TOO_FAST', 'Wait a few seconds and try again');
      if (user.status !== 'active') return err(res, 403, 'ACCOUNT_NOT_ACTIVE', 'Your account is waiting for admin approval');
      if (user.must_reset_password) return err(res, 403, 'MUST_RESET_PASSWORD', 'Reset your password first');
      if (user.role === 'admin' && (user.twofa_enabled || config.admin2fa)) {
        const code = makeCode();
        const rowId = randomId('t_');
        db.prepare('UPDATE twofa_codes SET used=1 WHERE user_id=? AND used=0').run(user.id);
        db.prepare('INSERT INTO twofa_codes (id, user_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)')
          .run(rowId, user.id, hashCode(code), Date.now() + 30 * 60 * 1000, Date.now());
        const { title, body } = codeMail('2fa', code, 30);
        await sendMail(user.email, title, body);
        return json(res, 200, { ok: true, need2fa: true, twofaId: rowId });
      }
      return finishLogin(db, res, user);
    }

    if (p === '/api/login/2fa' && req.method === 'POST') {
      const b = await readBody(req);
      const row = db.prepare('SELECT * FROM twofa_codes WHERE id=? AND used=0').get(b.twofaId || '');
      if (!row || row.expires_at < Date.now()) return err(res, 401, 'CODE_EXPIRED', 'The code expired. Log in again to get a new one.');
      if (row.attempts >= 5) { db.prepare('UPDATE twofa_codes SET used=1 WHERE id=?').run(row.id); return err(res, 401, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Log in again.'); }
      if (!verifyCode(String(b.code || ''), row.code_hash)) {
        db.prepare('UPDATE twofa_codes SET attempts=attempts+1 WHERE id=?').run(row.id);
        recordSecurityEvent(db, source, 'auth_fail', '2fa');
        return err(res, 401, 'BAD_CODE', 'Wrong code');
      }
      db.prepare('UPDATE twofa_codes SET used=1 WHERE id=?').run(row.id);
      const user = db.prepare('SELECT * FROM users WHERE id=?').get(row.user_id);
      return finishLogin(db, res, user);
    }

    // ---- password reset ----
    if (p === '/api/request-reset' && req.method === 'POST') {
      const b = await readBody(req);
      const email = (b.email || '').toLowerCase();
      const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      // Identical response whether the email exists or not.
      if (user) {
        const hour = db.prepare('SELECT COUNT(*) AS c FROM password_resets WHERE user_id=? AND created_at>=?').get(user.id, Date.now() - 3600 * 1000).c;
        const last = db.prepare('SELECT MAX(created_at) AS l FROM password_resets WHERE user_id=?').get(user.id)?.l || 0;
        if (hour < 5 && Date.now() - last > 60 * 1000) {
          const code = makeCode();
          db.prepare('UPDATE password_resets SET used=1 WHERE user_id=? AND used=0').run(user.id);
          db.prepare('INSERT INTO password_resets (id, user_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)')
            .run(randomId('pr_'), user.id, hashCode(code), Date.now() + 15 * 60 * 1000, Date.now());
          const { title, body } = codeMail('reset', code, 15);
          await sendMail(user.email, title, body);
        }
      }
      return json(res, 200, { ok: true, message: 'If this email is registered, a code was sent.' });
    }
    if (p === '/api/reset-password' && req.method === 'POST') {
      const b = await readBody(req);
      const email = (b.email || '').toLowerCase();
      const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      const row = user ? db.prepare('SELECT * FROM password_resets WHERE user_id=? AND used=0 ORDER BY created_at DESC LIMIT 1').get(user.id) : null;
      if (!row || row.expires_at < Date.now()) return err(res, 401, 'CODE_EXPIRED', 'The code expired or is invalid');
      if (row.attempts >= 5) { db.prepare('UPDATE password_resets SET used=1 WHERE id=?').run(row.id); return err(res, 401, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes'); }
      if (!verifyCode(String(b.code || ''), row.code_hash)) {
        db.prepare('UPDATE password_resets SET attempts=attempts+1 WHERE id=?').run(row.id);
        return err(res, 401, 'BAD_CODE', 'Wrong code');
      }
      if (!b.newPassword || b.newPassword.length < 8) return err(res, 400, 'INVALID_INPUT', 'New password must be 8+ characters');
      db.prepare('UPDATE password_resets SET used=1 WHERE id=?').run(row.id);
      db.prepare('UPDATE users SET password_hash=?, must_reset_password=0 WHERE id=?').run(hashPassword(b.newPassword), user.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id); // old sessions end
      audit(db, user.id, 'reset_password', email);
      return json(res, 200, { ok: true, message: 'Password changed. Log in again.' });
    }

    // ---- authenticated routes below ----
    const s = requireAuth(db, req, res);
    if (!s) return;
    const me = s.user;
    if (req.method !== 'GET' && !csrfOk(req, s)) return err(res, 403, 'BAD_CSRF', 'Invalid request token');
    const shopRow = me.role === 'merchant' ? db.prepare('SELECT * FROM shops WHERE user_id=?').get(me.id) : null;
    const courierRow = me.role === 'courier' ? db.prepare('SELECT * FROM couriers WHERE user_id=?').get(me.id) : null;
    const viewer = { role: me.role, courierId: courierRow?.id, shopId: shopRow?.id };

    // Role-prefix guards: a wrong role gets a clear 403, not a misleading 404.
    if (p.startsWith('/api/admin/') && me.role !== 'admin') return err(res, 403, 'FORBIDDEN', 'Admin only');
    if (p.startsWith('/api/courier/') && me.role !== 'courier') return err(res, 403, 'FORBIDDEN', 'Courier only');
    if ((p.startsWith('/api/shop/') || p.startsWith('/api/orders') || p.startsWith('/api/customers')) && me.role !== 'merchant') return err(res, 403, 'FORBIDDEN', 'Shop only');

    if (p === '/api/me' && req.method === 'GET') {
      return json(res, 200, { ok: true, user: { ...me, csrf: makeCsrfToken(s.sessionId) }, shop: shopRow, courier: courierRow });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      db.prepare('DELETE FROM sessions WHERE id=?').run(s.sessionId);
      clearSessionCookie(res);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/change-password' && req.method === 'POST') {
      const b = await readBody(req);
      const u = db.prepare('SELECT * FROM users WHERE id=?').get(me.id);
      if (!verifyPassword(b.current || '', u.password_hash)) return err(res, 401, 'BAD_CREDENTIALS', 'Current password is wrong');
      if (!b.next || b.next.length < 8) return err(res, 400, 'INVALID_INPUT', 'New password must be 8+ characters');
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(b.next), me.id);
      db.prepare('DELETE FROM sessions WHERE user_id=? AND id<>?').run(me.id, s.sessionId);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/toggle-2fa' && req.method === 'POST') {
      const b = await readBody(req);
      if (me.role !== 'admin') return err(res, 403, 'FORBIDDEN', 'Two-factor authentication is for the admin account');
      const u = db.prepare('SELECT * FROM users WHERE id=?').get(me.id);
      if (!verifyPassword(b.password || '', u.password_hash)) return err(res, 401, 'BAD_CREDENTIALS', 'Password is wrong');
      db.prepare('UPDATE users SET twofa_enabled=? WHERE id=?').run(b.enabled ? 1 : 0, me.id);
      return json(res, 200, { ok: true, twofa_enabled: !!b.enabled });
    }
    if (p === '/api/notifications' && req.method === 'GET') {
      const { page, limit, offset } = pageOf(q);
      const rows = db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(me.id, limit, offset);
      const unread = db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id=? AND is_read=0').get(me.id).c;
      return json(res, 200, { ok: true, page, unread, items: rows });
    }
    if (p.startsWith('/api/notifications/') && p.endsWith('/read') && req.method === 'POST') {
      const id = p.split('/')[3];
      db.prepare('UPDATE notifications SET is_read=1 WHERE id=? AND user_id=?').run(id, me.id);
      return json(res, 200, { ok: true });
    }

    // ---- support tickets (all roles) ----
    if (p === '/api/support/tickets' && req.method === 'GET') {
      const { page, limit, offset } = pageOf(q);
      const rows = me.role === 'admin'
        ? db.prepare('SELECT * FROM tickets ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset)
        : db.prepare('SELECT * FROM tickets WHERE user_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(me.id, limit, offset);
      return json(res, 200, { ok: true, page, items: rows });
    }
    if (p === '/api/support/tickets' && req.method === 'POST') {
      const b = await readBody(req);
      const id = randomId('tk_');
      db.prepare('INSERT INTO tickets (id, user_id, role, kind, order_id, subject, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, me.id, me.role, cleanStr(b.kind || 'other', 50), b.orderId || null, cleanStr(b.subject || b.message || 'Support', 200), Date.now());
      if (b.message) db.prepare('INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, body, at) VALUES (?,?,?,?,?,?)')
        .run(randomId('tm_'), id, me.id, me.role, cleanStr(b.message, 2000), Date.now());
      const admins = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active'").all();
      for (const a of admins) notify(db, a.id, 'New support ticket', `${me.name}: ${cleanStr(b.subject || b.kind || '', 100)}`, b.orderId || null);
      return json(res, 200, { ok: true, id });
    }
    if (p.match(/^\/api\/support\/tickets\/[^/]+\/messages$/) && req.method === 'GET') {
      const id = p.split('/')[4];
      const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(id);
      if (!t || (me.role !== 'admin' && t.user_id !== me.id)) return err(res, 404, 'NOT_FOUND', 'Ticket not found');
      const msgs = db.prepare('SELECT * FROM ticket_messages WHERE ticket_id=? ORDER BY at').all(id);
      return json(res, 200, { ok: true, ticket: t, messages: msgs });
    }
    if (p.match(/^\/api\/support\/tickets\/[^/]+\/messages$/) && req.method === 'POST') {
      const id = p.split('/')[4];
      const b = await readBody(req);
      const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(id);
      if (!t || (me.role !== 'admin' && t.user_id !== me.id)) return err(res, 404, 'NOT_FOUND', 'Ticket not found');
      if (!b.body) return err(res, 400, 'INVALID_INPUT', 'Message is empty');
      db.prepare('INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, body, at) VALUES (?,?,?,?,?,?)')
        .run(randomId('tm_'), id, me.id, me.role, cleanStr(b.body, 2000), Date.now());
      const other = me.role === 'admin' ? t.user_id : db.prepare("SELECT id FROM users WHERE role='admin' AND status='active' LIMIT 1").get()?.id;
      if (other) notify(db, other, 'Support reply', cleanStr(b.body, 100), t.order_id);
      return json(res, 200, { ok: true });
    }
    if (p.match(/^\/api\/support\/tickets\/[^/]+\/close$/) && req.method === 'POST') {
      if (!requireRole(s, res, 'admin')) return;
      const id = p.split('/')[4];
      db.prepare("UPDATE tickets SET status='closed' WHERE id=?").run(id);
      return json(res, 200, { ok: true });
    }

    // ================= MERCHANT =================
    if (me.role === 'merchant') {
      if (p === '/api/shop/stats' && req.method === 'GET') {
        const day = Date.now() - 86400 * 1000;
        const orders = db.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(total_amount),0) AS t FROM orders WHERE shop_id=?').get(shopRow.id);
        const today = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE shop_id=? AND created_at>=? AND status='delivered'").get(shopRow.id, day);
        const active = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE shop_id=? AND status IN ('pending_admin','searching','assigned','arrived_shop','picked_up','arrived_customer')").get(shopRow.id).c;
        return json(res, 200, { ok: true, shop: shopRow, orders: orders.c, revenue: orders.t, deliveredToday: today.c, activeOrders: active });
      }
      if (p === '/api/shop/wallet' && req.method === 'GET') {
        const rows = db.prepare("SELECT * FROM orders WHERE shop_id=? AND status='delivered' ORDER BY created_at DESC LIMIT 20").all(shopRow.id);
        const food = db.prepare("SELECT COALESCE(SUM(food_amount),0) AS f, COALESCE(SUM(delivery_amount),0) AS d FROM orders WHERE shop_id=? AND status='delivered'").get(shopRow.id);
        return json(res, 200, { ok: true, foodOwedToShop: food.f, blancooFees: food.d, items: rows.map(o => ({ number: '#' + o.number, food_amount: o.food_amount, delivery_amount: o.delivery_amount, total: o.total_amount, at: o.created_at })) });
      }
      if (p === '/api/orders' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        let rows = db.prepare('SELECT * FROM orders WHERE shop_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(shopRow.id, limit, offset);
        if (q.status) rows = rows.filter(r => r.status === q.status);
        return json(res, 200, { ok: true, page, items: rows.map(o => orderView(db, o, viewer)) });
      }
      if (p === '/api/orders' && req.method === 'POST') {
        const b = await readBody(req);
        if (shopRow.status !== 'approved') return err(res, 403, 'SHOP_NOT_APPROVED', 'Your shop must be approved by the admin first');
        if (!b.customer_name || !isPhone(b.customer_phone || '') || !b.customer_address || !ORAN_COMMUNES.includes(b.customer_commune)) {
          return err(res, 400, 'INVALID_INPUT', 'Customer name, phone, address and an Oran commune are required');
        }
        if (!isNum(b.customer_lat) || !isNum(b.customer_lng) || !inOran(b.customer_lat, b.customer_lng)) {
          return err(res, 400, 'GPS_OUT_OF_ORAN', 'Customer location must be inside Oran');
        }
        const food = Math.round(Number(b.food_amount));
        if (!isNum(food) || food <= 0) return err(res, 400, 'INVALID_INPUT', 'Food price must be a positive number');
        const distance = haversineKm(shopRow.lat, shopRow.lng, b.customer_lat, b.customer_lng);
        const delivery = deliveryPrice(distance); // server-side only — client prices are ignored
        const code = makeDeliveryCode();
        const id = randomId('o_');
        const number = nextOrderNumber(db);
        db.prepare(`INSERT INTO orders (id, number, shop_id, customer_name, customer_surname, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, distance_km, food_amount, delivery_amount, total_amount, items, notes, prep_minutes, delivery_code_hash, delivery_code_plain, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id, number, shopRow.id, cleanStr(b.customer_name, 100), cleanStr(b.customer_surname || '', 100), cleanStr(b.customer_phone, 30), cleanStr(b.customer_address, 300), b.customer_commune, b.customer_lat, b.customer_lng, Math.round(distance * 10) / 10, food, delivery, food + delivery, JSON.stringify(Array.isArray(b.items) ? b.items.slice(0, 20) : []), cleanStr(b.notes || '', 500), Number(b.prep_minutes) || 0, hashCode(code), code, Date.now(), Date.now());
        addEvent(db, id, 'pending_admin', 'Order created, waiting for admin review');
        audit(db, me.id, 'create_order', '#' + number, `food ${food} + delivery ${delivery}`);
        const admins = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active'").all();
        for (const a of admins) notify(db, a.id, 'New order to review', `Order #${number} from ${shopRow.trade_name} — ${food + delivery} DZD`, id);
        return json(res, 200, { ok: true, id, number: '#' + number, distance_km: Math.round(distance * 10) / 10, food_amount: food, delivery_amount: delivery, total_amount: food + delivery, delivery_code: code, status: 'pending_admin', message: 'Order sent. Waiting for Blancoo admin review.' });
      }
      if (p.match(/^\/api\/orders\/[^/]+$/) && req.method === 'GET') {
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND shop_id=?').get(p.split('/')[3], shopRow.id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        const events = db.prepare('SELECT * FROM order_events WHERE order_id=? ORDER BY at').all(o.id);
        const v = orderView(db, o, viewer);
        v.events = events;
        return json(res, 200, { ok: true, order: v });
      }
      if (p.match(/^\/api\/orders\/[^/]+\/cancel$/) && req.method === 'POST') {
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND shop_id=?').get(p.split('/')[4], shopRow.id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (!['pending_admin', 'searching'].includes(o.status)) return err(res, 400, 'CANNOT_CANCEL', 'This order can no longer be cancelled');
        setOrderStatus(db, o, 'cancelled', 'Cancelled by the shop');
        audit(db, me.id, 'cancel_order', '#' + o.number);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/customers' && req.method === 'GET') {
        const rows = db.prepare('SELECT customer_name, customer_surname, customer_phone, customer_address, customer_commune, MAX(created_at) AS last FROM orders WHERE shop_id=? GROUP BY customer_phone ORDER BY last DESC LIMIT 50').all(shopRow.id);
        return json(res, 200, { ok: true, items: rows });
      }
    }

    // ================= COURIER =================
    if (me.role === 'courier') {
      const courierId = courierRow.id;
      if (p === '/api/courier/stats' && req.method === 'GET') {
        const delivered = db.prepare("SELECT COUNT(*) AS c, COALESCE(SUM(delivery_amount),0) AS e FROM orders WHERE courier_id=? AND status='delivered'").get(courierId);
        const weekStart = courierRow.created_at;
        const firstWeek = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE courier_id=? AND status='delivered' AND created_at<?").get(courierId, weekStart + 7 * 86400 * 1000).c;
        const rewards = db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM rewards WHERE courier_id=?').get(courierId).t;
        return json(res, 200, { ok: true, courier: courierRow, delivered: delivered.c, earnings: delivered.e, acceptance_rate: courierRow.acceptance_rate, firstWeekOrders: firstWeek, firstWeekReward: firstWeek >= 10 ? 1500 : 0, referralCredits: rewards, referralCode: courierRow.referral_code });
      }
      if (p === '/api/courier/gps' && req.method === 'POST') {
        const b = await readBody(req);
        if (!isNum(b.lat) || !isNum(b.lng) || !inOran(b.lat, b.lng)) return err(res, 400, 'GPS_OUT_OF_ORAN', 'GPS is outside Oran');
        db.prepare('UPDATE couriers SET last_lat=?, last_lng=?, last_gps_at=? WHERE id=?').run(b.lat, b.lng, Date.now(), courierId);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/courier/online' && req.method === 'POST') {
        const b = await readBody(req);
        if (courierRow.status !== 'approved') return err(res, 403, 'COURIER_NOT_APPROVED', 'Your account must be approved first');
        if (b.online) {
          const fresh = courierRow.last_gps_at && Date.now() - courierRow.last_gps_at < 5 * 60 * 1000;
          if (!fresh || !inOran(courierRow.last_lat, courierRow.last_lng)) return err(res, 400, 'GPS_REQUIRED', 'Share your GPS position inside Oran to go online');
        }
        db.prepare('UPDATE couriers SET online=? WHERE id=?').run(b.online ? 1 : 0, courierId);
        return json(res, 200, { ok: true, online: !!b.online });
      }
      if (p === '/api/courier/available-orders' && req.method === 'GET') {
        const rows = db.prepare(`SELECT * FROM orders WHERE status='searching' AND id NOT IN (SELECT order_id FROM declines WHERE courier_id=?) ORDER BY created_at DESC LIMIT 20`).all(courierId);
        return json(res, 200, { ok: true, items: rows.map(o => orderView(db, o, viewer)) });
      }
      if (p === '/api/courier/orders' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        const rows = db.prepare('SELECT * FROM orders WHERE courier_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(courierId, limit, offset);
        return json(res, 200, { ok: true, page, items: rows.map(o => orderView(db, o, viewer)) });
      }
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/accept$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        // Guarded conditional update: two couriers cannot take the same order.
        const r = db.prepare("UPDATE orders SET courier_id=?, status='assigned', updated_at=? WHERE id=? AND status='searching'").run(courierId, Date.now(), id);
        if (r.changes === 0) return err(res, 409, 'ORDER_TAKEN', 'This order is no longer available');
        addEvent(db, id, 'assigned', `Accepted by ${courierRow.name}`);
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Courier assigned', `Order #${o.number} — ${courierRow.name} is on the way to your shop`, id);
        audit(db, me.id, 'accept_order', '#' + o.number);
        return json(res, 200, { ok: true });
      }
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/decline$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND status=\'searching\'').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        const existing = db.prepare('SELECT 1 FROM declines WHERE order_id=? AND courier_id=?').get(id, courierId);
        if (!existing) { // dedupe: a repeated decline does not count twice
          db.prepare('INSERT INTO declines (id, order_id, courier_id, at) VALUES (?,?,?,?)').run(randomId('dc_'), id, courierId, Date.now());
          const total = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE courier_id=? OR id IN (SELECT order_id FROM declines WHERE courier_id=?)').get(courierId, courierId).c;
          const declined = db.prepare('SELECT COUNT(*) AS c FROM declines WHERE courier_id=?').get(courierId).c;
          const rate = total > 0 ? Math.round(((total - declined) / total) * 100) : 100;
          db.prepare('UPDATE couriers SET declined_count=?, acceptance_rate=? WHERE id=?').run(declined, rate, courierId);
        }
        return json(res, 200, { ok: true });
      }
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/stage$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND courier_id=?').get(id, courierId);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        const next = { assigned: 'arrived_shop', arrived_shop: 'picked_up', picked_up: 'arrived_customer' }[o.status];
        if (b.stage !== next) return err(res, 400, 'WRONG_STAGE', `Expected stage: ${next || 'delivered'}`);
        setOrderStatus(db, o, b.stage, 'Courier stage update');
        return json(res, 200, { ok: true, status: b.stage });
      }
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/deliver$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND courier_id=?').get(id, courierId);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (o.status !== 'arrived_customer') return err(res, 400, 'WRONG_STAGE', 'You must arrive at the customer first');
        if (o.code_locked_until > Date.now()) return err(res, 429, 'DELIVERY_CODE_LOCKED', 'Too many wrong codes. Try again in 15 minutes.');
        if (!verifyCode(String(b.code || ''), o.delivery_code_hash)) {
          const attempts = o.code_attempts + 1;
          const locked = attempts >= 5 ? Date.now() + 15 * 60 * 1000 : 0;
          db.prepare('UPDATE orders SET code_attempts=?, code_locked_until=? WHERE id=?').run(attempts, locked, id);
          return err(res, 401, attempts >= 5 ? 'DELIVERY_CODE_LOCKED' : 'BAD_CODE', attempts >= 5 ? 'Too many wrong codes. Locked for 15 minutes.' : 'Wrong code');
        }
        db.prepare('UPDATE orders SET code_attempts=0, code_locked_until=0 WHERE id=?').run(id);
        setOrderStatus(db, o, 'delivered', 'Delivered with customer code');
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Order delivered', `Order #${o.number} was delivered — ${o.total_amount} DZD`, id);
        const admins = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active'").all();
        for (const a of admins) notify(db, a.id, 'Order delivered', `Order #${o.number} delivered by ${courierRow.name}`, id);
        audit(db, me.id, 'deliver_order', '#' + o.number);
        return json(res, 200, { ok: true, status: 'delivered' });
      }
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/cancel$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND courier_id=?').get(id, courierId);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (!['assigned', 'arrived_shop'].includes(o.status)) return err(res, 400, 'CANNOT_CANCEL', 'This order can no longer be cancelled');
        const weekStart = Date.now() - 7 * 86400 * 1000;
        const cancels = db.prepare("SELECT COUNT(*) AS c FROM order_events WHERE order_id IN (SELECT id FROM orders WHERE courier_id=?) AND status='cancelled' AND at>=?").get(courierId, weekStart).c;
        if (cancels >= 5) return err(res, 429, 'CANCEL_LIMIT', 'You already cancelled 5 times this week');
        db.prepare("UPDATE orders SET courier_id=NULL, status='searching', updated_at=? WHERE id=?").run(Date.now(), id);
        addEvent(db, id, 'cancelled', `Cancelled by courier ${courierRow.name} — back to searching`);
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Courier cancelled', `Order #${o.number} is searching for a courier again`, id);
        return json(res, 200, { ok: true });
      }
    }

    // ================= ADMIN =================
    if (me.role === 'admin') {
      if (p === '/api/admin/stats' && req.method === 'GET') {
        const day = Date.now() - 86400 * 1000;
        const ordersToday = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE created_at>=?').get(day).c;
        const deliveredToday = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE created_at>=? AND status='delivered'").get(day).c;
        const pendingOrders = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status='pending_admin'").get().c;
        const shopsPending = db.prepare("SELECT COUNT(*) AS c FROM shops WHERE status='pending'").get().c;
        const couriersPending = db.prepare("SELECT COUNT(*) AS c FROM couriers WHERE status='pending'").get().c;
        const couriersOnline = db.prepare("SELECT COUNT(*) AS c FROM couriers WHERE status='approved' AND online=1").get().c;
        const fees = db.prepare("SELECT COALESCE(SUM(delivery_amount),0) AS f FROM orders WHERE status='delivered'").get().f;
        return json(res, 200, { ok: true, ordersToday, deliveredToday, pendingOrders, shopsPending, couriersPending, couriersOnline, blancooFees: fees });
      }
      if (p === '/api/admin/orders' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        let rows, where = '1=1', args = [];
        if (q.status) { where = 'status=?'; args = [q.status]; }
        if (q.search) { where += ' AND (customer_phone LIKE ? OR CAST(number AS TEXT) LIKE ?)'; args.push('%' + q.search + '%', '%' + q.search + '%'); }
        rows = db.prepare(`SELECT * FROM orders WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
        return json(res, 200, { ok: true, page, items: rows.map(o => orderView(db, o, viewer)) });
      }
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/decide$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o || o.status !== 'pending_admin') return err(res, 400, 'WRONG_STATE', 'This order is not waiting for review');
        if (b.approve) {
          setOrderStatus(db, o, 'searching', 'Approved by admin — searching for a courier');
          const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
          if (shopUser) notify(db, shopUser.user_id, 'Order approved', `Order #${o.number} approved — searching for a courier`, id);
          const online = db.prepare("SELECT user_id FROM couriers WHERE status='approved' AND online=1").all();
          for (const c of online) notify(db, c.user_id, 'New order available', `Order #${o.number} — ${o.total_amount} DZD, ${o.distance_km} km`, id);
        } else {
          setOrderStatus(db, o, 'rejected', cleanStr(b.reason || 'Rejected by admin', 200));
          const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
          if (shopUser) notify(db, shopUser.user_id, 'Order rejected', `Order #${o.number} was rejected by the admin`, id);
        }
        audit(db, me.id, 'decide_order', '#' + o.number, b.approve ? 'approved' : 'rejected');
        return json(res, 200, { ok: true });
      }
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/assign$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o || o.status !== 'searching') return err(res, 400, 'WRONG_STATE', 'This order is not searching for a courier');
        let courierId = b.courierId;
        if (!courierId) {
          const shop = db.prepare('SELECT * FROM shops WHERE id=?').get(o.shop_id);
          const candidates = db.prepare("SELECT * FROM couriers WHERE status='approved' AND online=1 AND last_lat IS NOT NULL AND id NOT IN (SELECT courier_id FROM declines WHERE order_id=?)").all(id);
          let best = null, bestD = Infinity;
          for (const c of candidates) {
            const d = haversineKm(shop.lat, shop.lng, c.last_lat, c.last_lng);
            if (d < bestD) { bestD = d; best = c; }
          }
          if (!best) return err(res, 404, 'NO_COURIER', 'No online courier is available');
          courierId = best.id;
        }
        const r = db.prepare("UPDATE orders SET courier_id=?, status='assigned', updated_at=? WHERE id=? AND status='searching'").run(courierId, Date.now(), id);
        if (r.changes === 0) return err(res, 409, 'ORDER_TAKEN', 'Order is no longer available');
        const c = db.prepare('SELECT * FROM couriers WHERE id=?').get(courierId);
        addEvent(db, id, 'assigned', `Assigned by admin to ${c.name}`);
        notify(db, c.user_id, 'Order assigned to you', `Order #${o.number} — ${o.total_amount} DZD`, id);
        audit(db, me.id, 'assign_order', '#' + o.number, 'to ' + c.name);
        return json(res, 200, { ok: true, courier: c.name });
      }
      if (p === '/api/admin/accounts' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        let rows;
        if (q.role === 'merchant') rows = db.prepare('SELECT u.*, s.trade_name, s.shop_name, s.commune, s.status AS shop_status FROM users u JOIN shops s ON s.user_id=u.id ORDER BY u.created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
        else if (q.role === 'courier') rows = db.prepare('SELECT u.*, c.vehicle, c.online, c.acceptance_rate, c.status AS courier_status FROM users u JOIN couriers c ON c.user_id=u.id ORDER BY u.created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
        else rows = db.prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
        return json(res, 200, { ok: true, page, items: rows.map(({ password_hash, ...r }) => r) });
      }
      if (p.match(/^\/api\/admin\/accounts\/[^/]+\/decide$/) && req.method === 'POST') {
        const userId = p.split('/')[4];
        const b = await readBody(req);
        const u = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
        if (!u) return err(res, 404, 'NOT_FOUND', 'Account not found');
        const action = b.action; // approve | reject | suspend | activate
        if (!['approve', 'reject', 'suspend', 'activate'].includes(action)) return err(res, 400, 'INVALID_INPUT', 'Unknown action');
        const status = action === 'approve' || action === 'activate' ? 'active' : action === 'reject' ? 'rejected' : 'suspended';
        db.prepare('UPDATE users SET status=? WHERE id=?').run(status, userId);
        if (u.role === 'merchant') db.prepare('UPDATE shops SET status=? WHERE user_id=?').run(action === 'approve' || action === 'activate' ? 'approved' : action === 'reject' ? 'rejected' : 'suspended', userId);
        if (u.role === 'courier') db.prepare('UPDATE couriers SET status=? WHERE user_id=?').run(action === 'approve' || action === 'activate' ? 'approved' : action === 'reject' ? 'rejected' : 'suspended', userId);
        if (action === 'reject' || action === 'suspend') db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId); // end their sessions
        notify(db, userId, 'Account ' + (status === 'active' ? 'approved' : status), status === 'active' ? 'Your Blancoo account was approved.' : `Your account was ${status}.`);
        audit(db, me.id, 'decide_account', u.email, action);
        return json(res, 200, { ok: true, status });
      }
      if (p === '/api/admin/map' && req.method === 'GET') {
        const couriers = db.prepare("SELECT c.*, u.name FROM couriers c JOIN users u ON u.id=c.user_id WHERE c.status='approved'").all();
        const shops = db.prepare('SELECT * FROM shops WHERE status=\'approved\'').all();
        const now = Date.now();
        const mapCouriers = couriers.map(c => {
          let color = 'grey';
          if (c.online) {
            const stale = !c.last_gps_at || now - c.last_gps_at > 10 * 60 * 1000;
            color = stale ? 'amber' : 'green';
          }
          const current = c.online ? db.prepare("SELECT id, number, status, customer_commune FROM orders WHERE courier_id=? AND status IN ('assigned','arrived_shop','picked_up','arrived_customer') ORDER BY updated_at DESC LIMIT 1").get(c.id) : null;
          if (current) color = 'blue';
          return { id: c.id, name: c.name, phone: c.phone, vehicle: c.vehicle, online: !!c.online, lat: c.last_lat, lng: c.last_lng, gps_age_sec: c.last_gps_at ? Math.round((now - c.last_gps_at) / 1000) : null, color, current_order: current ? { number: '#' + current.number, status: current.status, commune: current.customer_commune } : null };
        });
        return json(res, 200, { ok: true, couriers: mapCouriers, shops: shops.map(s => ({ id: s.id, name: s.shop_name, trade_name: s.trade_name, lat: s.lat, lng: s.lng, commune: s.commune })) });
      }
      if (p === '/api/admin/finance' && req.method === 'GET') {
        const perShop = db.prepare("SELECT s.trade_name, s.shop_name, COALESCE(SUM(o.food_amount),0) AS food, COALESCE(SUM(o.delivery_amount),0) AS fees, COUNT(*) AS orders FROM orders o JOIN shops s ON s.id=o.shop_id WHERE o.status='delivered' GROUP BY s.id ORDER BY food DESC").all();
        const totals = db.prepare("SELECT COALESCE(SUM(food_amount),0) AS food, COALESCE(SUM(delivery_amount),0) AS fees, COUNT(*) AS n FROM orders WHERE status='delivered'").get();
        return json(res, 200, { ok: true, totals, perShop });
      }
      if (p === '/api/admin/alerts' && req.method === 'GET') {
        const tickets = db.prepare("SELECT * FROM tickets WHERE status='open' ORDER BY created_at DESC LIMIT 20").all();
        const pendingShops = db.prepare("SELECT COUNT(*) AS c FROM shops WHERE status='pending'").get().c;
        const pendingCouriers = db.prepare("SELECT COUNT(*) AS c FROM couriers WHERE status='pending'").get().c;
        const pendingOrders = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status='pending_admin'").get().c;
        const lowRate = db.prepare("SELECT u.name, c.acceptance_rate FROM couriers c JOIN users u ON u.id=c.user_id WHERE c.status='approved' AND c.acceptance_rate < 70").all();
        return json(res, 200, { ok: true, tickets, pendingShops, pendingCouriers, pendingOrders, lowAcceptanceCouriers: lowRate });
      }
      if (p === '/api/admin/errors' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        return json(res, 200, { ok: true, page, items: db.prepare('SELECT * FROM error_logs ORDER BY at DESC LIMIT ? OFFSET ?').all(limit, offset) });
      }
      if (p === '/api/admin/audit-log' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        return json(res, 200, { ok: true, page, items: db.prepare('SELECT * FROM audit_logs ORDER BY at DESC LIMIT ? OFFSET ?').all(limit, offset) });
      }
      if (p === '/api/admin/backups' && req.method === 'GET') return json(res, 200, { ok: true, items: listBackupFiles(db) });
      if (p === '/api/admin/backups' && req.method === 'POST') {
        const b = writeBackup(db, 'manual');
        audit(db, me.id, 'create_backup', b.filename);
        return json(res, 200, { ok: true, backup: b });
      }
      if (p === '/api/admin/backups/restore' && req.method === 'POST') {
        const b = await readBody(req, 50 * 1024 * 1024);
        const snap = b.snapshot || (b.filename ? JSON.parse(fs.readFileSync(path.join(config.backupDir, path.basename(b.filename)), 'utf8')) : null);
        if (!snap) return err(res, 400, 'INVALID_INPUT', 'No snapshot provided');
        const vErr = validateSnapshot(snap);
        if (vErr) return err(res, 400, 'BACKUP_INVALID', vErr);
        const result = restoreSnapshot(db, snap);
        audit(db, me.id, 'restore_backup', '', JSON.stringify(result.restored));
        return json(res, 200, { ok: true, ...result });
      }
      if (p === '/api/admin/search' && req.method === 'GET') {
        const term = '%' + (q.q || '') + '%';
        const orders = db.prepare('SELECT * FROM orders WHERE CAST(number AS TEXT) LIKE ? OR customer_phone LIKE ? ORDER BY created_at DESC LIMIT 20').all(term, term);
        const users = db.prepare('SELECT id, role, email, name, phone, status FROM users WHERE email LIKE ? OR name LIKE ? OR phone LIKE ? LIMIT 20').all(term, term, term);
        return json(res, 200, { ok: true, orders: orders.map(o => orderView(db, o, viewer)), users });
      }
    }

    // ---- uploaded document file (owner or admin only) ----
    if (p.startsWith('/api/files/') && req.method === 'GET') {
      const name = path.basename(p.slice('/api/files/'.length));
      const doc = db.prepare('SELECT * FROM courier_documents WHERE path=?').get(name);
      if (!doc) return err(res, 404, 'NOT_FOUND', 'File not found');
      const courier = db.prepare('SELECT * FROM couriers WHERE id=?').get(doc.courier_id);
      if (me.role !== 'admin' && courier.user_id !== me.id) return err(res, 403, 'FORBIDDEN', 'Not your file');
      const full = path.join(config.uploadDir, name);
      if (!fs.existsSync(full)) return err(res, 404, 'NOT_FOUND', 'File not found');
      const ext = name.split('.').pop();
      res.writeHead(200, { 'Content-Type': ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' });
      return fs.createReadStream(full).pipe(res);
    }

    return err(res, 404, 'NOT_FOUND', 'Unknown route: ' + p);
  } catch (e) {
    if (e.message === 'BAD_JSON') return err(res, 400, 'BAD_JSON', 'Invalid JSON body');
    if (e.message === 'BODY_TOO_LARGE') return err(res, 413, 'BODY_TOO_LARGE', 'Request is too large');
    console.error('[api error]', e);
    return err(res, 500, 'SERVER_ERROR', 'Something went wrong');
  }
}

function finishLogin(db, res, user) {
  const token = makeToken();
  db.prepare('INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?,?)')
    .run(randomId('se_'), tokenHash(token), user.id, Date.now() + SESSION_DAYS * 86400 * 1000, Date.now());
  setSessionCookie(res, token);
  audit(db, user.id, 'login', user.email);
  return json(res, 200, { ok: true, user: { id: user.id, role: user.role, email: user.email, name: user.name } });
}
