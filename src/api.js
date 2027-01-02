// Blancoo API — all routes. JSON only. Session = HttpOnly cookie + CSRF header.
// Roles: admin / merchant (shop) / courier. Prices are ALWAYS computed server-side.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { config, hashPassword, verifyPassword, isHubPasswordHash, makeCode, makeDeliveryCode, hashCode, verifyCode, makeToken, tokenHash, verifyTokenSignature, randomId, haversineKm, deliveryPrice, PRICE_PER_KM, MIN_DELIVERY, isEmail, isPhone, cleanStr, isNum, inOran, ORAN_COMMUNES, ORAN_COMMUNE_DAIRA, esc } from './util.js';
import { audit, nextOrderNumber, applyAutoKeepFee, getDeliveryPrices, setDeliveryPrices } from './db.js';
import { recordSecurityEvent, sourceBlocked, registerAllowed, accountSpacingOk, imageBytesOk, MAX_UPLOAD_BYTES, makeCsrfToken, errorLogAllowed } from './security.js';
import { sendMail, codeMail, verifyMail } from './mail.js';
import { googleEnabled, googleAuthUrl, exchangeGoogleCode, verifyGoogleIdToken } from './google-auth.js';
import { writeBackup, listBackupFiles, restoreSnapshot, validateSnapshot, verifySnapshotChecksum, sha256File } from './backup.js';
// Systems concepts (26 Dec 2026): rate limiting (P4), caching, background
// queue, circuit breakers, observability. See src/ratelimit.js,
// src/cache.js, src/queue.js, src/breaker.js, src/metrics.js.
import { generalLimiter, authLimiter, orderLimiter, rateLimitKey } from './ratelimit.js';
import { enqueueMail, enqueueTelegram } from './queue.js';
import { breakers } from './breaker.js';
import { snapshot as metricsSnapshot, recordRateLimited, recordGeoZoneFailOpen } from './metrics.js';
import { zoneEligible, isZoneEnforcementOn } from './geo.js';
// Phase 2, Step 6 (28 Dec 2026): courier position history sync.
import { recordCourierPosition } from './geo.js';
// Stage 1 — server push / VAPID (D-06): Web Push tickles, no payload.
import { vapidConfigured, vapidPublicKey, pushToUser } from './push.js';

const SESSION_DAYS = 7;
const GOOGLE_STATE_MS = 10 * 60 * 1000; // OAuth state: single-use, 10 min
const GOOGLE_CODE_MS = 5 * 60 * 1000; // one-time login code: single-use, 5 min
// Google sign-in return URLs (idea #32). The ONLY URLs the Google
// callback ever redirects to — the app comes from the allowlisted state
// row, never from a request parameter, so no open-redirect is possible.
const GOOGLE_APPS = {
  merchant: 'https://blancoo-merchant.pages.dev/',
  courier: 'https://blancoo-courier.pages.dev/',
  admin: 'https://blancoo.xyz/',
};
// Stage 1 — CORS (D-19, Option A): the ONLY origins allowed to read API
// answers cross-origin, WITH credentials. Same three apps as the Google
// OAuth allowlist above (GOOGLE_APPS), without the trailing slash — the
// Origin header never carries one. The admin SPA is served same-origin
// from blancoo.xyz and needs no CORS; the merchant/courier Pages apps
// are the cross-origin callers. Used by server.js (handleCors).
export const CORS_ALLOWED_ORIGINS = Object.values(GOOGLE_APPS).map((u) => u.replace(/\/$/, ''));
function googleRedirect(res, app, params) {
  const base = GOOGLE_APPS[app] || GOOGLE_APPS.admin;
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  res.writeHead(302, { Location: u.toString() });
  res.end();
}
// 21 Dec 2026 (note #19): AI support chatbot — RULE-BASED ONLY.
// Every reply below comes from Blancoo's REAL rules only: the order-flow
// stages (accept → arrived_shop → picked_up → arrived_customer → photo
// delivery), the delivery price (55 DZD/km, minimum 250 DZD), the GPS
// requirements (go-online needs fresh GPS in Oran; arrival at the customer
// is GPS-gated to 200 m), the prep times (ready now / 20 / 30 / 40 min),
// the courier cancel limit (5/week), and admin cancel/reassign. NOTHING
// is invented: a problem with no matching rule escalates to a real agent.
// Replies are French, or Arabic when the request is written in Arabic
// (the apps send the suggested problem in the user's language).
const SUPPORT_AR = /[\u0600-\u06FF]/;
function supportChatReply(role, problem, message) {
  const text = `${problem || ''} ${message || ''}`;
  const norm = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const ar = SUPPORT_AR.test(text);
  const R = {
    courier_order: ar
      ? 'مراحل الطلب هي: اقبل الطلب، اذهب إلى المحل، اضغط «استلمت الطلب»، ثم اذهب إلى الزبون، واضغط «وصلت إلى الزبون» (GPS إلزامي، على بعد أقل من 200 متر من الزبون)، ثم صوّر الطلب لتأكيد التسليم. إذا كانت هناك مشكلة في الطلب (العنوان، المبلغ، الزبون)، اكتب للدعم — يمكن للإدارة إلغاء الطلب أو تعيين مندوب آخر.'
      : 'Voici le déroulement d’une commande : acceptez-la, allez à la boutique, touchez « J’ai récupéré la commande », puis allez chez le client, touchez « Je suis arrivé chez le client » (GPS obligatoire, à moins de 200 m du client), puis photographiez la commande pour confirmer la livraison. Si la commande a un problème (adresse, montant, client), écrivez au support — l’admin peut annuler la commande ou la réassigner.',
    courier_vehicle: ar
      ? 'إذا كانت دراجتك أو سيارتك لا تستطيع السير بأمان، لا تأخذ الطريق. يمكنك إلغاء الطلب (5 إلغاءات كحد أقصى في الأسبوع) أو الكتابة للدعم — يمكن للإدارة تعيين الطلب لمندوب آخر.'
      : 'Si votre moto, votre voiture ou votre vélo ne peut pas rouler en sécurité, ne prenez pas la route. Vous pouvez annuler la commande (maximum 5 annulations par semaine) ou écrire au support — l’admin peut réassigner la commande à un autre livreur.',
    courier_customer: ar
      ? 'اتصل بالزبون على الرقم الموجود في الطلب. إذا لم تستطع الوصول إليه، اكتب للدعم — يمكن للإدارة إلغاء الطلب أو إعطاؤك تعليمات.'
      : 'Appelez le client au numéro indiqué sur la commande. Si vous ne pouvez pas le joindre, écrivez au support — l’admin peut annuler la commande ou vous donner des instructions.',
    courier_location: ar
      ? 'يجب أن يكون GPS الخاص بك مشارَكاً وداخل وهران. فعّل الموقع في الهاتف، ثم شارك موقعك في التطبيق: لبدء العمل يلزم GPS حديث (أقل من 5 دقائق) داخل وهران، ولتأكيد الوصول إلى الزبون يجب أن تكون على بعد أقل من 200 متر منه.'
      : 'Votre GPS doit être partagé et situé dans Oran. Activez la localisation du téléphone, puis partagez votre position dans l’application : pour passer en ligne il faut un GPS frais (moins de 5 minutes) dans Oran, et pour confirmer l’arrivée chez le client il faut être à moins de 200 m de lui.',
    courier_shop: ar
      ? 'إذا كان المحل مغلقاً أو الطلب غير جاهز، انتظر وقت التجهيز الموجود في الطلب (جاهز الآن، 20، 30 أو 40 دقيقة). إذا كان المحل لا يستطيع تجهيز الطلب، اكتب للدعم — يمكن للإدارة إلغاء الطلب.'
      : 'Si la boutique est fermée ou la commande pas prête, attendez le temps de préparation indiqué sur la commande (prêt maintenant, 20, 30 ou 40 minutes). Si la boutique ne peut pas préparer la commande, écrivez au support — l’admin peut annuler la commande.',
    shop_courier: ar
      ? 'طلبك يبحث فوراً عن مندوب متصل في وهران؛ وأول مندوب يقبل الطلب يأخذه. إذا لم يكن أي مندوب متصلاً، ينتظر الطلب — اكتب للدعم وستخبرك الإدارة أين وصل البحث.'
      : 'Votre commande cherche immédiatement un livreur en ligne dans Oran ; le premier livreur qui accepte la prend. Si aucun livreur n’est en ligne, la commande attend — écrivez au support et l’admin vous dira où en est la recherche.',
    shop_not_ready: ar
      ? 'وقت التجهيز يُحدَّد عند إنشاء الطلب (جاهز الآن، 20، 30 أو 40 دقيقة) ويراه المندوب. إذا تأخر الطلب أكثر، اكتب للدعم حتى تُعلم الإدارة المندوب.'
      : 'Le temps de préparation est fixé à la création de la commande (prêt maintenant, 20, 30 ou 40 minutes) et le livreur le voit. Si la commande prend plus de temps, écrivez au support pour que l’admin prévienne le livreur.',
    shop_customer: ar
      ? 'اتصل بالزبون على الرقم الموجود في الطلب. إذا لم تستطع الوصول إليه، اكتب للدعم — يمكن للإدارة إلغاء الطلب.'
      : 'Appelez le client au numéro indiqué sur la commande. Si vous ne pouvez pas le joindre, écrivez au support — l’admin peut annuler la commande.',
    shop_address: ar
      ? 'تحقق من عنوان الزبون وبلديته في الطلب. إذا كان العنوان خاطئاً، صحّحه مع الزبون بالهاتف، أو اكتب للدعم حتى تلغي الإدارة الطلب وتُنشئ طلباً جديداً.'
      : 'Vérifiez l’adresse et la commune du client sur la commande. Si l’adresse est fausse, corrigez-la avec le client par téléphone, ou écrivez au support pour que l’admin annule la commande et que vous en créiez une nouvelle.',
    shop_amount: ar
      ? 'سعر التوصيل يحسبه الخادم: 55 دج لكل كم، والحد الأدنى 250 دج، من المسافة الظاهرة. ثمن الأكل هو الذي أدخلته أنت. إذا كان هناك مبلغ خاطئ، اكتب للدعم قبل أن ينطلق المندوب.'
      : 'Le prix de la livraison est calculé par le serveur : 55 DA par km, minimum 250 DA, à partir de la distance affichée. Le montant de la nourriture est celui que vous avez saisi. Si un montant est faux, écrivez au support avant que le livreur parte.',
    escalate: ar
      ? 'ليس لدي جواب لهذه المشكلة. اضغط «الاتصال بوكيل حقيقي» — سيرد عليك وكيل Blancoo قريباً.'
      : 'Je n’ai pas de réponse pour ce problème. Touchez « Contacter un agent réel » — un agent Blancoo va vous répondre vite.',
  };
  const has = (...res) => res.some((re) => re.test(norm));
  if (role === 'courier') {
    if (has(/velo|voiture|moto|bike|car|دراجة|سيارة/)) return { reply: R.courier_vehicle, escalate: false };
    if (has(/client|زبون/)) return { reply: R.courier_customer, escalate: false };
    if (has(/localisation|gps|موقع/)) return { reply: R.courier_location, escalate: false };
    if (has(/magasin ferm|boutique ferm|ferme|مغلق/)) return { reply: R.courier_shop, escalate: false };
    if (has(/pas prete|pas encore prete|غير جاهز/)) return { reply: R.courier_shop, escalate: false };
    if (has(/commande|طلب/)) return { reply: R.courier_order, escalate: false };
  } else {
    if (has(/ou est le livreur|livreur en retard|retard|متاخر|وين.*مندوب|livreur/)) return { reply: R.shop_courier, escalate: false };
    if (has(/pas encore prete|pas prete|غير جاهز/)) return { reply: R.shop_not_ready, escalate: false };
    if (has(/injoignable|لا.*يرد|زبون/)) return { reply: R.shop_customer, escalate: false };
    if (has(/adresse incorrect|عنوان/)) return { reply: R.shop_address, escalate: false };
    if (has(/montant incorrect|مبلغ/)) return { reply: R.shop_amount, escalate: false };
    if (has(/commande|طلب|مشكلة/)) return { reply: R.shop_courier, escalate: false };
  }
  return { reply: R.escalate, escalate: true };
}

// CLOSURE 1 — A6: rotate the session token once it is older than half
// the session lifetime (3.5 days). Rotation keeps the same session ROW
// (same id), so the CSRF token — derived from the session id — stays
// valid across a rotation and no client is logged out by it.
const ROTATE_AFTER_MS = (SESSION_DAYS * 86400 * 1000) / 2;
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

export function getSession(db, req, res = null) {
  const token = parseCookies(req).blancoo_session;
  if (!token) return null;
  // The HMAC signature embedded in the token was previously computed at
  // login but never verified here: any well-formed token string reached
  // the DB lookup. Reject a bad signature before touching the database.
  if (!verifyTokenSignature(token)) return null;
  // CLOSURE 1 — A6: the old query was `SELECT s.*, u.*` — but BOTH
  // tables have an `id` (and `created_at`), and node:sqlite lets the
  // LATER column win, so row.id was the USER id, not the session id.
  // Every `WHERE id=?` on sessions then silently matched nothing:
  // logout never ended the session, change-password ended ALL sessions
  // including the current one, and the A6 sliding/rotation UPDATEs below
  // were no-ops. Columns are explicit now; the session id is aliased.
  const row = db.prepare(`SELECT s.id AS session_id, s.token_hash, s.expires_at, s.created_at, s.rotated_at,
    u.id AS user_id, u.role, u.email, u.name, u.phone, u.status, u.must_reset_password, u.twofa_enabled, u.email_verified_at
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(tokenHash(token));
  if (!row || row.expires_at < Date.now() || row.status === 'suspended') return null;
  // CLOSURE 1 — A6: rolling sessions.
  // (a) Sliding expiry: every authenticated use extends the session by a
  //     full 7 days, so an active user is never logged out mid-day and an
  //     idle session still dies 7 days after its last use.
  // (b) Rotation: once the token is older than half the lifetime
  //     (3.5 days), it is replaced by a fresh token on the SAME session
  //     row and the new token is sent back as the cookie. The old token
  //     stops working immediately. No mass logout on deploy: existing
  //     sessions keep working until their natural expiry or rotation.
  // Race: two concurrent requests can both pass the age check. The
  // UPDATE is conditional on the old token hash, so only one wins; the
  // loser stays authenticated for THIS request but sets no cookie —
  // only the winner's response carries the new token, and the client's
  // cookie jar keeps it (the loser sends no Set-Cookie to overwrite it).
  const now = Date.now();
  const lastRotated = row.rotated_at || row.created_at;
  let liveToken = token;
  if (now - lastRotated >= ROTATE_AFTER_MS) {
    const newToken = makeToken();
    const r = db.prepare('UPDATE sessions SET token_hash=?, rotated_at=?, expires_at=? WHERE id=? AND token_hash=?')
      .run(tokenHash(newToken), now, now + SESSION_DAYS * 86400 * 1000, row.session_id, tokenHash(token));
    if (r.changes === 1) {
      liveToken = newToken;
      if (res) setSessionCookie(res, newToken);
    } else {
      db.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run(now + SESSION_DAYS * 86400 * 1000, row.session_id);
    }
  } else {
    db.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run(now + SESSION_DAYS * 86400 * 1000, row.session_id);
  }
  return { user: { id: row.user_id, role: row.role, email: row.email, name: row.name, phone: row.phone, status: row.status, must_reset_password: row.must_reset_password, twofa_enabled: row.twofa_enabled, email_verified_at: row.email_verified_at ?? null }, sessionId: row.session_id, token: liveToken };
}

function requireAuth(db, req, res) {
  const s = getSession(db, req, res);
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

// kind: Hub notification kind the apps render (order_approved,
// order_rejected, courier_assigned, courier_offer, courier_cancelled,
// order_delivered, support_reply, support_new, ...). orderCode is the
// human order number ("#1042") the apps show and tap through to.
// When orderId is given and orderCode is not, it is looked up from the
// orders table. Titles are unchanged (admin UI + adapter fallback parse).
// Perf (26 Dec 2026, fix #6): heavy work off the request path. Mail
// (Resend round-trip) and Telegram must never delay the response.
// background() runs the promise without awaiting it; the .catch()
// keeps a rejection from becoming an unhandled rejection (which would
// crash the Node process). Only for fail-open sends whose result the
// response never uses — never for /api/resend-verification (its
// response returns sent: true/false) or inside sendVerificationEmail
// (its { sent } return must stay truthful).
function background(promise, label) {
  Promise.resolve(promise).catch((e) => console.error(`[background:${label}]`, e?.message || e));
}

// Perf (26 Dec 2026, fix #7): placeholders for an IN (...) list.
function inList(ids) { return ids.map(() => '?').join(','); }

// Perf (26 Dec 2026, fix #14): the columns list endpoints actually
// need. Orders exclude delivery_code_hash, code_attempts,
// code_locked_until and idempotency_key (never shown in a list);
// notifications exclude user_id (the caller already knows who they are).
const ORDER_LIST_COLS = 'id, number, shop_id, courier_id, customer_name, customer_surname, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, pickup_lat, pickup_lng, distance_km, food_amount, delivery_amount, total_amount, items, notes, prep_minutes, status, created_at, updated_at, delivery_photo';
const NOTIF_COLS = 'id, title, body, order_id, kind, order_code, is_read, created_at';

function notify(db, userId, title, body, orderId = null, kind = '', orderCode = '') {
  if (orderId && !orderCode) {
    const o = db.prepare('SELECT number FROM orders WHERE id=?').get(orderId);
    if (o) orderCode = '#' + o.number;
  }
  db.prepare('INSERT INTO notifications (id, user_id, title, body, order_id, kind, order_code, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(randomId('n_'), userId, title, body, orderId, kind, orderCode, Date.now());
}

// 21 Dec 2026 (note #21): admin alert on ALL channels. In-app notification
// + email (Resend, or the log driver in dev/tests) to EVERY active admin +
// Telegram (skipped + logged when TELEGRAM_BOT_TOKEN / TELEGRAM_ADMIN_CHAT_ID
// are unset — see src/telegram.js). Mail/Telegram failures are logged and
// NEVER fail the request that triggered the alert (fail-open, like the
// verification mail). Events: new shop/courier needing approval, new
// support ticket, AI-support escalation.
// 26 Dec 2026 (systems concepts — message queue): the in-app notification
// is still written synchronously (it is the reliable channel), but the
// mail + Telegram fan-out is now ENQUEUED (see src/queue.js) instead of
// awaited — a slow or dead Resend no longer holds the registration /
// ticket response hostage. The queue retries failed jobs, then
// dead-letters them; the notification row is stored either way.
async function alertAdmins(db, { title, body, orderId = null, kind = '', emailSubject, emailBody, telegramText }) {
  const admins = db.prepare("SELECT id, email FROM users WHERE role='admin' AND status='active'").all();
  for (const a of admins) {
    notify(db, a.id, title, body, orderId, kind);
    if (emailSubject) enqueueMail({ to: a.email, subject: emailSubject, text: emailBody || body });
  }
  if (telegramText) enqueueTelegram(telegramText);
}

function addEvent(db, orderId, status, note = '', now = Date.now(), courierId = null) {
  db.prepare('INSERT INTO order_events (id, order_id, courier_id, status, note, at) VALUES (?,?,?,?,?,?)')
    .run(randomId('e_'), orderId, courierId, status, note, now);
}

// Stage 1 — courier-mutation idempotency (D-20, Option A): port of the
// settlement pattern (settlement_ops.idempotency_key). The client may
// send a key (body `idempotency_key` or the `Idempotency-Key` header,
// cleaned to 128 chars like order creation); the key is stored with the
// user, the endpoint and the response. A repeat with the same key
// returns the ORIGINAL response with replayed:true — no second effect,
// no second photo upload. The key is OPTIONAL: without it the existing
// state guards still prevent double effects (accept 409 ORDER_TAKEN,
// stage/deliver WRONG_STAGE, cancel CANNOT_CANCEL). Only successes are
// stored: a failed first attempt re-executes on retry, because the
// state may have changed since. Keys older than 7 days (the session
// lifetime) are pruned on store. Storage must never fail the mutation
// it guards, so a store error is swallowed.
const IDEM_TTL_MS = 7 * 86400 * 1000;
function idemKeyOf(req, b) { return cleanStr(b.idempotency_key || req.headers['idempotency-key'] || '', 128) || null; }
function idemReplay(db, userId, endpoint, key) {
  if (!key) return null;
  const row = db.prepare('SELECT response_json FROM idempotency_keys WHERE user_id=? AND endpoint=? AND key=?').get(userId, endpoint, key);
  if (!row) return null;
  try { return JSON.parse(row.response_json); } catch { return null; }
}
function idemStore(db, userId, endpoint, key, orderId, status, body) {
  if (!key) return;
  try {
    db.prepare('DELETE FROM idempotency_keys WHERE created_at<?').run(Date.now() - IDEM_TTL_MS);
    db.prepare(`INSERT OR IGNORE INTO idempotency_keys (id, user_id, endpoint, key, order_id, response_json, created_at) VALUES (?,?,?,?,?,?,?)`)
      .run(randomId('ik_'), userId, endpoint, key, orderId, JSON.stringify({ status, body }), Date.now());
  } catch { /* idempotency storage must never fail the mutation it guards */ }
}
// Stage 1 — COURIER_BUSY (D-17, Option A): one active order per courier.
// Active = the four post-accept, pre-delivery stages. The application
// checks below refuse a second assignment with 409 COURIER_BUSY; the
// partial UNIQUE index (db.js, Phase 13) is the backstop for two
// assignments racing each other — a constraint hit on the assignment
// UPDATE is caught and turned into the same 409.
const BUSY_ORDER_STATUSES_SQL = "('assigned','arrived_shop','picked_up','arrived_customer')";
function isCourierBusy(db, courierId, exceptOrderId) {
  // exceptOrderId (31 Dec 2026, PR 2 + PR 3 merge): the order being
  // accepted/assigned is ignored — re-accepting your own active order
  // falls through to the guarded UPDATE, which answers ORDER_TAKEN.
  // The guard only blocks a SECOND, different active order.
  if (exceptOrderId) return !!db.prepare(`SELECT 1 FROM orders WHERE courier_id=? AND status IN ${BUSY_ORDER_STATUSES_SQL} AND id!=? LIMIT 1`).get(courierId, exceptOrderId);
  return !!db.prepare(`SELECT 1 FROM orders WHERE courier_id=? AND status IN ${BUSY_ORDER_STATUSES_SQL} LIMIT 1`).get(courierId);
}
// SQLite reports a unique-index violation by TABLE.COLUMN, not by the
// index name ("UNIQUE constraint failed: orders.courier_id") — proven
// by experiment and by the live test. The partial one-active-order
// index is the ONLY unique constraint on orders.courier_id (see
// src/db.js), so that message identifies it exactly.
function isBusyIndexError(e) { return /UNIQUE constraint failed: orders\.courier_id/.test(String((e && e.message) || '')); }
// Cancels this week, computed from the order-event log (source of truth;
// the cancels_week columns on couriers are dead — no code reads or writes
// them). The event records the CANCELLING courier (cancel-fix PR 9): the
// old query joined on the order's CURRENT courier_id, but the
// courier-cancel handler sets courier_id=NULL, so a courier's own cancel
// never counted and the 5/week 429 CANCEL_LIMIT could never trigger from
// the courier endpoint. An admin cancel of an assigned order records that
// order's courier, so it still counts in that courier's tally, as before.
// (Phase 3 patch 04 defined this inside the register handler, where the
// courier stats/available-orders handlers could not see it — ReferenceError
// at runtime. Hoisted to module scope, 20 Dec 2026.)
function cancelsThisWeek(db, courierId) {
  return db.prepare("SELECT COUNT(*) AS c FROM order_events WHERE status='cancelled' AND courier_id=? AND at>=?").get(courierId, Date.now() - 7 * 86400 * 1000).c;
}

function setOrderStatus(db, order, status, note = '', now = Date.now(), courierId = null) {
  db.prepare('UPDATE orders SET status=?, updated_at=? WHERE id=?').run(status, now, order.id);
  addEvent(db, order.id, status, note, now, courierId);
}

// 21 Dec 2026 (notes #17/#18): the shared delivery moment — used by the
// plain deliver endpoint AND the photo-delivery endpoint. One timestamp
// for delivered_at / updated_at / the event (Phase 13 C-11), the
// settlement row (INSERT OR IGNORE: the openDb backfill covers the same
// row if this ever runs twice), the shop + admin notifications, and the
// audit entry. 31 Dec 2026 (Stage 5): the code check itself lives in the
// /deliver handler, which verifies the code BEFORE calling this function
// — this function only closes the order and resets the code counters
// (code_attempts / code_locked_until) on success. deliver-photo keeps
// its own photo proof and never touches a code.
function markOrderDelivered(db, o, courierRow, userId, note) {
  const now = Date.now();
  db.prepare('UPDATE orders SET code_attempts=0, code_locked_until=0, delivered_at=?, updated_at=? WHERE id=?').run(now, now, o.id);
  setOrderStatus(db, o, 'delivered', note, now);
  db.prepare(`INSERT OR IGNORE INTO settlements (id, order_id, shop_id, courier_id, food_amount, delivery_amount, total_amount, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(randomId('st_'), o.id, o.shop_id, o.courier_id, o.food_amount, o.delivery_amount, o.total_amount, now);
  // 21 Dec 2026 (#10 — profit is AUTOMATIC): the delivery fee is Blancoo's
  // kept profit from the moment of delivery — no manual keep_fee booking
  // needed. Stored on the settlement row (see applyAutoKeepFee in db.js);
  // the manual keep_fee op stays available but its OVERPAY guard caps the
  // total at the delivery fee, so the two can never add up to twice the fee.
  const stRow = db.prepare('SELECT id FROM settlements WHERE order_id=?').get(o.id);
  if (stRow) applyAutoKeepFee(db, stRow.id, o.delivery_amount);
  // Stage 1 — first-week reward (Q1–Q5, decided 31 Dec 2026): once
  // only, first week, delivered-only in the first 7 days after the
  // courier account was created, credited IMMEDIATELY at the 10th
  // delivery (1,500 DA, one rewards row kind='first_week'). The count
  // uses the same rule as /api/courier/stats (Phase 13 A10): the
  // 'delivered' order event's date, in [created_at, +7d). This runs
  // AFTER setOrderStatus above, so the delivery being closed counts
  // itself — the 10th delivery is the trigger. INSERT OR IGNORE +
  // the one-first-week partial UNIQUE index make the credit
  // exactly-once even if a delivery ever runs twice for one order.
  // NO retroactive backfill: no migration credits couriers who already
  // passed 10 in week 1 before this deploy.
  const firstWeek = db.prepare(`SELECT COUNT(*) AS c FROM orders o WHERE o.courier_id=? AND o.status='delivered'
    AND EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=o.id AND e.status='delivered' AND e.at>=? AND e.at<?)`)
    .get(o.courier_id, courierRow.created_at, courierRow.created_at + 7 * 86400 * 1000).c;
  if (firstWeek >= 10) {
    db.prepare(`INSERT OR IGNORE INTO rewards (id, courier_id, kind, amount, at) VALUES (?,?,?,?,?)`)
      .run(randomId('r_'), o.courier_id, 'first_week', 1500, now);
  }
  const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
  if (shopUser) notify(db, shopUser.user_id, 'Order delivered', `Order #${o.number} was delivered — ${o.total_amount} DZD`, o.id, 'order_delivered');
  const admins = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active'").all();
  for (const a of admins) notify(db, a.id, 'Order delivered', `Order #${o.number} delivered by ${courierRow.name}`, o.id, 'order_delivered');
  audit(db, userId, 'deliver_order', '#' + o.number);
}

// Escape LIKE wildcards in a user search term: % and _ (and the escape
// character itself) must match literally, or q=% returns every row
// (Phase 13 A4). Used with `LIKE ? ESCAPE '\'` at every call site.
function escapeLike(s) {
  return String(s ?? '').replace(/[\\%_]/g, (c) => '\\' + c);
}

// PHASE 13 A8 (20 Dec 2026): referral codes must be unique per courier.
// The code is built from the phone digits; two phones sharing the last 4
// digits used to get the SAME code (BLANCOO-1666 twice). Try progressively
// longer suffixes (last 4, 5, 6 … digits) and fall back to a counter suffix
// when the digits themselves are exhausted. The caller runs inside a
// transaction; the UNIQUE index on couriers(referral_code) is the backstop.
function uniqueReferralCode(db, phone) {
  const digits = String(phone).replace(/\D/g, '');
  const start = Math.min(4, digits.length);
  for (let len = start; len <= digits.length; len++) {
    const candidate = 'BLANCOO-' + digits.slice(-len);
    if (!db.prepare('SELECT 1 FROM couriers WHERE referral_code=?').get(candidate)) return candidate;
  }
  let n = 2;
  for (;;) {
    const candidate = `BLANCOO-${digits.slice(-4)}-${n}`;
    if (!db.prepare('SELECT 1 FROM couriers WHERE referral_code=?').get(candidate)) return candidate;
    n++;
  }
}

// Role-scoped order view: couriers never see customer data or the delivery code
// before they are the assigned courier, and never see the code at all.
// Perf (26 Dec 2026, fix #7): the view builder, split from the
// fetching so a whole page can be enriched with 4 batched queries
// (orderViews) instead of up to 4 queries per order (orderView).
// The built object is identical to what orderView returned: same
// fields, same order, same visibility rules.
function buildOrderView(o, viewer, shop, courierRow, deliveredAt, rejectReason) {
  const isCourier = viewer.role === 'courier';
  const assigned = isCourier && o.courier_id === viewer.courierId;
  const view = {
    id: o.id, number: '#' + o.number, shop_id: o.shop_id,
    shop_name: shop?.shop_name || '', trade_name: shop?.trade_name || '',
    shop_address: shop ? `${shop.street}, ${shop.commune}, Oran` : '',
    // 2 Jan 2027 (PR merchant-address-details): the shop's precise
    // finding details ("Adresse exacte et repère") travel with the order
    // view so the assigned courier sees them; the customer never sees
    // shop data they should not, and this field is shop-side only.
    shop_address_details: shop?.address_details || '',
    shop_lat: shop?.lat ?? null, shop_lng: shop?.lng ?? null,
  
  
    shop_phone: shop?.phone || '', shop_commune: shop?.commune || '',
    distance_km: o.distance_km, food_amount: o.food_amount,
    delivery_amount: o.delivery_amount, total_amount: o.total_amount,
    pickup_lat: o.pickup_lat ?? null, pickup_lng: o.pickup_lng ?? null,
    delivery_photo_url: o.delivery_photo ? '/api/files/' + o.delivery_photo : null,
    items: JSON.parse(o.items || '[]'), notes: o.notes, prep_minutes: o.prep_minutes,
    status: o.status, created_at: o.created_at, updated_at: o.updated_at,
    courier_id: o.courier_id || null,
  };
  // Assigned-courier identity + live GPS (only for the admin, the owning
  // shop, or the assigned courier himself — offers have no courier yet).
  // Field names match what blancoo-adapter.js mapOrderView() reads.
  const showCourier = viewer.role !== 'courier' || assigned;
  if (o.courier_id && showCourier && courierRow) {
    const c = courierRow;
    view.courier_name = c.name || '';
    view.courier_phone = c.phone || '';
    view.courier_vehicle = c.vehicle || '';
    view.courier_lat = c.last_lat ?? null;
    view.courier_lng = c.last_lng ?? null;
    view.courier_location_at = c.last_gps_at ?? null;
  }
  // deliveredAt: timestamp of the 'delivered' order event (orders table has
  // no delivered_at column; the event log is the source of truth).
  view.delivered_at = deliveredAt;
  // rejectReason: the note stored on the 'rejected' event by the decide
  // handler (setOrderStatus puts the admin's reason in the event note).
  view.reject_reason = rejectReason;
  if (!isCourier || assigned) {
    view.customer_name = o.customer_name; view.customer_surname = o.customer_surname;
    view.customer_phone = o.customer_phone; view.customer_address = o.customer_address;
    view.customer_commune = o.customer_commune; view.customer_lat = o.customer_lat; view.customer_lng = o.customer_lng;
  }
  // CLOSURE 1 — F7 (20 Dec 2026), superseded 21 Dec 2026 (notes #17/#18),
  // then REINSTATED 31 Dec 2026 (Stage 5 — user decision "5 كود و ليس
  // صورة", code not photo): the delivery code is generated at order
  // creation, returned ONCE in the create-order response so the shop can
  // give it to the customer, stored only as delivery_code_hash, and
  // verified by /deliver (5 wrong attempts lock it for 15 minutes).
  // What has NOT changed: no order view carries a code — not for the
  // shop, not for the admin, and never for the courier (the courier
  // types the code the customer gives him; he must never read it from
  // the app). deliver-photo keeps its photo proof as a separate
  // endpoint; its filename stays exposed above as delivery_photo_url.
  return view;
}

// Single order: unchanged behaviour (up to 4 queries for 1 order is fine).
function orderView(db, o, viewer) {
  const shop = db.prepare('SELECT trade_name, shop_name, street, address_details, commune, lat, lng, phone FROM shops WHERE id=?').get(o.shop_id);
  const isCourier = viewer.role === 'courier';
  const assigned = isCourier && o.courier_id === viewer.courierId;
  const showCourier = viewer.role !== 'courier' || assigned;
  const courierRow = (o.courier_id && showCourier)
    ? db.prepare('SELECT c.*, u.name FROM couriers c JOIN users u ON u.id=c.user_id WHERE c.id=?').get(o.courier_id)
    : null;
  const deliveredAt = db.prepare("SELECT MAX(at) AS t FROM order_events WHERE order_id=? AND status='delivered'").get(o.id)?.t || null;
  const rejectRow = db.prepare("SELECT note FROM order_events WHERE order_id=? AND status='rejected' ORDER BY at DESC LIMIT 1").get(o.id);
  return buildOrderView(o, viewer, shop, courierRow, deliveredAt, rejectRow ? rejectRow.note : null);
}

// A whole page of orders, enriched with 4 queries total (not 4 per
// order): shops, couriers, delivered times, reject reasons — one
// IN (...) each. Pages are at most 20 rows, far below SQLite's
// variable limit.
function orderViews(db, rows, viewer) {
  if (!rows.length) return [];
  const shopIds = [...new Set(rows.map(o => o.shop_id))];
  const shops = new Map(db.prepare(`SELECT id, trade_name, shop_name, street, address_details, commune, lat, lng, phone FROM shops WHERE id IN (${inList(shopIds)})`).all(...shopIds).map(s => [s.id, s]));
  const courierIds = [...new Set(rows.map(o => o.courier_id).filter(Boolean))];
  const couriers = new Map(courierIds.length
    ? db.prepare(`SELECT c.*, u.name FROM couriers c JOIN users u ON u.id=c.user_id WHERE c.id IN (${inList(courierIds)})`).all(...courierIds).map(c => [c.id, c])
    : []);
  const orderIds = rows.map(o => o.id);
  const delivered = new Map(db.prepare(`SELECT order_id, MAX(at) AS t FROM order_events WHERE order_id IN (${inList(orderIds)}) AND status='delivered' GROUP BY order_id`).all(...orderIds).map(r => [r.order_id, r.t]));
  const rejects = new Map(db.prepare(`SELECT e.order_id, e.note FROM order_events e WHERE e.order_id IN (${inList(orderIds)}) AND e.status='rejected' AND e.at = (SELECT MAX(at) FROM order_events WHERE order_id = e.order_id AND status='rejected')`).all(...orderIds).map(r => [r.order_id, r.note]));
  return rows.map(o => buildOrderView(o, viewer, shops.get(o.shop_id), couriers.get(o.courier_id), delivered.get(o.id) ?? null, rejects.get(o.id) ?? null));
}

function saveUpload(kind, b64) {
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > MAX_UPLOAD_BYTES) throw new Error('FILE_TOO_LARGE');
  const ext = imageBytesOk(buf);
  if (!ext) throw new Error('IMAGE_INVALID');
  fs.mkdirSync(config.uploadDir, { recursive: true });
  // PHASE 3 (20 Dec 2026): `kind` used to come straight from the client
  // (courier document kinds at registration) into the filename:
  // kind='../../../tmp/x' wrote a valid image OUTSIDE the upload dir.
  // Strip everything but [A-Za-z0-9_-] so the name can never contain a
  // separator, and cap its length. The random suffix already guarantees
  // uniqueness; the kind is only a human-readable prefix.
  const safeKind = String(kind || 'file').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 30) || 'file';
  const name = `${randomId(safeKind + '_')}.${ext}`;
  fs.writeFileSync(path.join(config.uploadDir, name), buf);
  return name;
}

// CLOSURE 1 — A7: email verification. Mint a single-use token, email
// the link, record email_verified_at on use. FAIL-OPEN BY DESIGN: a mail
// failure is logged and leaves verification pending — it NEVER fails
// registration and NEVER blocks login. Admin approval remains the only
// gate. Verification is informational: the admin panel shows the status
// (/api/admin/accounts returns email_verified_at) and the user sees it
// in /api/me.
// 26 Dec 2026 (systems concepts — message queue): the mail is ENQUEUED
// (see src/queue.js) instead of awaited — registration returns at once
// and the worker sends the link. The token row is already stored, so a
// delayed mail loses nothing.
async function sendVerificationEmail(db, user) {
  try {
    const token = randomBytes(24).toString('hex');
    db.prepare('UPDATE email_verifications SET used=1 WHERE user_id=? AND used=0').run(user.id);
    db.prepare('INSERT INTO email_verifications (id, user_id, token_hash, expires_at, created_at) VALUES (?,?,?,?,?)')
      .run(randomId('ev_'), user.id, tokenHash(token), Date.now() + 24 * 3600 * 1000, Date.now());
    const link = `${config.baseUrl.replace(/\/$/, '')}/api/verify-email?token=${token}`;
    const { title, body } = verifyMail(link);
    enqueueMail({ to: user.email, subject: title, text: body });
    return { sent: true };
  } catch (e) {
    console.error('[verify] verification mail failed (registration unaffected):', e.message);
    return { sent: false };
  }
}
function verifyEmailToken(db, token) {
  if (!/^[0-9a-f]{48}$/.test(String(token || ''))) return { ok: false, error: 'INVALID_TOKEN' };
  const row = db.prepare('SELECT * FROM email_verifications WHERE token_hash=? AND used=0').get(tokenHash(token));
  if (!row) return { ok: false, error: 'INVALID_TOKEN' };
  if (row.expires_at < Date.now()) return { ok: false, error: 'TOKEN_EXPIRED' };
  db.prepare('UPDATE email_verifications SET used=1 WHERE id=?').run(row.id);
  db.prepare('UPDATE users SET email_verified_at=? WHERE id=?').run(Date.now(), row.user_id);
  return { ok: true, userId: row.user_id };
}
// 22 Dec 2026 (notes #24/#26): the requester's CURRENT order — the
// latest order still in an active stage (one the admin can still act on),
// or null. Used to enrich support tickets and the admin contact list so
// the admin sees at a glance what the requester is doing right now.
const ACTIVE_ORDER_STATUSES = ['pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'arrived_customer'];
function currentOrderForUser(db, userId, role) {
  const inList = ACTIVE_ORDER_STATUSES.map((s) => `'${s}'`).join(',');
  let row = null;
  if (role === 'courier') {
    const c = db.prepare('SELECT id FROM couriers WHERE user_id=?').get(userId);
    if (c) row = db.prepare(`SELECT number, status FROM orders WHERE courier_id=? AND status IN (${inList}) ORDER BY updated_at DESC LIMIT 1`).get(c.id);
  } else if (role === 'merchant') {
    const s = db.prepare('SELECT id FROM shops WHERE user_id=?').get(userId);
    if (s) row = db.prepare(`SELECT number, status FROM orders WHERE shop_id=? AND status IN (${inList}) ORDER BY updated_at DESC LIMIT 1`).get(s.id);
  }
  return row ? { number: '#' + row.number, status: row.status } : null;
}

// 22 Dec 2026 (note #24): enrich a support ticket for the admin view —
// Perf (26 Dec 2026, fix #7): batched currentOrderForUser — one query
// per role for a whole list of users, instead of 2 queries per user.
// Returns Map user_id -> { number, status } | null. The latest active
// order per user wins (ORDER BY updated_at DESC, first row kept).
function currentOrdersForUsers(db, pairs) {
  const out = new Map(pairs.map(p => [p.user_id, null]));
  const courierUsers = pairs.filter(p => p.role === 'courier').map(p => p.user_id);
  const merchantUsers = pairs.filter(p => p.role === 'merchant').map(p => p.user_id);
  if (courierUsers.length) {
    const cmap = new Map(db.prepare(`SELECT user_id, id FROM couriers WHERE user_id IN (${inList(courierUsers)})`).all(...courierUsers).map(c => [c.user_id, c.id]));
    const byCourierId = new Map([...cmap].map(([uid, cid]) => [cid, uid]));
    const ids = [...cmap.values()];
    if (ids.length) {
      const rows = db.prepare(`SELECT courier_id, number, status FROM orders WHERE courier_id IN (${inList(ids)}) AND status IN (${ACTIVE_ORDER_STATUSES.map(s => `'${s}'`).join(',')}) ORDER BY updated_at DESC`).all(...ids);
      const seen = new Set();
      for (const r of rows) {
        if (seen.has(r.courier_id)) continue;
        seen.add(r.courier_id);
        out.set(byCourierId.get(r.courier_id), { number: '#' + r.number, status: r.status });
      }
    }
  }
  if (merchantUsers.length) {
    const smap = new Map(db.prepare(`SELECT user_id, id FROM shops WHERE user_id IN (${inList(merchantUsers)})`).all(...merchantUsers).map(s => [s.user_id, s.id]));
    const byShopId = new Map([...smap].map(([uid, sid]) => [sid, uid]));
    const ids = [...smap.values()];
    if (ids.length) {
      const rows = db.prepare(`SELECT shop_id, number, status FROM orders WHERE shop_id IN (${inList(ids)}) AND status IN (${ACTIVE_ORDER_STATUSES.map(s => `'${s}'`).join(',')}) ORDER BY updated_at DESC`).all(...ids);
      const seen = new Set();
      for (const r of rows) {
        if (seen.has(r.shop_id)) continue;
        seen.add(r.shop_id);
        out.set(byShopId.get(r.shop_id), { number: '#' + r.number, status: r.status });
      }
    }
  }
  return out;
}

// requester name + phone, their current order (number + stage, if any),
// the request/order type (kind) and what they need (first message
// excerpt). Additive only: the raw ticket row is kept whole.
// Perf (26 Dec 2026, fix #7): batched enrichTicket — one query each
// for users, first messages and current orders, for the whole page
// (was up to 4 queries per ticket). Single-ticket callers can use
// enrichTickets(db, [t])[0].
function enrichTickets(db, rows) {
  if (!rows.length) return [];
  const userIds = [...new Set(rows.map(t => t.user_id))];
  const users = new Map(db.prepare(`SELECT id, name, phone FROM users WHERE id IN (${inList(userIds)})`).all(...userIds).map(u => [u.id, u]));
  const ticketIds = rows.map(t => t.id);
  const firsts = new Map(db.prepare(`SELECT m.ticket_id, m.body FROM ticket_messages m WHERE m.ticket_id IN (${inList(ticketIds)}) AND m.at = (SELECT MIN(at) FROM ticket_messages WHERE ticket_id = m.ticket_id)`).all(...ticketIds).map(m => [m.ticket_id, m.body]));
  const currents = currentOrdersForUsers(db, rows.map(t => ({ user_id: t.user_id, role: t.role })));
  return rows.map(t => {
    const u = users.get(t.user_id);
    const current = currents.get(t.user_id);
    const first = firsts.get(t.id);
    return {
      ...t,
      requester_name: u ? u.name : null,
      requester_phone: u ? u.phone : null,
      requester_role: t.role,
      current_order_number: current ? current.number : null,
      current_order_status: current ? current.status : null,
      first_message: first ? first.slice(0, 200) : null,
    };
  });
}

function htmlPage(res, status, title, body) {
  const doc = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Blancoo — ${title}</title></head><body style="font-family:sans-serif;max-width:560px;margin:40px auto;padding:0 16px"><h1>${title}</h1><p>${body}</p><p><a href="${config.baseUrl}">Ouvrir Blancoo</a></p></body></html>`;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(doc) });
  res.end(doc);
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
export async function handleApi(db, req, res, url) {
  const p = url.pathname;
  const q = Object.fromEntries(url.searchParams);
  // X-Forwarded-For is client-controlled input: honour it only when the
  // server runs behind a known trusted proxy (TRUST_PROXY=1). Otherwise
  // any client could spoof its source and evade (or trigger) the
  // per-source rate limit / block for someone else's address.
  const source = (config.trustProxy ? (req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress || 'unknown';
  try {
    // ---- systems concepts: rate limiting (P4, 26 Dec 2026) ----
    // One bot must not flood the server. Three fixed-window buckets
    // (see src/ratelimit.js): general 120/min, auth 20/min, order
    // create 30/min — per session when the request carries a valid
    // session cookie, per source IP otherwise. /api/health is exempt
    // (uptime monitors must never be throttled). Over the limit the
    // answer is 429 RATE_LIMITED + a Retry-After header; the existing
    // 5-fail source block still guards logins separately.
    if (p !== '/api/health') {
      const key = rateLimitKey(req, source);
      const isAuthRoute = (req.method === 'POST' && ['/api/login', '/api/login/2fa', '/api/login/2fa/resend', '/api/register', '/api/request-reset', '/api/reset-password', '/api/auth/google/complete'].includes(p))
        || (req.method === 'GET' && ['/api/auth/google/start', '/api/auth/google/callback'].includes(p));
      const isOrderCreate = p === '/api/orders' && req.method === 'POST';
      const limiter = isOrderCreate ? orderLimiter : isAuthRoute ? authLimiter : generalLimiter;
      const rl = limiter.check(key);
      if (!rl.allowed) {
        recordRateLimited();
        res.setHeader('Retry-After', String(rl.retryAfterSec));
        return err(res, 429, 'RATE_LIMITED', `Too many requests. Try again in ${rl.retryAfterSec}s.`);
      }
    }
    // ---- public ----
    if (p === '/api/health' && req.method === 'GET') return json(res, 200, { ok: true, app: 'blancoo-server', time: new Date().toISOString() });
    if (p === '/api/setup-needed' && req.method === 'GET') {
      const c = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='admin'").get().c;
      return json(res, 200, { ok: true, needed: c === 0 });
    }
    if (p === '/api/communes' && req.method === 'GET') return json(res, 200, { ok: true, communes: ORAN_COMMUNES, dairas: ORAN_COMMUNE_DAIRA });
    // 22 Dec 2026 (note #27): referral-code validation for the courier
    // registration form — PUBLIC, so the app can check a code BEFORE the
    // user registers. Returns only the inviter's display name, nothing
    // sensitive. An unknown code is valid:false; registration itself is
    // unchanged (unknown/empty code = no reward, registration succeeds).
    if (p.match(/^\/api\/referral\/[^/]+$/) && req.method === 'GET') {
      const code = decodeURIComponent(p.split('/')[3] || '').trim().toUpperCase();
      const row = code ? db.prepare('SELECT name FROM couriers WHERE referral_code=?').get(code) : null;
      return json(res, 200, { ok: true, valid: !!row, inviter_name: row ? row.name : null, code });
    }
    // Map tile config, served as JS so the admin SPA (a plain <script>, not
    // a module) can read it before any map is built: window.BLANC00_TILES.
    // CARTO needs a free key (CARTO_API_KEY env); without one the maps fall
    // back to OpenStreetMap tiles. The key is a public client-side basemap
    // key — it is meant to be embedded in tile URLs, not kept secret.
    // NOTES 21 DEC 2026 (#6): CARTO Voyager, not Positron (light_all):
    // brighter, more modern-looking for Algeria, same free key, $0/month.
    if (p === '/api/map-tiles.js' && req.method === 'GET') {
      const tiles = config.cartoApiKey
        ? { provider: 'carto', style: 'voyager', url: `https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png?key=${encodeURIComponent(config.cartoApiKey)}`, maxZoom: 20, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>' }
        : { provider: 'osm', style: 'osm', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19, attribution: '© OpenStreetMap' };
      const body = `window.BLANC00_TILES = ${JSON.stringify(tiles)};`;
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Length': Buffer.byteLength(body) });
      return res.end(body);
    }
    if (p === '/api/push/vapid-key' && req.method === 'GET') {
      return json(res, 200, { ok: true, configured: vapidConfigured(), publicKey: vapidPublicKey() });
    }    if (p === '/api/log-error' && req.method === 'POST') {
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

    // ---- admin invite acceptance (note #12, public) ----
    // GET serves the form (plain HTML, no JS — CSP has no inline scripts);
    // POST creates the admin account. The invitee sets their OWN password
    // here — the inviter never knows it and the account holder holds it.
    // The token is single-use, 72 h, stored only as a hash. The new admin
    // logs in with the same email 2FA as the existing admin (twofa_enabled=1).
    if (p === '/api/admin-invite/accept' && req.method === 'GET') {
      const token = String(q.token || '');
      if (!/^[0-9a-f]{48}$/.test(token)) return htmlPage(res, 400, 'Invitation invalide', 'Ce lien d’invitation est invalide ou déjà utilisé.');
      const row = db.prepare('SELECT * FROM admin_invites WHERE token_hash=? AND used=0').get(tokenHash(token));
      if (!row || row.expires_at < Date.now()) return htmlPage(res, 400, 'Invitation expirée', 'Ce lien d’invitation a expiré ou a déjà été utilisé. Demandez à l’administrateur de vous envoyer une nouvelle invitation.');
      const doc = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Blancoo — Invitation administrateur</title></head><body style="font-family:sans-serif;max-width:560px;margin:40px auto;padding:0 16px"><h1>Devenir administrateur Blancoo</h1><p>Invitation pour <b>${esc(row.email)}</b>. Choisissez votre nom et votre mot de passe (8 caractères minimum) — c’est vous qui les détenez, personne d’autre ne les connaît.</p><form method="POST" action="/api/admin-invite/accept"><input type="hidden" name="token" value="${esc(token)}"><p><label>Nom complet<br><input name="name" required style="width:100%;padding:8px"></label></p><p><label>Mot de passe (8+ caractères)<br><input name="password" type="password" required minlength="8" style="width:100%;padding:8px"></label></p><p><button type="submit" style="padding:10px 20px">Créer mon compte administrateur</button></p></form></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(doc) });
      return res.end(doc);
    }
    if (p === '/api/admin-invite/accept' && req.method === 'POST') {
      // The invite form posts application/x-www-form-urlencoded, not JSON.
      const raw = await new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
      });
      const form = Object.fromEntries(new URLSearchParams(raw));
      const token = String(form.token || '');
      if (!/^[0-9a-f]{48}$/.test(token)) return htmlPage(res, 400, 'Invitation invalide', 'Ce lien d’invitation est invalide ou déjà utilisé.');
      const row = db.prepare('SELECT * FROM admin_invites WHERE token_hash=? AND used=0').get(tokenHash(token));
      if (!row || row.expires_at < Date.now()) return htmlPage(res, 400, 'Invitation expirée', 'Ce lien d’invitation a expiré ou a déjà été utilisé. Demandez à l’administrateur de vous envoyer une nouvelle invitation.');
      const name = cleanStr(form.name || '', 100);
      const password = String(form.password || '');
      if (!name || password.length < 8) return htmlPage(res, 400, 'Informations invalides', 'Le nom est requis et le mot de passe doit contenir au moins 8 caractères. Revenez en arrière et réessayez.');
      if (db.prepare('SELECT 1 FROM users WHERE email=?').get(row.email)) return htmlPage(res, 400, 'Compte existant', 'Un compte existe déjà pour cette adresse e-mail.');
      const id = randomId('u_');
      db.prepare('INSERT INTO users (id, role, email, name, phone, password_hash, status, twofa_enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, 'admin', row.email, name, '', hashPassword(password), 'active', 1, Date.now());
      db.prepare('UPDATE admin_invites SET used=1 WHERE id=?').run(row.id);
      audit(db, id, 'accept_admin_invite', row.email);
      return htmlPage(res, 200, 'Compte administrateur créé', 'Votre compte administrateur est créé. Connectez-vous : un code de vérification vous sera envoyé par e-mail à chaque connexion (vérification en deux étapes).');
    }

    // ---- register (merchant / courier only; documents validated BEFORE the account is created) ----
    if (p === '/api/register' && req.method === 'POST') {
      const b = await readBody(req);
      // Hub commune key ('oran', 'el_kerma', ...) -> Railway commune name
      // ('Oran', 'Karma', ...). Same table as blancoo-adapter.js.
      // 21 Dec 2026 (note #23): all 26 communes, same values as
      // ORAN_COMMUNES in src/util.js.
      const COMMUNE_KEY_TO_NAME = {
        oran: 'Oran',
        bir_el_djir: 'Bir El Djir', hassi_ben_okba: 'Hassi Ben Okba', hassi_bounif: 'Hassi Bounif',
        es_senia: 'Es Senia', el_kerma: 'Karma', sidi_chami: 'Sidi Chami',
        ain_turk: 'Ain Turk', el_ancor: 'El Ancor', mers_el_kebir: 'Mers El Kebir', bousfer: 'Bousfer',
        gdyel: 'Gdyel', ben_freha: 'Ben Freha', hassi_mefsoukh: 'Hassi Mefsoukh',
        arzew: 'Arzew', sidi_ben_yebka: 'Sidi Ben Yebka',
        ain_bia: 'Ain Bia', bethioua: 'Bethioua', marsa_el_hadjadj: 'Marsa El Hadjadj',
        ain_el_kerma: 'Ain El Kerma', boutlelis: 'Boutlelis', misserghin: 'Misserghin',
        boufatis: 'Boufatis', el_braya: 'El Braya', oued_tlelat: 'Oued Tlelat', tafraoui: 'Tafraoui',
      };
      const communeName = (k) => COMMUNE_KEY_TO_NAME[k] || k;
      if (sourceBlocked(db, source)) return err(res, 429, 'SOURCE_BLOCKED', 'Too many attempts from this network. Try again in 15 minutes.');
      // 26 Dec 2026 (reel 3 — load test): registration flood cap. A bot
      // could create 100+ accounts from one source because /api/register
      // never recorded a security event. At >= 10 successful registrations
      // in the last hour from this source, refuse with 429. Checked early,
      // before the expensive scryptSync, so a flood is stopped fast.
      if (!registerAllowed(db, source)) return err(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many registrations from this network. Try again later.');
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
        // Shop GPS is OPTIONAL at registration now (the app collects it in
        // the separate updateShopLocation step). When supplied it must be
        // inside Oran; when missing it is stored NULL until the shop sets it.
        if (b.lat !== undefined && b.lat !== null && b.lng !== undefined && b.lng !== null) {
          if (!isNum(b.lat) || !isNum(b.lng) || !inOran(b.lat, b.lng)) return err(res, 400, 'GPS_OUT_OF_ORAN', 'The shop GPS location must be inside Oran');
        }
        // 1 Jan 2027 (item 2): the merchant app sends the commercial-
        // register photo as `document: { dataBase64 }` at registration
        // (its dataUrlParts() shape, same as POST /api/documents).
        // The old code ignored it, so the photo was dropped — and a
        // pending account cannot log in to use POST /api/documents
        // (login refuses non-active accounts; /api/documents also
        // requires an approved shop). Accept + validate it here,
        // before the account is created, exactly like the courier
        // documents below. Optional on purpose: the app UI already
        // requires the photo (its validateStep2 blocks submit without
        // it), so every real registration carries it; requiring it
        // here would break the existing test suite's merchant
        // registrations for no user-facing gain. `document.data` is
        // accepted too, for symmetry with courier `documents[].data`.
        let merchantDoc = null;
        if (b.document && typeof b.document === 'object') {
          merchantDoc = b.document.dataBase64 || b.document.data || null;
        }
        if (merchantDoc) docs = [{ kind: 'register_document', data: merchantDoc }];
        shop = b;
      } else {
        if (!['motorbike', 'car', 'bicycle'].includes(b.vehicle)) return err(res, 400, 'INVALID_INPUT', 'Vehicle is required (motorbike, car or bicycle)');
        const need = ['id', 'vehicle_photo', 'bag_photo'];
        if (b.vehicle !== 'bicycle') need.push('licence');
        need.push('face_front', 'face_right', 'face_left', 'face_up', 'id_selfie');
        const got = {};
        // PHASE 3 (20 Dec 2026): only KNOWN document kinds are accepted.
        // Previously every client-supplied kind was saved (and its raw
        // value went into the upload filename + courier_documents.kind),
        // so an attacker could smuggle arbitrary kinds / path separators.
        const KNOWN_DOC_KINDS = new Set(need);
        for (const d of (b.documents || [])) { if (d && d.kind && KNOWN_DOC_KINDS.has(d.kind) && d.data) got[d.kind] = d.data; }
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
      // BEGIN IMMEDIATE (not deferred): the referral-code uniqueness check
      // and the reward grant below must serialize with other registrations,
      // or two couriers registering at once could take the same code / grant.
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO users (id, role, email, name, phone, password_hash, status, created_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(userId, b.role, email, cleanStr(b.name, 100), cleanStr(b.phone, 30), hashPassword(b.password), 'pending', Date.now());
        if (shop) {
          const shopId = randomId('s_');
          db.prepare('INSERT INTO shops (id, user_id, trade_name, shop_name, phone, street, address_details, commune, lat, lng, open_hours, register_number, register_document, specialty, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(shopId, userId, cleanStr(shop.trade_name, 100), cleanStr(shop.shop_name, 100), cleanStr(shop.phone, 30), cleanStr(shop.street, 200), cleanStr(shop.address_details, 500), shop.commune, shop.lat ?? null, shop.lng ?? null, cleanStr(shop.open_hours || ''), cleanStr(shop.register_number || ''), savedDocs.length ? savedDocs[0].path : '', cleanStr(shop.specialty || 'fastfood', 30), 'pending', Date.now());
        } else {
          const courierId = randomId('c_');
          // PHASE 13 A8: referral codes are unique per courier (see
          // uniqueReferralCode above) — two phones sharing the last 4
          // digits no longer collide on one code.
          const refCode = uniqueReferralCode(db, b.phone);
          db.prepare('INSERT INTO couriers (id, user_id, name, phone, vehicle, status, commune, referral_code, referred_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
            .run(courierId, userId, cleanStr(courier.name, 100), cleanStr(courier.phone, 30), courier.vehicle, 'pending', communeName(courier.commune || b.commune || ''), refCode, cleanStr(courier.referred_by || ''), Date.now());
          for (const d of savedDocs) {
            db.prepare('INSERT INTO courier_documents (id, courier_id, kind, path, created_at) VALUES (?,?,?,?,?)')
              .run(randomId('d_'), courierId, d.kind, d.path, Date.now());
          }
          if (courier.referred_by) {
            const inviter = db.prepare('SELECT id FROM couriers WHERE referral_code=?').get(courier.referred_by);
            // PHASE 13 A8 anti-fraud (reward AMOUNT unchanged: 2000 DZD):
            // (a) self-referral pays nothing — the new courier's own code
            // matches referred_by because his row was just inserted above,
            // so the inviter must not be himself; (b) one code pays ONCE —
            // only the first referee earns the inviter a reward, further
            // referees with the same code earn nothing (enforced here and
            // by the partial UNIQUE index on rewards, one referral row per
            // courier). WHEN the reward is granted does not change.
            if (inviter && inviter.id !== courierId) {
              const alreadyPaid = db.prepare("SELECT 1 FROM rewards WHERE courier_id=? AND kind='referral'").get(inviter.id);
              if (!alreadyPaid) {
                db.prepare('INSERT INTO rewards (id, courier_id, kind, amount, at) VALUES (?,?,?,?,?)')
                  .run(randomId('r_'), inviter.id, 'referral', 2000, Date.now());
              }
            }
          }
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      audit(db, userId, 'register', email, b.role);
      // 26 Dec 2026 (reel 3 — load test): record the successful
      // registration so the per-source hourly cap above can count it.
      // Placed here, still in the synchronous section (before the first
      // await), so concurrent requests see each other's events.
      recordSecurityEvent(db, source, 'register', email);
      // 21 Dec 2026 (note #21): a new shop/courier waiting for approval
      // alerts the admin on every channel (in-app + email + Telegram).
      background(alertAdmins(db, {
        title: 'New registration',
        body: `${b.role === 'merchant' ? 'Shop' : 'Courier'} ${b.name} is waiting for approval`,
        kind: 'support_new',
        emailSubject: `Blancoo — ${b.role === 'merchant' ? 'nouvelle boutique' : 'nouveau livreur'} en attente`,
        emailBody: `${b.role === 'merchant' ? 'Une nouvelle boutique' : 'Un nouveau livreur'} attend votre approbation :\n${b.name} (${email})\nOuvrez l’administration Blancoo pour accepter ou refuser.`,
        telegramText: `Blancoo — ${b.role === 'merchant' ? 'nouvelle boutique' : 'nouveau livreur'} en attente : ${b.name} (${email})`,
      }), 'admin-alert');
      // CLOSURE 1 — A7: verification mail. Fail-open (see helper): a
      // mail failure never fails registration.
      background(sendVerificationEmail(db, { id: userId, email }), 'verify-mail');
      return json(res, 200, { ok: true, message: 'Registration received. An admin must approve your account before you can log in.' });
    }

    // CLOSURE 1 — A7: email verification. The link in the registration
    // mail lands here (GET, HTML page for a human click); the apps use
    // the POST JSON form. Single-use, 24 h. Verification is NOT a login
    // gate — admin approval is.
    if (p === '/api/verify-email' && req.method === 'GET') {
      const r = verifyEmailToken(db, q.token || '');
      if (r.ok) return htmlPage(res, 200, 'E-mail vérifié', 'Votre adresse e-mail est vérifiée. Votre compte attend toujours l’approbation de l’administrateur avant la connexion.');
      if (r.error === 'TOKEN_EXPIRED') return htmlPage(res, 400, 'Lien expiré', 'Ce lien de vérification a expiré. Connectez-vous et demandez un nouveau lien.');
      return htmlPage(res, 400, 'Lien invalide', 'Ce lien de vérification est invalide ou déjà utilisé.');
    }
    if (p === '/api/verify-email' && req.method === 'POST') {
      const b = await readBody(req);
      const r = verifyEmailToken(db, b.token || '');
      if (!r.ok) return err(res, 400, r.error === 'TOKEN_EXPIRED' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN', r.error === 'TOKEN_EXPIRED' ? 'The verification link expired' : 'Invalid or already-used verification link');
      return json(res, 200, { ok: true, message: 'Email verified.' });
    }

    // ---- login (with 2FA step for admins) ----
    if (p === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      if (sourceBlocked(db, source)) return err(res, 429, 'SOURCE_BLOCKED', 'Too many attempts from this network. Try again in 15 minutes.');
      const email = (b.email || '').toLowerCase();
      const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      const hashToCheck = user ? user.password_hash : DUMMY_HASH; // same work for unknown emails (no enumeration)
      const pwOk = user && verifyPassword(b.password || '', hashToCheck);
      if (!pwOk) {
        recordSecurityEvent(db, source, 'auth_fail', email);
        return err(res, 401, 'BAD_CREDENTIALS', 'Wrong email or password');
      }
      // Transparent hash upgrade (same pattern as the Hub): a migrated Hub
      // password that just verified is re-hashed to scrypt, so the Hub
      // format is only ever checked once per account.
      if (user && isHubPasswordHash(user.password_hash)) {
        db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(b.password), user.id);
      }
      if (!accountSpacingOk(db, email)) return err(res, 429, 'TOO_FAST', 'Wait a few seconds and try again');
      if (user.status !== 'active') return err(res, 403, 'ACCOUNT_NOT_ACTIVE', 'Your account is waiting for admin approval');
      if (user.must_reset_password) return err(res, 403, 'MUST_RESET_PASSWORD', 'Reset your password first');
      // Honour the admin's 2FA toggle: previously `config.admin2fa`
      // (default true) forced 2FA at every admin login even after the
      // admin switched 2FA off in the interface. config.admin2fa now only
      // sets the default for newly created admins (see setup-admin).
      // SECURITY DECISION GATE: turning 2FA off weakens the admin account;
      // apply this patch only with the owner's explicit approval.
      if (user.role === 'admin' && user.twofa_enabled) {
        const code = makeCode();
        const rowId = randomId('t_');
        db.prepare('UPDATE twofa_codes SET used=1 WHERE user_id=? AND used=0').run(user.id);
        db.prepare('INSERT INTO twofa_codes (id, user_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)')
          .run(rowId, user.id, hashCode(code), Date.now() + 30 * 60 * 1000, Date.now());
        const { title, body } = codeMail('2fa', code, 30);
        background(sendMail(user.email, title, body), 'login-2fa-mail');
        return json(res, 200, { ok: true, need2fa: true, twofaId: rowId });
      }
      return finishLogin(db, res, user);
    }

    if (p === '/api/login/2fa' && req.method === 'POST') {
      const b = await readBody(req);
      const row = db.prepare('SELECT * FROM twofa_codes WHERE id=? AND used=0').get(b.twofaId || '');
      // D9: a code minted for a restore step-up (purpose='restore') must
      // never complete a login, and vice versa.
      if (!row || row.purpose !== 'login' || row.expires_at < Date.now()) return err(res, 401, 'CODE_EXPIRED', 'The code expired. Log in again to get a new one.');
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

    // NEW: resend a fresh 2FA code (Hub action resendTwoFactorCode).
    // Railway had no resend endpoint: an expired code forced a fresh login.
    // The old challenge is invalidated; the new code is valid 30 minutes,
    // single-use, max 5 attempts — same rules as the login 2FA step.
    // Rate limit: max 10 codes per user per hour (same cap as the Hub).
    if (p === '/api/login/2fa/resend' && req.method === 'POST') {
      const b = await readBody(req);
      const row = db.prepare('SELECT * FROM twofa_codes WHERE id=? AND used=0').get(b.twofaId || '');
      // D9: only a login code can be resent as a login code.
      if (!row || row.purpose !== 'login') return err(res, 401, 'CODE_EXPIRED', 'The code expired. Log in again to get a new one.');
      const sentLastHour = db.prepare('SELECT COUNT(*) AS c FROM twofa_codes WHERE user_id=? AND created_at>=?').get(row.user_id, Date.now() - 3600 * 1000).c;
      if (sentLastHour >= 10) return err(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many codes sent. Log in again later.');
      const code = makeCode();
      const newId = randomId('t_');
      db.prepare('UPDATE twofa_codes SET used=1 WHERE user_id=? AND used=0').run(row.user_id);
      db.prepare("INSERT INTO twofa_codes (id, user_id, code_hash, expires_at, purpose, created_at) VALUES (?,?,?,?,?,?)")
        .run(newId, row.user_id, hashCode(code), Date.now() + 30 * 60 * 1000, 'login', Date.now());
      const user = db.prepare('SELECT * FROM users WHERE id=?').get(row.user_id);
      const { title, body } = codeMail('2fa', code, 30);
      background(sendMail(user.email, title, body), '2fa-resend-mail');
      return json(res, 200, { ok: true, twofaId: newId });
    }

    // ---- Google sign-in (idea #32, 22 Dec 2026) ----
    // Server-side OAuth2 code flow: the browser goes to Google, Google
    // sends the code back HERE, the server exchanges it and verifies the
    // id_token signature against Google's JWKS (see src/google-auth.js).
    // The client secret never leaves the server. Google sign-in NEVER
    // creates an account: the Google email must already belong to an
    // approved Blancoo account. Email+password login stays untouched.
    // Admin 2FA still applies — Google does not skip it: an admin with
    // 2FA on gets a 2FA code exactly like a password login, and the
    // existing POST /api/login/2fa completes the login.
    if (p === '/api/auth/google/enabled' && req.method === 'GET') {
      return json(res, 200, { ok: true, enabled: googleEnabled() });
    }
    if (p === '/api/auth/google/start' && req.method === 'GET') {
      if (!googleEnabled()) return err(res, 503, 'GOOGLE_NOT_CONFIGURED', 'Google sign-in is not configured yet');
      if (sourceBlocked(db, source)) return err(res, 429, 'SOURCE_BLOCKED', 'Too many attempts from this network. Try again in 15 minutes.');
      const appName = q.app || '';
      // Allowlist only: any other value is refused, never redirected to.
      // The callback can only ever send the user back to one of these
      // three Blancoo apps (the app is stored with the state row).
      if (!GOOGLE_APPS[appName]) return err(res, 400, 'INVALID_APP', 'Unknown app');
      const state = randomBytes(32).toString('hex');
      db.prepare('INSERT INTO google_oauth_states (id, state_hash, app, expires_at, created_at) VALUES (?,?,?,?,?)')
        .run(randomId('gs_'), tokenHash(state), appName, Date.now() + GOOGLE_STATE_MS, Date.now());
      res.writeHead(302, { Location: googleAuthUrl(state) });
      return res.end();
    }
    if (p === '/api/auth/google/callback' && req.method === 'GET') {
      if (!googleEnabled()) return err(res, 503, 'GOOGLE_NOT_CONFIGURED', 'Google sign-in is not configured yet');
      const state = String(q.state || '');
      const row = state ? db.prepare('SELECT * FROM google_oauth_states WHERE state_hash=? AND used=0').get(tokenHash(state)) : null;
      // No usable state row: the app is unknown (Google returns only
      // code+state), so fall back to the admin app — a fixed allowlisted
      // URL, never anything from the request.
      if (!row || row.expires_at < Date.now()) {
        if (row) db.prepare('UPDATE google_oauth_states SET used=1 WHERE id=?').run(row.id);
        recordSecurityEvent(db, source, 'google_auth_fail', 'callback:bad_state');
        return googleRedirect(res, 'admin', { google_error: 'invalid_state' });
      }
      db.prepare('UPDATE google_oauth_states SET used=1 WHERE id=?').run(row.id);
      let email;
      try {
        const idToken = await exchangeGoogleCode(String(q.code || ''));
        email = await verifyGoogleIdToken(idToken);
      } catch (e) {
        recordSecurityEvent(db, source, 'google_auth_fail', 'callback:google_failed');
        return googleRedirect(res, row.app, { google_error: 'google_failed' });
      }
      const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      if (!user) return googleRedirect(res, row.app, { google_error: 'no_account' });
      if (user.status !== 'active') return googleRedirect(res, row.app, { google_error: 'not_active' });
      if (user.must_reset_password) return googleRedirect(res, row.app, { google_error: 'reset_required' });
      if (user.role === 'admin' && user.twofa_enabled) {
        // EXACTLY like /api/login: mint a login-purpose 2FA code (30
        // min, single-use, max 5 attempts) and email it. The existing
        // POST /api/login/2fa completes the login — no session yet.
        const code = makeCode();
        const rowId = randomId('t_');
        db.prepare('UPDATE twofa_codes SET used=1 WHERE user_id=? AND used=0').run(user.id);
        db.prepare('INSERT INTO twofa_codes (id, user_id, code_hash, expires_at, purpose, created_at) VALUES (?,?,?,?,?,?)')
          .run(rowId, user.id, hashCode(code), Date.now() + 30 * 60 * 1000, 'login', Date.now());
        const { title, body } = codeMail('2fa', code, 30);
        background(sendMail(user.email, title, body), 'google-2fa-mail');
        audit(db, user.id, 'google_login_2fa', user.email);
        return googleRedirect(res, row.app, { twofaId: rowId });
      }
      const loginCode = randomBytes(32).toString('hex');
      db.prepare('INSERT INTO google_login_codes (id, code_hash, user_id, expires_at, created_at) VALUES (?,?,?,?,?)')
        .run(randomId('gc_'), tokenHash(loginCode), user.id, Date.now() + GOOGLE_CODE_MS, Date.now());
      return googleRedirect(res, row.app, { google_code: loginCode });
    }
    if (p === '/api/auth/google/complete' && req.method === 'POST') {
      const b = await readBody(req);
      const code = String(b.code || '');
      const row = code ? db.prepare('SELECT * FROM google_login_codes WHERE code_hash=? AND used=0').get(tokenHash(code)) : null;
      if (!row || row.expires_at < Date.now()) {
        recordSecurityEvent(db, source, 'google_auth_fail', 'complete:bad_code');
        return err(res, 401, 'CODE_EXPIRED', 'The Google sign-in code expired or is invalid. Try again.');
      }
      db.prepare('UPDATE google_login_codes SET used=1 WHERE id=?').run(row.id);
      const user = db.prepare('SELECT * FROM users WHERE id=?').get(row.user_id);
      if (!user || user.status !== 'active' || user.must_reset_password) return err(res, 403, 'ACCOUNT_NOT_ACTIVE', 'Your account is not active');
      return finishLogin(db, res, user, 'google');
    }

    // ---- password reset ----
    if (p === '/api/request-reset' && req.method === 'POST') {
      const b = await readBody(req);
      const email = (b.email || '').toLowerCase();
      // PHASE 13 A15: per-SOURCE limit (5/hour), in addition to the
      // per-user limit below. It is counted for EVERY request — known or
      // unknown email — so the endpoint cannot be used to probe addresses
      // or flood mail from one network. The response stays identical
      // whether the email exists or not; only the 429 reveals the limit.
      const RESETS_PER_SOURCE_PER_HOUR = 5;
      const resetsFromSource = db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind='password_reset_request' AND source=? AND at>=?").get(source, Date.now() - 3600 * 1000).c;
      if (resetsFromSource >= RESETS_PER_SOURCE_PER_HOUR) {
        return err(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many password-reset requests from this network. Try again later.');
      }
      recordSecurityEvent(db, source, 'password_reset_request', email);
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
          background(sendMail(user.email, title, body), 'reset-mail');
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
    // CLOSURE 1 — A7: request a fresh verification link (logged-in user).
    // At most one per minute; the mail send itself is fail-open.
    if (p === '/api/resend-verification' && req.method === 'POST') {
      const last = db.prepare('SELECT MAX(created_at) AS l FROM email_verifications WHERE user_id=?').get(me.id)?.l || 0;
      if (Date.now() - last < 60 * 1000) return err(res, 429, 'TOO_FAST', 'Wait a minute before requesting another link');
      const r = await sendVerificationEmail(db, me);
      return json(res, 200, { ok: true, sent: r.sent });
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
      const rows = db.prepare(`SELECT ${NOTIF_COLS} FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(me.id, limit, offset);
      const unread = db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id=? AND is_read=0').get(me.id).c;
      return json(res, 200, { ok: true, page, unread, items: rows });
    }
    if (p.startsWith('/api/notifications/') && p.endsWith('/read') && req.method === 'POST') {
      const id = p.split('/')[3];
      db.prepare('UPDATE notifications SET is_read=1 WHERE id=? AND user_id=?').run(id, me.id);
      return json(res, 200, { ok: true });
    }
    // NEW: mark ALL notifications read in one call (Hub markNotificationsRead).

    if (p === '/api/notifications/read-all' && req.method === 'POST') {
      db.prepare('UPDATE notifications SET is_read=1 WHERE user_id=?').run(me.id);
      return json(res, 200, { ok: true });
    }

    // ---- support tickets (all roles) ----
    if (p === '/api/support/tickets' && req.method === 'GET') {
      const { page, limit, offset } = pageOf(q);
      const rows = me.role === 'admin'
        ? db.prepare('SELECT * FROM tickets ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset)
        : db.prepare('SELECT * FROM tickets WHERE user_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(me.id, limit, offset);
      // 22 Dec 2026 (note #24): enriched with requester info, current
      // order and first message (see enrichTicket above).
      return json(res, 200, { ok: true, page, items: enrichTickets(db, rows) });
    }
    if (p === '/api/support/tickets' && req.method === 'POST') {
      const b = await readBody(req);
      // 22 Dec 2026 (note #26): the ADMIN can open a ticket ON BEHALF of
      // a chosen courier/shop — a real conversation, not subject+message.
      // Body: { user_id } or { role, user_ref } (user id or email),
      // { message } required, { subject } optional (auto-derived from the
      // message, else "Message de l'administration"), { kind } optional
      // (default 'admin_message'), { orderId } optional. The first
      // message is recorded as FROM the admin, the target user is
      // notified, and the action is audited. The courier/shop-initiated
      // flow below is unchanged.
      if (me.role === 'admin') {
        if (!b.message || !String(b.message).trim()) return err(res, 400, 'INVALID_INPUT', 'Message is empty');
        let target = null;
        if (b.user_id) target = db.prepare('SELECT * FROM users WHERE id=?').get(b.user_id);
        else if (b.user_ref) {
          const role = b.role === 'shop' ? 'merchant' : b.role === 'courier' ? 'courier' : null;
          target = db.prepare('SELECT * FROM users WHERE (id=? OR email=?)').get(b.user_ref, String(b.user_ref).toLowerCase());
          if (target && role && target.role !== role) target = null;
        }
        if (!target) return err(res, 404, 'NOT_FOUND', 'User not found');
        if (!['merchant', 'courier'].includes(target.role)) return err(res, 400, 'INVALID_INPUT', 'Support tickets are for shops and couriers');
        const msg = cleanStr(b.message, 2000);
        const subject = cleanStr(b.subject || msg.slice(0, 80) || '', 200) || 'Message de l’administration';
        const id = randomId('tk_');
        db.prepare('INSERT INTO tickets (id, user_id, role, kind, order_id, subject, created_at) VALUES (?,?,?,?,?,?,?)')
          .run(id, target.id, target.role, cleanStr(b.kind || 'admin_message', 50), b.orderId || null, subject, Date.now());
        db.prepare('INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, body, at) VALUES (?,?,?,?,?,?)')
          .run(randomId('tm_'), id, me.id, 'admin', msg, Date.now());
        notify(db, target.id, 'Message from Blancoo support', msg.slice(0, 100), b.orderId || null, 'support_reply');
        audit(db, me.id, 'create_support_ticket', target.email, 'admin');
        return json(res, 200, { ok: true, id });
      }
      const id = randomId('tk_');
      db.prepare('INSERT INTO tickets (id, user_id, role, kind, order_id, subject, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, me.id, me.role, cleanStr(b.kind || 'other', 50), b.orderId || null, cleanStr(b.subject || b.message || 'Support', 200), Date.now());
      if (b.message) db.prepare('INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, body, at) VALUES (?,?,?,?,?,?)')
        .run(randomId('tm_'), id, me.id, me.role, cleanStr(b.message, 2000), Date.now());
      // 21 Dec 2026 (note #21): a support request alerts the admin on
      // every channel (in-app + email + Telegram) so the reply is fast.
      background(alertAdmins(db, {
        title: 'New support ticket',
        body: `${me.name}: ${cleanStr(b.subject || b.kind || '', 100)}`,
        orderId: b.orderId || null,
        kind: 'support_new',
        emailSubject: `Blancoo — demande de support (${me.role === 'merchant' ? 'boutique' : me.role === 'courier' ? 'livreur' : me.role})`,
        emailBody: `${me.name} (${me.email}) demande de l’aide :\n${cleanStr(b.subject || b.kind || '', 200)}\n${cleanStr(b.message || '', 500)}\nOuvrez l’administration Blancoo pour répondre.`,
        telegramText: `Blancoo — support : ${me.name} (${me.role}) — ${cleanStr(b.subject || b.kind || '', 100)}`,
      }), 'admin-alert');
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
      if (other) notify(db, other, 'Support reply', cleanStr(b.body, 100), t.order_id, 'support_reply');
      return json(res, 200, { ok: true });
    }
    if (p.match(/^\/api\/support\/tickets\/[^/]+\/close$/) && req.method === 'POST') {
      // ADMIN-PORT (h): close by the admin OR the ticket owner (Hub parity).
      // Previously admin-only and silently ok on a missing ticket.
      const id = p.split('/')[4];
      const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(id);
      if (!t) return err(res, 404, 'NOT_FOUND', 'Ticket not found');
      if (me.role !== 'admin' && t.user_id !== me.id) return err(res, 403, 'FORBIDDEN', 'Not your ticket');
      db.prepare("UPDATE tickets SET status='closed' WHERE id=?").run(id);
      audit(db, me.id, 'close_ticket', t.subject || id, me.role);
      return json(res, 200, { ok: true });
    }

    // 21 Dec 2026 (note #19): AI support chatbot — the endpoint the
    // merchant app already calls (POST /api/support/chat, role + problem +
    // message) and the courier app calls via its adapter. Rule-based
    // replies only (see supportChatReply above) — never invented. The
    // conversation is stored as a ticket + messages so the admin can see
    // it and reply: an escalated chat stays OPEN and alerts the admin on
    // every channel (note #21); an answered chat is stored CLOSED.
    if (p === '/api/support/chat' && req.method === 'POST') {
      const b = await readBody(req);
      const role = me.role === 'courier' ? 'courier' : me.role === 'merchant' ? 'shop'
        : (b.role === 'courier' ? 'courier' : 'shop');
      const problem = cleanStr(b.problem || '', 200);
      const message = cleanStr(b.message || '', 2000);
      if (!problem && !message) return err(res, 400, 'INVALID_INPUT', 'Describe the problem');
      const { reply, escalate } = supportChatReply(role, problem, message);
      const ticketId = randomId('tk_');
      db.prepare('INSERT INTO tickets (id, user_id, role, kind, order_id, subject, status, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(ticketId, me.id, me.role, 'ai_chat', b.orderId || null, problem || 'Support', escalate ? 'open' : 'closed', Date.now());
      if (message) db.prepare('INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, body, at) VALUES (?,?,?,?,?,?)')
        .run(randomId('tm_'), ticketId, me.id, me.role, message, Date.now());
      db.prepare('INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, body, at) VALUES (?,?,?,?,?,?)')
        .run(randomId('tm_'), ticketId, me.id, 'assistant', reply, Date.now());
      if (escalate) {
        background(alertAdmins(db, {
          title: 'Support escalation',
          body: `${me.name} needs a real agent: ${problem || message}`,
          orderId: b.orderId || null,
          kind: 'support_new',
          emailSubject: 'Blancoo — un client demande un agent réel',
          emailBody: `${me.name} (${me.email}, ${role === 'courier' ? 'livreur' : 'boutique'}) demande un agent réel :\n${problem}\n${message}\nOuvrez l’administration Blancoo pour répondre.`,
          telegramText: `Blancoo — support : ${me.name} demande un agent réel — ${problem || message}`,
        }), 'admin-alert');
      }
      return json(res, 200, { ok: true, reply, escalate, ticket_id: ticketId });
    }

    // ================= MERCHANT =================
    if (me.role === 'merchant') {
      // ---- NEW: shop profile endpoints (Hub actions updateShopLocation /
      // updateShopDetails / uploadProfileImage / uploadDocument). Additive
      // only; no existing route is changed. ----
      if (p === '/api/shop/location' && req.method === 'POST') {
        const b = await readBody(req);
        if (!isNum(b.lat) || !isNum(b.lng) || !inOran(b.lat, b.lng)) return err(res, 400, 'GPS_OUT_OF_ORAN', 'The shop GPS location must be inside Oran');
        db.prepare('UPDATE shops SET lat=?, lng=? WHERE id=?').run(b.lat, b.lng, shopRow.id);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/shop/details' && req.method === 'POST') {
        const b = await readBody(req);
        if (b.isOpen !== undefined) db.prepare('UPDATE shops SET is_open=? WHERE id=?').run(b.isOpen ? 1 : 0, shopRow.id);
        if (typeof b.openingHours === 'string') db.prepare('UPDATE shops SET open_hours=? WHERE id=?').run(cleanStr(b.openingHours, 200), shopRow.id);
        if (typeof b.commercialRegister === 'string') db.prepare('UPDATE shops SET register_number=? WHERE id=?').run(cleanStr(b.commercialRegister, 100), shopRow.id);
        if (typeof b.tradeName === 'string') {
          if (b.tradeName.trim().length < 2) return err(res, 400, 'INVALID_INPUT', 'Trade name is required (2+ characters)');
          db.prepare('UPDATE shops SET trade_name=? WHERE id=?').run(cleanStr(b.tradeName, 100), shopRow.id);
        }
        if (typeof b.address === 'string') {
          if (b.address.trim().length < 3) return err(res, 400, 'INVALID_INPUT', 'Address is required (3+ characters)');
          db.prepare('UPDATE shops SET street=? WHERE id=?').run(cleanStr(b.address, 200), shopRow.id);
        }
        // 2 Jan 2027 (PR merchant-address-details): the Merchant account
        // page sends the shop's precise finding details ("Adresse exacte
        // et repère" — entrance side, main street, landmark) as
        // addressDetails. Stored as its own shops.address_details
        // column, never appended to street; the snake_case spelling is
        // accepted too (registration sends address_details).
        const addrDetails = b.addressDetails ?? b.address_details;
        if (typeof addrDetails === 'string') {
          if (addrDetails.trim().length < 3) return err(res, 400, 'INVALID_INPUT', 'Shop directions are required (3+ characters)');
          db.prepare('UPDATE shops SET address_details=? WHERE id=?').run(cleanStr(addrDetails, 500), shopRow.id);
        }
        return json(res, 200, { ok: true });
      }
      if (p === '/api/shop/photo' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.dataBase64) return err(res, 400, 'INVALID_INPUT', 'No photo provided');
        let name;
        try { name = saveUpload('logo', b.dataBase64); }
        catch (e) {
          if (e.message === 'IMAGE_INVALID') return err(res, 400, 'IMAGE_INVALID', 'The photo is not a real image (JPEG, PNG or WebP only)');
          if (e.message === 'FILE_TOO_LARGE') return err(res, 400, 'FILE_TOO_LARGE', 'The photo is larger than 5 MB');
          throw e;
        }
        db.prepare('UPDATE shops SET logo_url=? WHERE id=?').run(name, shopRow.id);
        return json(res, 200, { ok: true, url: '/api/files/' + name });
      }
      if (p === '/api/documents' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.dataBase64) return err(res, 400, 'INVALID_INPUT', 'No document provided');
        let name;
        try { name = saveUpload('doc', b.dataBase64); }
        catch (e) {
          if (e.message === 'IMAGE_INVALID') return err(res, 400, 'IMAGE_INVALID', 'The document is not a real image (JPEG, PNG or WebP only)');
          if (e.message === 'FILE_TOO_LARGE') return err(res, 400, 'FILE_TOO_LARGE', 'The document is larger than 5 MB');
          throw e;
        }
        db.prepare('UPDATE shops SET register_document=? WHERE id=?').run(name, shopRow.id);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/shop/stats' && req.method === 'GET') {
        const day = Date.now() - 86400 * 1000;
        const orders = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE shop_id=?').get(shopRow.id);
        // PHASE 13 A9: revenue counts DELIVERED orders only. The old query
        // summed total_amount over every order, so a shop with one pending
        // order already showed its full price as revenue.
        const revenue = db.prepare("SELECT COALESCE(SUM(total_amount),0) AS t FROM orders WHERE shop_id=? AND status='delivered'").get(shopRow.id).t;
        // Phase 11 wrong-day fix (migration 002): count by delivery day,
        // not creation day. delivered_at is NULL only for rows delivered
        // before this release that the backfill missed — fall back to
        // created_at for those, so they are still counted once.
        const today = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE shop_id=? AND status='delivered' AND (delivered_at>=? OR (delivered_at IS NULL AND created_at>=?))").get(shopRow.id, day, day);
        const active = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE shop_id=? AND status IN ('pending_admin','searching','assigned','arrived_shop','picked_up','arrived_customer')").get(shopRow.id).c;
        return json(res, 200, { ok: true, shop: shopRow, orders: orders.c, revenue, deliveredToday: today.c, activeOrders: active });
      }
      if (p === '/api/shop/wallet' && req.method === 'GET') {
        const rows = db.prepare("SELECT number, food_amount, delivery_amount, total_amount, created_at FROM orders WHERE shop_id=? AND status='delivered' ORDER BY created_at DESC LIMIT 20").all(shopRow.id);
        const food = db.prepare("SELECT COALESCE(SUM(food_amount),0) AS f, COALESCE(SUM(delivery_amount),0) AS d FROM orders WHERE shop_id=? AND status='delivered'").get(shopRow.id);
        return json(res, 200, { ok: true, foodOwedToShop: food.f, blancooFees: food.d, items: rows.map(o => ({ number: '#' + o.number, food_amount: o.food_amount, delivery_amount: o.delivery_amount, total: o.total_amount, at: o.created_at })) });
      }
      if (p === '/api/orders' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        let rows;
        if (q.status) rows = db.prepare(`SELECT ${ORDER_LIST_COLS} FROM orders WHERE shop_id=? AND status=? ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(shopRow.id, q.status, limit, offset);
        else rows = db.prepare(`SELECT ${ORDER_LIST_COLS} FROM orders WHERE shop_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(shopRow.id, limit, offset);
        return json(res, 200, { ok: true, page, items: orderViews(db, rows, viewer) });
      }
      // FINAL EXECUTION (20 Dec 2026): one-call merchant board, the twin
      // of /api/courier/board. The Pages merchant app polls every cycle:
      // listOrders (which re-called /me on EVERY call just to learn the
      // role) + listNotifications = 3 Railway calls per cycle. This
      // endpoint returns page 1 of the shop's orders + the notifications
      // in ONE call. Pagination still uses /api/orders; the board is the
      // polling cycle only.
      if (p === '/api/shop/board' && req.method === 'GET') {
        const rows = db.prepare(`SELECT ${ORDER_LIST_COLS} FROM orders WHERE shop_id=? ORDER BY created_at DESC LIMIT 20`).all(shopRow.id);
        const notifRows = db.prepare(`SELECT ${NOTIF_COLS} FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 20`).all(me.id);
        const unread = db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id=? AND is_read=0').get(me.id).c;
        return json(res, 200, { ok: true, page: 1, orders: orderViews(db, rows, viewer), hasMore: rows.length === 20, unread, notifications: notifRows });
      }
      if (p === '/api/orders' && req.method === 'POST') {
        const b = await readBody(req);
        if (shopRow.status !== 'approved') return err(res, 403, 'SHOP_NOT_APPROVED', 'Your shop must be approved by the admin first');
        if (shopRow.lat === null || shopRow.lat === undefined || shopRow.lng === null || shopRow.lng === undefined) return err(res, 400, 'SHOP_GPS_REQUIRED', 'Set the exact shop GPS location before creating an order');
        if (!b.customer_name || !isPhone(b.customer_phone || '') || !b.customer_address || !ORAN_COMMUNES.includes(b.customer_commune)) {
          return err(res, 400, 'INVALID_INPUT', 'Customer name, phone, address and an Oran commune are required');
        }
        if (!isNum(b.customer_lat) || !isNum(b.customer_lng) || !inOran(b.customer_lat, b.customer_lng)) {
          return err(res, 400, 'GPS_OUT_OF_ORAN', 'Customer location must be inside Oran');
        }
        // Phase 2, Step 5 (28 Dec 2026): delivery-zone eligibility.
        // Env flag GEO_ZONE_ENFORCEMENT, default OFF — when it is off
        // this block makes ZERO geo calls (zero latency / risk change:
        // behaviour is exactly the pre-Step-5 behaviour). When it is
        // on, the customer point must be inside an ACTIVE delivery
        // zone (ST_Covers, boundary-inclusive — a customer exactly on
        // a shared border is covered). A geo error fails OPEN: the
        // order proceeds as today and the failure is logged + counted
        // (geo_zone_fail_open in /api/admin/metrics) — a Neon outage
        // must never block all orders. No active zones at all also
        // fails open (the flag-enable rule: the check refuses to deny
        // every order when there is nothing to check against).
        if (isZoneEnforcementOn()) {
          try {
            const z = await zoneEligible(b.customer_lat, b.customer_lng);
            if (!z.inside && z.activeCount > 0) {
              return err(res, 400, 'GPS_OUT_OF_DELIVERY_ZONE', 'Customer location is outside the delivery area');
            }
          } catch (e) {
            console.error('[geo] zone eligibility failed, failing open:', e?.message || e);
            recordGeoZoneFailOpen();
          }
        }
        const food = Math.round(Number(b.food_amount));
        if (!isNum(food) || food <= 0) return err(res, 400, 'INVALID_INPUT', 'Food price must be a positive number');
        const distance = haversineKm(shopRow.lat, shopRow.lng, b.customer_lat, b.customer_lng);
        // 22 Dec 2026 (admin prices): new orders use the saved price;
        // defaults (55 DZD/km, min 250 DZD) when nothing was ever saved.
        // Existing orders keep the delivery_amount stored at creation.
        const prices = getDeliveryPrices(db);
        const delivery = deliveryPrice(distance, prices.per_km, prices.min_fee); // server-side only — client prices are ignored
        // 21 Dec 2026 (note #5): the shop GPS snapshot at order time. The
        // app may send pickup_lat/pickup_lng (its live GPS at the shop);
        // when present they must be numeric and inside Oran, else 400.
        // When absent the shop's saved GPS is the pickup point anyway, so
        // the stored value is that snapshot. Pricing still uses the
        // shop's saved GPS -> customer GPS (unchanged).
        let pickupLat = shopRow.lat, pickupLng = shopRow.lng;
        if ((b.pickup_lat !== undefined && b.pickup_lat !== null) || (b.pickup_lng !== undefined && b.pickup_lng !== null)) {
          if (!isNum(b.pickup_lat) || !isNum(b.pickup_lng) || !inOran(b.pickup_lat, b.pickup_lng)) {
            return err(res, 400, 'GPS_OUT_OF_ORAN', 'Pickup location must be inside Oran');
          }
          pickupLat = b.pickup_lat; pickupLng = b.pickup_lng;
        }
        const id = randomId('o_');
        // 31 Dec 2026 (Stage 5 — user decision "5 كود و ليس صورة", code
        // not photo): the delivery code is BACK. One 4-digit code per
        // order, generated once here (before the insert loop, so a
        // number-collision retry keeps the same code for the same order
        // id), stored ONLY as a hash (delivery_code_hash) — the plain
        // code is returned once, in the create response below, and never
        // stored or shown again.
        const deliveryCode = makeDeliveryCode();
        // PHASE 13 F3 — idempotency key (double-submit protection). The
        // client may send a key (body `idempotency_key` or the
        // `Idempotency-Key` header); the key is stored on the order and
        // unique per shop. A repeat with the same key returns the ORIGINAL
        // order (same id and number — no second order, no second
        // notification). The key is OPTIONAL: without it the 60 s
        // duplicate fallback below still protects against fast
        // double-submits.
        const idemKey = cleanStr(b.idempotency_key || req.headers['idempotency-key'] || '', 128) || null;
        const itemsJson = JSON.stringify(Array.isArray(b.items) ? b.items.slice(0, 20) : []);
        // CLOSURE 1 — F7: a replayed order cannot return its code — the
        // code was given once, in the original create response, and is
        // never stored in plain text. The client already holds it from
        // the first response. 31 Dec 2026 (Stage 5 — user decision "5
        // كود و ليس صورة", code not photo): the code is BACK — a fresh
        // create returns the real 4-digit delivery code so the shop can
        // give it to the customer; a replay returns delivery_code: null.
        const orderReply = (o, code) => ({
          ok: true, id: o.id, number: '#' + o.number, distance_km: o.distance_km,
          food_amount: o.food_amount, delivery_amount: o.delivery_amount,
          total_amount: o.total_amount, delivery_code: code || null,
          pickup_lat: o.pickup_lat ?? null, pickup_lng: o.pickup_lng ?? null,
          status: o.status, message: 'Order sent. Searching for an online courier.',
        });
        // Order numbers were MAX(number)+1 read outside any transaction:
        // two orders created at the same instant got the same number and
        // the second insert failed on the UNIQUE constraint (500). Allocate
        // the number and insert the order inside one BEGIN IMMEDIATE
        // transaction (write lock held for the whole step) and retry once
        // on a UNIQUE collision, so concurrent orders get distinct numbers.
        let number = null;
        let orderInserted = false;
        let lastNumberErr = null;
        let replayOrder = null;
        for (let attempt = 0; attempt < 3 && !orderInserted && !replayOrder; attempt++) {
          try {
            db.exec('BEGIN IMMEDIATE');
            if (idemKey) {
              const existing = db.prepare('SELECT * FROM orders WHERE shop_id=? AND idempotency_key=?').get(shopRow.id, idemKey);
              if (existing) { replayOrder = existing; db.exec('COMMIT'); break; }
            }
            if (!idemKey) {
              // No-key double-submit fallback (26 Dec 2026): the key is
              // OPTIONAL, so a client that never sends one could still
              // create 5 orders with 5 fast taps. Same shop + same
              // customer phone + same food + same total + same items,
              // created inside DUPLICATE_ORDER_WINDOW_MS (60 s), replays
              // the ORIGINAL order instead of a second one. Clients
              // SHOULD send an idempotency key (exact replay, no time
              // window); this is the safety net for clients that don't.
              // A genuinely identical order sent after the window still
              // creates a new order — the window is deliberately short.
              const dup = db.prepare(`SELECT * FROM orders WHERE shop_id=? AND customer_phone=? AND food_amount=? AND total_amount=? AND created_at>=? ORDER BY created_at DESC LIMIT 1`).get(shopRow.id, cleanStr(b.customer_phone, 30), food, food + delivery, Date.now() - config.duplicateOrderWindowMs);
              if (dup && dup.items === itemsJson) { replayOrder = dup; db.exec('COMMIT'); break; }
            }
            number = nextOrderNumber(db);
            db.prepare(`INSERT INTO orders (id, number, shop_id, customer_name, customer_surname, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, pickup_lat, pickup_lng, distance_km, food_amount, delivery_amount, total_amount, items, notes, prep_minutes, status, delivery_code_hash, idempotency_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
              // 31 Dec 2026 (Stage 5): delivery_code_hash holds the hash
              // of the order's real 4-digit delivery code (generated
              // above) — verified by /deliver. The plain code is never
              // stored.
              .run(id, number, shopRow.id, cleanStr(b.customer_name, 100), cleanStr(b.customer_surname || '', 100), cleanStr(b.customer_phone, 30), cleanStr(b.customer_address, 300), b.customer_commune, b.customer_lat, b.customer_lng, pickupLat, pickupLng, Math.round(distance * 10) / 10, food, delivery, food + delivery, itemsJson, cleanStr(b.notes || '', 500), Number(b.prep_minutes) || 0, 'searching', hashCode(deliveryCode), idemKey, Date.now(), Date.now());
            // 25 Dec 2026 (auto-dispatch, point 4): a new order is born
            // 'searching' — straight into the broadcast pool, no admin
            // review gate. The broadcast fan-out happens after COMMIT below.
            addEvent(db, id, 'searching', 'Order created — searching for an online courier');
            db.exec('COMMIT');
            orderInserted = true;
          } catch (e) {
            try { db.exec('ROLLBACK'); } catch {}
            if (e && /UNIQUE constraint failed: orders\.number/.test(e.message || '')) { lastNumberErr = e; continue; }
            // A lost race on the idempotency key: the winner's order is
            // already stored — replay it instead of failing the client.
            if (idemKey && e && /UNIQUE constraint failed/.test(e.message || '')) {
              replayOrder = db.prepare('SELECT * FROM orders WHERE shop_id=? AND idempotency_key=?').get(shopRow.id, idemKey) || null;
              if (replayOrder) break;
            }
            throw e;
          }
        }
        if (replayOrder) return json(res, 200, { ...orderReply(replayOrder), replayed: true });
        if (!orderInserted) throw lastNumberErr || new Error('ORDER_NUMBER_FAILED');
        audit(db, me.id, 'create_order', '#' + number, `food ${food} + delivery ${delivery}`);
        // 25 Dec 2026 (auto-dispatch, point 4): broadcast the new order
        // to every ONLINE courier (approved + online=1 — the flag set by
        // POST /api/courier/online, which needs fresh GPS < 5 min in
        // Oran). Notification + offered_count for each of them; with no
        // courier online the order simply waits in 'searching', visible
        // in the admin monitoring view (/api/admin/orders?status=searching,
        // stats.searchingOrders). The admin is only notified (monitoring),
        // never asked to assign.
        const online = db.prepare("SELECT user_id FROM couriers WHERE status='approved' AND online=1").all();
        for (const c of online) notify(db, c.user_id, 'New order available', `Order #${number} — ${food + delivery} DZD, ${Math.round(distance * 10) / 10} km`, id, 'courier_offer');
        // Stage 1 — server push (D-06): tickle every online courier's
        // subscribed browsers (TTL 60 s — the offer's 40 s window plus
        // slack). Title-only on the client: the service worker fetches
        // the order and shows "Nouvelle commande #N". Fail-open via
        // background(): a dead push service never delays or fails the
        // order creation. Skipped when VAPID keys are not configured.
        if (vapidConfigured()) for (const c of online) background(pushToUser(db, c.user_id, { ttl: 60, urgency: 'high' }), 'push-offer');
        if (online.length) db.prepare("UPDATE couriers SET offered_count=offered_count+1 WHERE status='approved' AND online=1").run();
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(shopRow.id);
        if (shopUser) notify(db, shopUser.user_id, 'Order searching for a courier', `Order #${number} — searching for an online courier`, id, 'order_searching');
        const admins = db.prepare("SELECT id FROM users WHERE role='admin' AND status='active'").all();
        for (const a of admins) notify(db, a.id, 'New order — searching for a courier', `Order #${number} from ${shopRow.trade_name} — ${food + delivery} DZD`, id, 'order_new');
        return json(res, 200, { ok: true, id, number: '#' + number, distance_km: Math.round(distance * 10) / 10, food_amount: food, delivery_amount: delivery, total_amount: food + delivery, delivery_code: deliveryCode, pickup_lat: pickupLat, pickup_lng: pickupLng, status: 'searching', message: 'Order sent. Searching for an online courier.' });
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
        // ADMIN-PORT fix (pre-existing bug in main): the id is segment [3]
        // (…/orders/<id>/cancel), not [4] ('cancel') — the old code looked
        // the order up as id='cancel' so every merchant cancel 404'd.
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND shop_id=?').get(p.split('/')[3], shopRow.id);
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
        // PHASE 13 A10: the first week is counted by DELIVERY date, not
        // creation date. The 'delivered' order event is the source of
        // truth for when a delivery happened (same source orderView uses
        // for delivered_at): an order created in week 1 but delivered on
        // day 30 is not a first-week delivery.
        const firstWeek = db.prepare(`SELECT COUNT(*) AS c FROM orders o WHERE o.courier_id=? AND o.status='delivered'
          AND EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=o.id AND e.status='delivered' AND e.at>=? AND e.at<?)`)
          .get(courierId, weekStart, weekStart + 7 * 86400 * 1000).c;
        const rewards = db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM rewards WHERE courier_id=?').get(courierId).t;
        return json(res, 200, { ok: true, courier: courierRow, delivered: delivered.c, earnings: delivered.e, acceptance_rate: courierRow.acceptance_rate, firstWeekOrders: firstWeek, firstWeekReward: firstWeek >= 10 ? 1500 : 0, referralCredits: rewards, referralCode: courierRow.referral_code, cancels_this_week: cancelsThisWeek(db, courierId), offered_count: courierRow.offered_count || 0, accepted_count: courierRow.accepted_count || 0 });
      }
      if (p === '/api/courier/gps' && req.method === 'POST') {
        const b = await readBody(req);
        if (!isNum(b.lat) || !isNum(b.lng) || !inOran(b.lat, b.lng)) return err(res, 400, 'GPS_OUT_OF_ORAN', 'GPS is outside Oran');
        db.prepare('UPDATE couriers SET last_lat=?, last_lng=?, last_gps_at=? WHERE id=?').run(b.lat, b.lng, Date.now(), courierId);
        // Phase 2, Step 6 (28 Dec 2026): position history (sampled 50 m /
        // 60 s, fail-open, fire-and-forget). Never awaited and never breaks
        // the 200: recordCourierPosition catches its own failures, and a
        // geo outage must not surface here. accuracy_m is optional
        // (stored when a finite number >= 0, else NULL).
        const accuracyM = (isNum(b.accuracy_m) && b.accuracy_m >= 0) ? b.accuracy_m : null;
        recordCourierPosition(courierId, b.lat, b.lng, accuracyM).catch(() => {});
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
        // Stage 1 — offer expiry (D-18): missed offers are hidden from
        // the courier who missed them, like declines — but recorded in
        // offer_misses, never in declines (acceptance_rate untouched).
        const rows = db.prepare(`SELECT ${ORDER_LIST_COLS} FROM orders WHERE status='searching' AND id NOT IN (SELECT order_id FROM declines WHERE courier_id=?) AND id NOT IN (SELECT order_id FROM offer_misses WHERE courier_id=?) ORDER BY created_at DESC LIMIT 20`).all(courierId, courierId);
        return json(res, 200, { ok: true, items: orderViews(db, rows, viewer), cancels_this_week: cancelsThisWeek(db, courierId) });
      }
      if (p === '/api/courier/orders' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        const rows = db.prepare(`SELECT ${ORDER_LIST_COLS} FROM orders WHERE courier_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(courierId, limit, offset);
        return json(res, 200, { ok: true, page, items: orderViews(db, rows, viewer) });
      }
      // FINAL EXECUTION (20 Dec 2026): one-call courier board. The Pages
      // courier app polls every cycle: the adapter's courierboard fanned
      // out to 4 parallel Railway calls (available-orders + my orders +
      // stats + /me) and refreshNotifications added a 5th — 5 requests
      // per 4 s cycle per courier. At 100 users that is ~9M req/day
      // against the Cloudflare Workers Free 100k/day quota. This endpoint
      // returns the same pieces in ONE call (same queries, same shapes),
      // so the cycle costs 1 request; the interval moves to 30 s as well.
      if (p === '/api/courier/board' && req.method === 'GET') {
        // Stage 1 — offer expiry (D-18): missed offers hidden from the
        // courier who missed them (see available-orders above).
        const offers = db.prepare(`SELECT ${ORDER_LIST_COLS} FROM orders WHERE status='searching' AND id NOT IN (SELECT order_id FROM declines WHERE courier_id=?) AND id NOT IN (SELECT order_id FROM offer_misses WHERE courier_id=?) ORDER BY created_at DESC LIMIT 20`).all(courierId, courierId);
        const own = db.prepare(`SELECT ${ORDER_LIST_COLS} FROM orders WHERE courier_id=? ORDER BY created_at DESC LIMIT 20`).all(courierId);
        const notifRows = db.prepare(`SELECT ${NOTIF_COLS} FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 20`).all(me.id);
        const unread = db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id=? AND is_read=0').get(me.id).c;
        return json(res, 200, { ok: true,
          offers: orderViews(db, offers, viewer),
          own: orderViews(db, own, viewer),
          online: !!courierRow.online,
          cancels_this_week: cancelsThisWeek(db, courierId),
          unread, notifications: notifRows });
      }
      // Stage 1 — server push / VAPID (D-06): the Courier app stores
      // its PushSubscription here after PushManager.subscribe. The
      // endpoint is UNIQUE: re-subscribing the same browser replaces
      // its keys (a browser re-subscribes when its keys rotate).
      // p256dh/auth are validated as non-empty strings; they are the
      // browser's own keys for this subscription, stored so a payload
      // can be encrypted later (today's sends are tickles, no payload).
      // Endpoints must be https — real push services are always https.
      // The one exception is http://localhost / http://127.0.0.1, the
      // standard dev exception browsers also allow, so the send path
      // stays testable against a local listener (see
      // test/stage1-server-push.mjs).
      if (p === '/api/courier/push/subscribe' && req.method === 'POST') {
        const b = await readBody(req);
        const endpoint = cleanStr(b.endpoint || '', 2000);
        const p256dh = cleanStr(b.p256dh || '', 200);
        const auth = cleanStr(b.auth || '', 200);
        if (!endpoint.startsWith('https://') && !endpoint.startsWith('http://localhost') && !endpoint.startsWith('http://127.0.0.1')) {
          return err(res, 400, 'INVALID_INPUT', 'A push subscription needs an https endpoint');
        }
        if (!p256dh || !auth) return err(res, 400, 'INVALID_INPUT', 'A push subscription needs p256dh and auth keys');
        db.prepare(`INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, created_at=excluded.created_at`)
          .run(randomId('ps_'), me.id, endpoint, p256dh, auth, Date.now());
        return json(res, 200, { ok: true });
      }
      if (p === '/api/courier/push/unsubscribe' && req.method === 'POST') {
        const b = await readBody(req);
        const endpoint = cleanStr(b.endpoint || '', 2000);
        if (endpoint) db.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').run(me.id, endpoint);
        else db.prepare('DELETE FROM push_subscriptions WHERE user_id=?').run(me.id);
        return json(res, 200, { ok: true });
      }
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/accept$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        // Stage 1 — idempotency (D-20): checked BEFORE any state guard,
        // so a retry after a lost response replays the original success
        // instead of hitting ORDER_TAKEN on its own accepted order.
        const key = idemKeyOf(req, b);
        const replay = idemReplay(db, me.id, 'courier.accept', key);
        if (replay) return json(res, replay.status, { ...replay.body, replayed: true });
        // Stage 1 — COURIER_BUSY (D-17): one active order per courier.
        // The order being accepted is exempted (exceptOrderId): re-accepting
        // your own active order falls through to ORDER_TAKEN below.
        if (isCourierBusy(db, courierId, id)) return err(res, 409, 'COURIER_BUSY', 'You already have an active order — finish it before accepting another');        // Guarded conditional update: two couriers cannot take the same order.
        let r;
        try {
          r = db.prepare("UPDATE orders SET courier_id=?, status='assigned', updated_at=? WHERE id=? AND status='searching'").run(courierId, Date.now(), id);
        } catch (e) {
          // Two accepts by the same courier racing each other: the
          // one-active-order index blocks the second — same 409.
          if (isBusyIndexError(e)) return err(res, 409, 'COURIER_BUSY', 'You already have an active order — finish it before accepting another');
          throw e;
        }
        if (r.changes === 0) return err(res, 409, 'ORDER_TAKEN', 'This order is no longer available');
        addEvent(db, id, 'assigned', `Accepted by ${courierRow.name}`);
        db.prepare('UPDATE couriers SET accepted_count=accepted_count+1 WHERE id=?').run(courierId);
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Courier assigned', `Order #${o.number} — ${courierRow.name} is on the way to your shop`, id, 'courier_assigned');
        audit(db, me.id, 'accept_order', '#' + o.number);
        idemStore(db, me.id, 'courier.accept', key, id, 200, { ok: true });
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
      // Stage 1 — 40 s offer expiry (D-18, Option A): the client calls
      // this when its 40 s countdown expires without an answer. The
      // expiry is recorded as a MISS in its own table — never in the
      // declines table, which feeds acceptance_rate. INSERT OR IGNORE
      // dedupes repeats (a double report is the same miss). The order
      // must still be searching: if another courier already took it,
      // there is nothing to miss. The order stays searching for every
      // other courier; it only stops being offered to THIS courier
      // (see the available-orders / board queries above).
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/offer-missed$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const o = db.prepare("SELECT * FROM orders WHERE id=? AND status='searching'").get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found or no longer searching');
        db.prepare('INSERT OR IGNORE INTO offer_misses (id, order_id, courier_id, at) VALUES (?,?,?,?)').run(randomId('om_'), id, courierId, Date.now());
        return json(res, 200, { ok: true });
      }
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/stage$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        // Stage 1 — idempotency (D-20): before the order lookup and the
        // WRONG_STAGE guard, so a retry replays instead of erroring.
        const key = idemKeyOf(req, b);
        const replay = idemReplay(db, me.id, 'courier.stage', key);
        if (replay) return json(res, replay.status, { ...replay.body, replayed: true });
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND courier_id=?').get(id, courierId);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        const next = { assigned: 'arrived_shop', arrived_shop: 'picked_up', picked_up: 'arrived_customer' }[o.status];
        if (b.stage !== next) return err(res, 400, 'WRONG_STAGE', `Expected stage: ${next || 'delivered'}`);
        // 21 Dec 2026 (note #16): "arrived at the customer" is GPS-gated
        // — it must only be tappable when the courier is actually at the
        // customer. Resolve the courier's position from the stage body
        // (lat/lng) when given, else the courier's last shared GPS when
        // fresh (< 5 min, the same freshness rule as go-online). No GPS
        // at all -> 400 GPS_REQUIRED. Over 200 m from the customer
        // (customer_lat/customer_lng are NOT NULL on every order) ->
        // 400 TOO_FAR_FROM_CUSTOMER with the distance in metres.
        if (b.stage === 'arrived_customer') {
          let lat = null, lng = null;
          if (isNum(b.lat) && isNum(b.lng)) { lat = b.lat; lng = b.lng; }
          else if (courierRow.last_lat !== null && courierRow.last_lat !== undefined && courierRow.last_lng !== null && courierRow.last_lng !== undefined
            && courierRow.last_gps_at && Date.now() - courierRow.last_gps_at < 5 * 60 * 1000) {
            lat = courierRow.last_lat; lng = courierRow.last_lng;
          }
          if (lat === null || lng === null) return err(res, 400, 'GPS_REQUIRED', 'Share your GPS position to confirm arrival at the customer');
          const distM = Math.round(haversineKm(lat, lng, o.customer_lat, o.customer_lng) * 1000);
          if (distM > 200) return json(res, 400, { ok: false, error: 'TOO_FAR_FROM_CUSTOMER', message: 'You are too far from the customer to mark arrival', distance_m: distM });
        }
        // Stage 1 — shop-arrival GPS gate (D-05): same as the customer
        // gate above — "arrived at the shop" must only be tappable
        // when the courier is actually at the shop. Same position
        // resolution (body lat/lng, else fresh < 5 min last GPS), same
        // 200 m radius, same errors (GPS_REQUIRED / TOO_FAR_FROM_SHOP
        // with distance_m). The shop position is the order's pickup
        // snapshot (pickup_lat/pickup_lng, taken from the shop GPS at
        // order time), falling back to the shop's current GPS; if
        // neither exists the gate is fail-open (an order without any
        // shop position cannot be distance-checked — shop GPS is
        // mandatory at order creation, so this should not happen).
        // The admin arrived-shop on-behalf endpoint stays UNGATED by
        // design (the admin acts on verified info, e.g. by phone).
        if (b.stage === 'arrived_shop') {
          let lat = null, lng = null;
          if (isNum(b.lat) && isNum(b.lng)) { lat = b.lat; lng = b.lng; }
          else if (courierRow.last_lat !== null && courierRow.last_lat !== undefined && courierRow.last_lng !== null && courierRow.last_lng !== undefined
            && courierRow.last_gps_at && Date.now() - courierRow.last_gps_at < 5 * 60 * 1000) {
            lat = courierRow.last_lat; lng = courierRow.last_lng;
          }
          if (lat === null || lng === null) return err(res, 400, 'GPS_REQUIRED', 'Share your GPS position to confirm arrival at the shop');
          let shopLat = o.pickup_lat, shopLng = o.pickup_lng;
          if (shopLat === null || shopLat === undefined || shopLng === null || shopLng === undefined) {
            const shop = db.prepare('SELECT lat, lng FROM shops WHERE id=?').get(o.shop_id);
            if (shop) { shopLat = shop.lat; shopLng = shop.lng; }
          }
          if (shopLat !== null && shopLat !== undefined && shopLng !== null && shopLng !== undefined) {
            const distM = Math.round(haversineKm(lat, lng, shopLat, shopLng) * 1000);
            if (distM > 200) return json(res, 400, { ok: false, error: 'TOO_FAR_FROM_SHOP', message: 'You are too far from the shop to mark arrival', distance_m: distM });
          }
        }
        setOrderStatus(db, o, b.stage, 'Courier stage update');
        idemStore(db, me.id, 'courier.stage', key, id, 200, { ok: true, status: b.stage });
        return json(res, 200, { ok: true, status: b.stage });
      }
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/deliver$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        // Stage 1 — idempotency (D-20): before the order lookup and the
        // WRONG_STAGE guard, so a retry replays instead of erroring.
        const key = idemKeyOf(req, b);
        const replay = idemReplay(db, me.id, 'courier.deliver', key);
        if (replay) return json(res, replay.status, { ...replay.body, replayed: true });
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND courier_id=?').get(id, courierId);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (o.status !== 'arrived_customer') return err(res, 400, 'WRONG_STAGE', 'You must arrive at the customer first');
        // 31 Dec 2026 (Stage 5 — user decision "5 كود و ليس صورة", code
        // not photo): the delivery code is BACK. /deliver verifies the
        // 4-digit code the customer gives the courier against
        // orders.delivery_code_hash (hashCode/verifyCode — the same
        // system as the pre-21-Dec codes and the OTP codes). No code at
        // all -> 400 CODE_REQUIRED. Wrong code -> 400 WRONG_CODE with
        // attempts_left; 5 wrong attempts lock the code for 15 minutes
        // -> 429 CODE_LOCKED (locked_until included so the app can say
        // when to retry). A locked code counts no further attempts, and
        // even the right code is refused while locked. On success the
        // counters reset in markOrderDelivered below. (Idempotency
        // replay for this endpoint comes from PR 2, D-20 — this branch
        // does not add it.)
        const now = Date.now();
        if (o.code_locked_until && o.code_locked_until > now) return json(res, 429, { ok: false, error: 'CODE_LOCKED', message: 'Too many wrong codes. Try again later.', locked_until: o.code_locked_until });
        const code = cleanStr(String(b.code ?? ''), 10);
        if (!code) return err(res, 400, 'CODE_REQUIRED', 'Delivery code required');
        if (!verifyCode(code, o.delivery_code_hash)) {
          const attempts = (o.code_attempts || 0) + 1;
          if (attempts >= 5) {
            const lockedUntil = now + 15 * 60 * 1000;
            db.prepare('UPDATE orders SET code_attempts=?, code_locked_until=?, updated_at=? WHERE id=?').run(attempts, lockedUntil, now, id);
            return json(res, 429, { ok: false, error: 'CODE_LOCKED', message: 'Too many wrong codes. Try again later.', locked_until: lockedUntil });
          }
          db.prepare('UPDATE orders SET code_attempts=?, updated_at=? WHERE id=?').run(attempts, now, id);
          return json(res, 400, { ok: false, error: 'WRONG_CODE', message: 'Wrong delivery code', attempts_left: 5 - attempts });
        }
        markOrderDelivered(db, o, courierRow, me.id, 'Delivered');
        idemStore(db, me.id, 'courier.deliver', key, id, 200, { ok: true, status: 'delivered' });
        return json(res, 200, { ok: true, status: 'delivered' });
      }
      // 21 Dec 2026 (notes #17/#18): photo delivery — the replacement for
      // the cancelled delivery code. The courier photographs the order at
      // the customer's door; the photo is validated like any other upload
      // (JPEG/PNG/WebP, 5 MB cap), stored as orders.delivery_photo, and
      // the order is marked delivered on receipt. The photo is served by
      // /api/files/:name (see below) to the admin, the assigned courier
      // and the owning shop only.
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/deliver-photo$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        // Stage 1 — idempotency (D-20): before the order lookup, the
        // WRONG_STAGE guard AND the photo upload, so a retry replays
        // the original photo URL instead of uploading the photo again.
        const key = idemKeyOf(req, b);
        const replay = idemReplay(db, me.id, 'courier.deliver-photo', key);
        if (replay) return json(res, replay.status, { ...replay.body, replayed: true });
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND courier_id=?').get(id, courierId);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (o.status !== 'arrived_customer') return err(res, 400, 'WRONG_STAGE', 'You must arrive at the customer first');
        if (!b.dataBase64) return err(res, 400, 'INVALID_INPUT', 'No photo provided');
        let name;
        try { name = saveUpload('delivery_proof', b.dataBase64); }
        catch (e) {
          if (e.message === 'IMAGE_INVALID') return err(res, 400, 'IMAGE_INVALID', 'The photo is not a real image (JPEG, PNG or WebP only)');
          if (e.message === 'FILE_TOO_LARGE') return err(res, 400, 'FILE_TOO_LARGE', 'The photo is larger than 5 MB');
          throw e;
        }
        db.prepare('UPDATE orders SET delivery_photo=? WHERE id=?').run(name, id);
        markOrderDelivered(db, o, courierRow, me.id, 'Delivered — photo proof');
        idemStore(db, me.id, 'courier.deliver-photo', key, id, 200, { ok: true, status: 'delivered', delivery_photo_url: '/api/files/' + name });
        return json(res, 200, { ok: true, status: 'delivered', delivery_photo_url: '/api/files/' + name });
      }
      if (p.match(/^\/api\/courier\/orders\/[^/]+\/cancel$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        // Stage 1 — idempotency (D-20): before the order lookup — after
        // a successful cancel the order's courier_id is NULL, so the
        // lookup below would 404 on a retry. The replay check first.
        const key = idemKeyOf(req, b);
        const replay = idemReplay(db, me.id, 'courier.cancel', key);
        if (replay) return json(res, replay.status, { ...replay.body, replayed: true });
        const o = db.prepare('SELECT * FROM orders WHERE id=? AND courier_id=?').get(id, courierId);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (!['assigned', 'arrived_shop'].includes(o.status)) return err(res, 400, 'CANNOT_CANCEL', 'This order can no longer be cancelled');
        const cancels = cancelsThisWeek(db, courierId);
        if (cancels >= 5) return err(res, 429, 'CANCEL_LIMIT', 'You already cancelled 5 times this week');
        // 25 Dec 2026 (auto-dispatch): guarded conditional update — the
        // cancel only lands while the order is still accepted and not yet
        // picked up; a concurrent stage change cannot both succeed.
        const cr = db.prepare("UPDATE orders SET courier_id=NULL, status='searching', updated_at=? WHERE id=? AND courier_id=? AND status IN ('assigned','arrived_shop')").run(Date.now(), id, courierId);
        if (cr.changes === 0) return err(res, 400, 'CANNOT_CANCEL', 'This order can no longer be cancelled');
        addEvent(db, id, 'cancelled', `Cancelled by courier ${courierRow.name} — back to searching`, Date.now(), courierId);
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Courier cancelled', `Order #${o.number} is searching for a courier again`, id, 'courier_cancelled');
        idemStore(db, me.id, 'courier.cancel', key, id, 200, { ok: true });
        return json(res, 200, { ok: true });
      }
    }

    // ================= ADMIN =================
    if (me.role === 'admin') {
      if (p === '/api/admin/stats' && req.method === 'GET') {
        const day = Date.now() - 86400 * 1000;
        const ordersToday = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE created_at>=?').get(day).c;
        // Phase 11 wrong-day fix (migration 002): deliveredToday counts by
        // delivery day (delivered_at), with a created_at fallback for rows
        // whose delivered_at is NULL. ordersToday still counts creations.
        const deliveredToday = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status='delivered' AND (delivered_at>=? OR (delivered_at IS NULL AND created_at>=?))").get(day, day).c;
        const pendingOrders = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status='pending_admin'").get().c;
        // 25 Dec 2026 (auto-dispatch): broadcast orders waiting for a
        // courier to accept — the admin monitoring count for the new flow
        // (pendingOrders above is legacy 'pending_admin' only).
        const searchingOrders = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status='searching'").get().c;
        const shopsPending = db.prepare("SELECT COUNT(*) AS c FROM shops WHERE status='pending'").get().c;
        const couriersPending = db.prepare("SELECT COUNT(*) AS c FROM couriers WHERE status='pending'").get().c;
        const couriersOnline = db.prepare("SELECT COUNT(*) AS c FROM couriers WHERE status='approved' AND online=1").get().c;
        const fees = db.prepare("SELECT COALESCE(SUM(delivery_amount),0) AS f FROM orders WHERE status='delivered'").get().f;
        return json(res, 200, { ok: true, ordersToday, deliveredToday, pendingOrders, searchingOrders, shopsPending, couriersPending, couriersOnline, blancooFees: fees });
      }
      if (p === '/api/admin/orders' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        let rows, where = '1=1', args = [];
        // 21 Dec 2026 (note #8): the orders section is split in two —
        // scope=shop (all shop orders, the default) and scope=courier
        // (orders with a courier assigned — the courier side).
        const clauses = [];
        if (q.scope === 'courier') clauses.push('courier_id IS NOT NULL');
        if (q.status) { clauses.push('status=?'); args = [q.status]; }
        if (clauses.length) where = clauses.join(' AND ');
        // PHASE 13 A4: escape LIKE wildcards in the search term (see
        // escapeLike above) so q=% cannot match every row.
        if (q.search) { where += " AND (customer_phone LIKE ? ESCAPE '\\' OR CAST(number AS TEXT) LIKE ? ESCAPE '\\')"; args.push('%' + escapeLike(q.search) + '%', '%' + escapeLike(q.search) + '%'); }
        rows = db.prepare(`SELECT ${ORDER_LIST_COLS} FROM orders WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
        // ADMIN-PORT (c): total matching rows so the UI can page for real.
        const total = db.prepare(`SELECT COUNT(*) AS c FROM orders WHERE ${where}`).get(...args).c;
        return json(res, 200, { ok: true, page, total, items: orderViews(db, rows, viewer) });
      }
      // 25 Dec 2026 (auto-dispatch, point 4): new orders are created
      // 'searching' and skip this gate entirely — the admin is NOT the
      // normal assignment path any more. /decide stays ONLY for legacy
      // orders created 'pending_admin' before this deploy (approve to
      // broadcast them, reject with a reason). Problem-only admin tools
      // (/assign, /reassign, /cancel, note #30/#31 stage controls) are
      // unchanged.
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/decide$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o || o.status !== 'pending_admin') return err(res, 400, 'WRONG_STATE', 'This order is not waiting for review');
        if (b.approve) {
          setOrderStatus(db, o, 'searching', 'Approved by admin — searching for a courier');
          const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
          if (shopUser) notify(db, shopUser.user_id, 'Order approved', `Order #${o.number} approved — searching for a courier`, id, 'order_approved');
          const online = db.prepare("SELECT user_id FROM couriers WHERE status='approved' AND online=1").all();
          for (const c of online) notify(db, c.user_id, 'New order available', `Order #${o.number} — ${o.total_amount} DZD, ${o.distance_km} km`, id, 'courier_offer');
          // Stage 1 — server push (D-06): same offer tickle as order
          // creation above (TTL 60 s, fail-open, skipped without keys).
          if (vapidConfigured()) for (const c of online) background(pushToUser(db, c.user_id, { ttl: 60, urgency: 'high' }), 'push-offer');
          // Hub increments offeredCount for every online courier on approve.
          db.prepare("UPDATE couriers SET offered_count=offered_count+1 WHERE status='approved' AND online=1").run();
        } else {
          // ADMIN-PORT (d): the reason travels with the rejection — stored as
          // the event note (surfaced as reject_reason by orderView), sent to
          // the shop in the notification body, and recorded in the audit log.
          const reason = cleanStr(b.reason || 'Rejected by admin', 200);
          setOrderStatus(db, o, 'rejected', reason);
          const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
          if (shopUser) notify(db, shopUser.user_id, 'Order rejected', `Order #${o.number} was rejected by the admin: ${reason}`, id, 'order_rejected');
          audit(db, me.id, 'decide_order', '#' + o.number, 'rejected: ' + reason);
          return json(res, 200, { ok: true });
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
        if (courierId) {
          // ADMIN-PORT (e): a manually picked courier must be approved,
          // online, and not have declined this order (Phase 7 N3 — the old
          // code accepted any id, including pending/offline couriers).
          const picked = db.prepare('SELECT * FROM couriers WHERE id=?').get(courierId);
          if (!picked) return err(res, 404, 'NOT_FOUND', 'Courier not found');
          if (picked.status !== 'approved') return err(res, 400, 'COURIER_NOT_APPROVED', 'This courier is not approved');
          if (!picked.online) return err(res, 400, 'COURIER_OFFLINE', 'This courier is not online');
          const declined = db.prepare('SELECT 1 FROM declines WHERE order_id=? AND courier_id=?').get(id, courierId);
          if (declined) return err(res, 400, 'COURIER_DECLINED', 'This courier already declined this order');
          // Stage 1 — COURIER_BUSY (D-17): one active order per courier.
          if (isCourierBusy(db, courierId)) return err(res, 409, 'COURIER_BUSY', 'This courier already has an active order');
        }
        if (!courierId) {
          const shop = db.prepare('SELECT * FROM shops WHERE id=?').get(o.shop_id);
          // Stage 1 — COURIER_BUSY (D-17): the nearest picker skips busy couriers.
          const candidates = db.prepare("SELECT * FROM couriers WHERE status='approved' AND online=1 AND last_lat IS NOT NULL AND id NOT IN (SELECT courier_id FROM declines WHERE order_id=?) AND id NOT IN (SELECT courier_id FROM orders WHERE status IN ('assigned','arrived_shop','picked_up','arrived_customer'))").all(id);
          let best = null, bestD = Infinity;
          for (const c of candidates) {
            const d = haversineKm(shop.lat, shop.lng, c.last_lat, c.last_lng);
            if (d < bestD) { bestD = d; best = c; }
          }
          if (!best) return err(res, 404, 'NO_COURIER', 'No online courier is available');
          courierId = best.id;
        }
        let r;
        try {
          r = db.prepare("UPDATE orders SET courier_id=?, status='assigned', updated_at=? WHERE id=? AND status='searching'").run(courierId, Date.now(), id);
        } catch (e) {
          // Stage 1 — COURIER_BUSY (D-17): the picked courier took an
          // order between the check and the UPDATE — same 409.
          if (isBusyIndexError(e)) return err(res, 409, 'COURIER_BUSY', 'This courier already has an active order');
          throw e;
        }
        if (r.changes === 0) return err(res, 409, 'ORDER_TAKEN', 'Order is no longer available');
        const c = db.prepare('SELECT * FROM couriers WHERE id=?').get(courierId);
        addEvent(db, id, 'assigned', `Assigned by admin to ${c.name}`);
        notify(db, c.user_id, 'Order assigned to you', `Order #${o.number} — ${o.total_amount} DZD`, id, 'courier_assigned');
        // Stage 1 — server push (D-06): tickle the assigned courier's
        // browsers (TTL 3600 s — an assignment stays relevant until he
        // acts on it). NOT sent on self-accept: the courier is in the
        // app when he accepts. Fail-open via background().
        if (vapidConfigured()) background(pushToUser(db, c.user_id, { ttl: 3600, urgency: 'high' }), 'push-assign');
        // ADMIN-PORT (Phase 13 §1.4): the shop is told a courier was assigned.
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Courier assigned', `Order #${o.number} — ${c.name} is on the way to your shop`, id);
        audit(db, me.id, 'assign_order', '#' + o.number, 'to ' + c.name);
        return json(res, 200, { ok: true, courier: c.name });
      }
      // ---- ADMIN-PORT: order detail / reassign / admin cancel ----
      // Order detail (a): full orderView + timeline events + courier/shop.
      if (p.match(/^\/api\/admin\/orders\/[^/]+$/) && req.method === 'GET') {
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(p.split('/')[4]);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        const events = db.prepare('SELECT * FROM order_events WHERE order_id=? ORDER BY at').all(o.id);
        const v = orderView(db, o, viewer);
        v.events = events;
        return json(res, 200, { ok: true, order: v });
      }
      // Manual courier picker list (e): approved + online couriers, nearest
      // first when ?orderId= is given, excluding couriers who declined it.
      if (p === '/api/admin/couriers/online' && req.method === 'GET') {
        let shop = null;
        if (q.orderId) {
          const o = db.prepare('SELECT * FROM orders WHERE id=?').get(q.orderId);
          if (o) shop = db.prepare('SELECT * FROM shops WHERE id=?').get(o.shop_id);
        }
        // Stage 1 — COURIER_BUSY (D-17): the manual picker list skips busy
        // couriers too — picking one would only 409 at assign time.
        const rows = db.prepare(`SELECT c.*, u.name FROM couriers c JOIN users u ON u.id=c.user_id
          WHERE c.status='approved' AND c.online=1 AND c.last_lat IS NOT NULL
          AND (? IS NULL OR c.id NOT IN (SELECT courier_id FROM declines WHERE order_id=?))
          AND c.id NOT IN (SELECT courier_id FROM orders WHERE status IN ('assigned','arrived_shop','picked_up','arrived_customer'))`).all(q.orderId || null, q.orderId || null);
        const items = rows.map(c => ({
          id: c.id, name: c.name, phone: c.phone, vehicle: c.vehicle,
          lat: c.last_lat, lng: c.last_lng,
          gps_age_sec: c.last_gps_at ? Math.round((Date.now() - c.last_gps_at) / 1000) : null,
          acceptance_rate: c.acceptance_rate,
          distance_km: shop ? Math.round(haversineKm(shop.lat, shop.lng, c.last_lat, c.last_lng) * 10) / 10 : null,
        })).sort((a, b) => (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9));
        return json(res, 200, { ok: true, items });
      }
      // Reassign (e): change the courier of an order that is assigned or
      // arrived at the shop. Not after pickup — the courier already has the
      // food. A guarded UPDATE keeps two admins from reassigning at once.
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/reassign$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (!['assigned', 'arrived_shop'].includes(o.status)) return err(res, 400, 'WRONG_STATE', 'Only an assigned order can be reassigned (not after pickup)');
        let courierId = b.courierId;
        if (courierId) {
          const picked = db.prepare('SELECT * FROM couriers WHERE id=?').get(courierId);
          if (!picked) return err(res, 404, 'NOT_FOUND', 'Courier not found');
          if (picked.status !== 'approved') return err(res, 400, 'COURIER_NOT_APPROVED', 'This courier is not approved');
          if (!picked.online) return err(res, 400, 'COURIER_OFFLINE', 'This courier is not online');
          if (picked.id === o.courier_id) return err(res, 400, 'INVALID_INPUT', 'This courier already has the order');
          const declined = db.prepare('SELECT 1 FROM declines WHERE order_id=? AND courier_id=?').get(id, courierId);
          if (declined) return err(res, 400, 'COURIER_DECLINED', 'This courier already declined this order');
          // Stage 1 — COURIER_BUSY (D-17): one active order per courier.
          if (isCourierBusy(db, courierId)) return err(res, 409, 'COURIER_BUSY', 'This courier already has an active order');
        } else {
          const shop = db.prepare('SELECT * FROM shops WHERE id=?').get(o.shop_id);
          // Stage 1 — COURIER_BUSY (D-17): the nearest picker skips busy couriers.
          const candidates = db.prepare("SELECT * FROM couriers WHERE status='approved' AND online=1 AND last_lat IS NOT NULL AND id<>? AND id NOT IN (SELECT courier_id FROM declines WHERE order_id=?) AND id NOT IN (SELECT courier_id FROM orders WHERE status IN ('assigned','arrived_shop','picked_up','arrived_customer'))").all(o.courier_id, id);
          let best = null, bestD = Infinity;
          for (const c of candidates) {
            const d = haversineKm(shop.lat, shop.lng, c.last_lat, c.last_lng);
            if (d < bestD) { bestD = d; best = c; }
          }
          if (!best) return err(res, 404, 'NO_COURIER', 'No other online courier is available');
          courierId = best.id;
        }
        const oldCourier = o.courier_id ? db.prepare('SELECT * FROM couriers WHERE id=?').get(o.courier_id) : null;
        let r;
        try {
          r = db.prepare("UPDATE orders SET courier_id=?, updated_at=? WHERE id=? AND status IN ('assigned','arrived_shop')").run(courierId, Date.now(), id);
        } catch (e) {
          // Stage 1 — COURIER_BUSY (D-17): the picked courier took an
          // order between the check and the UPDATE — same 409.
          if (isBusyIndexError(e)) return err(res, 409, 'COURIER_BUSY', 'This courier already has an active order');
          throw e;
        }
        if (r.changes === 0) return err(res, 409, 'WRONG_STATE', 'The order changed while reassigning');
        const c = db.prepare('SELECT * FROM couriers WHERE id=?').get(courierId);
        addEvent(db, id, o.status, `Reassigned by admin from ${oldCourier ? oldCourier.name : '—'} to ${c.name}`);
        if (oldCourier) notify(db, oldCourier.user_id, 'Order reassigned', `Order #${o.number} was reassigned to another courier`, id);
        notify(db, c.user_id, 'Order assigned to you', `Order #${o.number} — ${o.total_amount} DZD`, id);
        // Stage 1 — server push (D-06): tickle the newly assigned
        // courier's browsers (TTL 3600 s, fail-open, see /assign).
        if (vapidConfigured()) background(pushToUser(db, c.user_id, { ttl: 3600, urgency: 'high' }), 'push-assign');
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Courier assigned', `Order #${o.number} — ${c.name} is on the way to your shop`, id);
        audit(db, me.id, 'reassign_order', '#' + o.number, `from ${oldCourier ? oldCourier.name : '—'} to ${c.name}`);
        return json(res, 200, { ok: true, courier: c.name });
      }
      // Admin cancel (f): any active order (pending review, searching, or
      // with a courier up to arrival at the customer). Delivered, rejected
      // and already-cancelled orders cannot be cancelled. The reason is
      // stored on the event, sent to the shop (and courier, if assigned),
      // and written to the audit log. NOTE: like the courier-cancel path,
      // the 'cancelled' event counts in the courier's 5-per-week cancel
      // tally query — an admin cancel of an assigned order is the one case
      // where a non-courier cancel adds to that tally.
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/cancel$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (!['pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'arrived_customer'].includes(o.status)) {
          return err(res, 400, 'CANNOT_CANCEL', 'This order can no longer be cancelled');
        }
        const reason = cleanStr(b.reason || 'Cancelled by admin', 200);
        // Cancel-fix PR 9: record the order's courier on the event, so an
        // admin cancel of an assigned order still counts in that courier's
        // 5/week tally, exactly as the old order-join query counted it.
        // An unassigned order records NULL and counts for nobody.
        setOrderStatus(db, o, 'cancelled', `Cancelled by admin: ${reason}`, Date.now(), o.courier_id || null);
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Order cancelled', `Order #${o.number} was cancelled by the admin: ${reason}`, id);
        if (o.courier_id) {
          const c = db.prepare('SELECT * FROM couriers WHERE id=?').get(o.courier_id);
          if (c) notify(db, c.user_id, 'Order cancelled', `Order #${o.number} was cancelled by the admin: ${reason}`, id);
        }
        audit(db, me.id, 'admin_cancel_order', '#' + o.number, reason);
        return json(res, 200, { ok: true });
      }
      // 22 Dec 2026 (note #25): admin-on-behalf STAGE actions. Each one
      // mirrors the courier's own stage endpoint (same from→to state
      // validation) but WITHOUT the courier's GPS gate — the admin acts
      // on verified info (e.g. by phone). The event note and the audit
      // entry both record that the ADMIN did it, so it is auditable, and
      // the shop and the courier are notified. There is NO general admin
      // mark-delivered: normal delivery stays photo-proof-only by the
      // courier (notes #17/#18 rule). The ONE exception is (e)
      // confirm-delivery below (note #30, 22 Dec 2026): when the order is
      // at arrived_customer AND no delivery photo exists, the admin
      // confirms the delivery himself — the emergency fallback when the
      // courier took no photo.
      // (a) accept-for-courier. NOTE on the state: there is no 'accepted'
      // status in the schema (orders.status CHECK) — the courier's own
      // accept produces 'assigned' from 'searching', and that is what
      // this does from 'searching' (courierId required, or the nearest
      // online courier like /assign). From 'assigned' it confirms the
      // acceptance the admin verified by phone — no status change, the
      // state already IS 'assigned'; the confirmation is the event +
      // audit entry. Any other stage is WRONG_STAGE.
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/accept-for-courier$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (o.status === 'searching') {
          let courierId = b.courierId;
          if (courierId) {
            const picked = db.prepare('SELECT * FROM couriers WHERE id=?').get(courierId);
            if (!picked) return err(res, 404, 'NOT_FOUND', 'Courier not found');
            if (picked.status !== 'approved') return err(res, 400, 'COURIER_NOT_APPROVED', 'This courier is not approved');
            if (!picked.online) return err(res, 400, 'COURIER_OFFLINE', 'This courier is not online');
            const declined = db.prepare('SELECT 1 FROM declines WHERE order_id=? AND courier_id=?').get(id, courierId);
            if (declined) return err(res, 400, 'COURIER_DECLINED', 'This courier already declined this order');
            // Stage 1 — COURIER_BUSY (D-17): one active order per courier.
            if (isCourierBusy(db, courierId)) return err(res, 409, 'COURIER_BUSY', 'This courier already has an active order');
          } else {
            const shop = db.prepare('SELECT * FROM shops WHERE id=?').get(o.shop_id);
            // Stage 1 — COURIER_BUSY (D-17): the nearest picker skips busy couriers.
            const candidates = db.prepare("SELECT * FROM couriers WHERE status='approved' AND online=1 AND last_lat IS NOT NULL AND id NOT IN (SELECT courier_id FROM declines WHERE order_id=?) AND id NOT IN (SELECT courier_id FROM orders WHERE status IN ('assigned','arrived_shop','picked_up','arrived_customer'))").all(id);
            let best = null, bestD = Infinity;
            for (const c of candidates) {
              const d = haversineKm(shop.lat, shop.lng, c.last_lat, c.last_lng);
              if (d < bestD) { bestD = d; best = c; }
            }
            if (!best) return err(res, 404, 'NO_COURIER', 'No online courier is available');
            courierId = best.id;
          }
          let r;
          try {
            r = db.prepare("UPDATE orders SET courier_id=?, status='assigned', updated_at=? WHERE id=? AND status='searching'").run(courierId, Date.now(), id);
          } catch (e) {
            // Stage 1 — COURIER_BUSY (D-17): the picked courier took an
            // order between the check and the UPDATE — same 409.
            if (isBusyIndexError(e)) return err(res, 409, 'COURIER_BUSY', 'This courier already has an active order');
            throw e;
          }
          if (r.changes === 0) return err(res, 409, 'ORDER_TAKEN', 'Order is no longer available');
          const c = db.prepare('SELECT * FROM couriers WHERE id=?').get(courierId);
          addEvent(db, id, 'assigned', `Accepted by admin on behalf of ${c.name}`);
          db.prepare('UPDATE couriers SET accepted_count=accepted_count+1 WHERE id=?').run(courierId);
          notify(db, c.user_id, 'Order assigned to you', `Order #${o.number} — ${o.total_amount} DZD`, id, 'courier_assigned');
          // Stage 1 — server push (D-06): tickle the assigned courier's
          // browsers (TTL 3600 s, fail-open, see /assign). The
          // 'assigned' confirm branch below sends nothing: no new
          // assignment happens there.
          if (vapidConfigured()) background(pushToUser(db, c.user_id, { ttl: 3600, urgency: 'high' }), 'push-assign');
          const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
          if (shopUser) notify(db, shopUser.user_id, 'Courier assigned', `Order #${o.number} — ${c.name} is on the way to your shop`, id);
          audit(db, me.id, 'accept_order_for_courier', '#' + o.number, 'on behalf of ' + c.name);
          return json(res, 200, { ok: true, status: 'assigned', courier: c.name });
        }
        if (o.status === 'assigned') {
          if (b.courierId && b.courierId !== o.courier_id) return err(res, 400, 'INVALID_INPUT', 'This order is assigned to another courier — use reassign');
          const c = o.courier_id ? db.prepare('SELECT * FROM couriers WHERE id=?').get(o.courier_id) : null;
          addEvent(db, id, 'assigned', `Acceptance confirmed by admin on behalf of ${c ? c.name : 'courier'}`);
          audit(db, me.id, 'accept_order_for_courier', '#' + o.number, 'confirmed assigned');
          return json(res, 200, { ok: true, status: 'assigned', already_assigned: true });
        }
        return err(res, 400, 'WRONG_STAGE', 'Only a searching or assigned order can be accepted for the courier');
      }
      // (b) arrived-shop on the courier's behalf: assigned → arrived_shop.
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/arrived-shop$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (o.status !== 'assigned') return err(res, 400, 'WRONG_STAGE', 'Expected stage: assigned');
        const c = o.courier_id ? db.prepare('SELECT * FROM couriers WHERE id=?').get(o.courier_id) : null;
        setOrderStatus(db, o, 'arrived_shop', `Arrived at the shop — marked by admin on behalf of ${c ? c.name : 'courier'}`);
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Courier arrived at your shop', `Order #${o.number} — the courier is at your shop`, id);
        if (c) notify(db, c.user_id, 'Arrival confirmed', `Order #${o.number} — the admin confirmed your arrival at the shop`, id);
        audit(db, me.id, 'admin_arrived_shop', '#' + o.number, 'on behalf of ' + (c ? c.name : '—'));
        return json(res, 200, { ok: true, status: 'arrived_shop' });
      }
      // (c) picked-up on the courier's behalf: arrived_shop → picked_up.
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/picked-up$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (o.status !== 'arrived_shop') return err(res, 400, 'WRONG_STAGE', 'Expected stage: arrived_shop');
        const c = o.courier_id ? db.prepare('SELECT * FROM couriers WHERE id=?').get(o.courier_id) : null;
        setOrderStatus(db, o, 'picked_up', `Picked up — marked by admin on behalf of ${c ? c.name : 'courier'}`);
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Order picked up', `Order #${o.number} was picked up by the courier`, id);
        if (c) notify(db, c.user_id, 'Pickup confirmed', `Order #${o.number} — the admin confirmed you picked up the order`, id);
        audit(db, me.id, 'admin_picked_up', '#' + o.number, 'on behalf of ' + (c ? c.name : '—'));
        return json(res, 200, { ok: true, status: 'picked_up' });
      }
      // (d) arrived-customer on the courier's behalf: picked_up →
      // arrived_customer. NO GPS gate (unlike the courier's own stage
      // endpoint) — the admin acts on verified info, e.g. by phone.
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/arrived-customer$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (o.status !== 'picked_up') return err(res, 400, 'WRONG_STAGE', 'Expected stage: picked_up');
        const c = o.courier_id ? db.prepare('SELECT * FROM couriers WHERE id=?').get(o.courier_id) : null;
        setOrderStatus(db, o, 'arrived_customer', `Arrived at the customer — marked by admin on behalf of ${c ? c.name : 'courier'}`);
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        if (shopUser) notify(db, shopUser.user_id, 'Courier arrived at the customer', `Order #${o.number} — the courier is at the customer`, id);
        if (c) notify(db, c.user_id, 'Arrival confirmed', `Order #${o.number} — the admin confirmed your arrival at the customer`, id);
        audit(db, me.id, 'admin_arrived_customer', '#' + o.number, 'on behalf of ' + (c ? c.name : '—'));
        return json(res, 200, { ok: true, status: 'arrived_customer' });
      }
      // (e) 22 Dec 2026 (note #30): admin confirm-delivery — the EMERGENCY
      // exception to the "no admin mark-delivered" rule above. The admin's
      // "accept order at the customer" is confirming delivery AFTER the
      // photo; if the courier did NOT take the photo, the admin steps in
      // ("here I intervene") and confirms the delivery himself. Gating,
      // in order: the order must exist, it must be at arrived_customer,
      // and orders.delivery_photo must be empty — the server-side guard
      // for the admin button, which is hidden when a photo exists.
      // markOrderDelivered books the settlement row and the automatic
      // profit (applyAutoKeepFee) exactly like a photo delivery, notifies
      // the shop and the admins, and audits 'deliver_order' with the
      // admin's id. The extra 'admin_confirm_delivery' audit entry makes
      // the admin intervention unmistakable in the audit log. The courier
      // is notified separately: markOrderDelivered never notifies the
      // courier, and the message must say the admin confirmed the
      // delivery because no photo was taken. courierRow.name is read
      // unconditionally inside markOrderDelivered (admin notification),
      // so a missing courier row falls back to { name: 'admin' } — never
      // null. Normal delivery stays code-proof-only by the courier
      // (Stage 5, 31 Dec 2026 — code, not photo); this endpoint is the
      // emergency exception only.
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/confirm-delivery$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (o.status !== 'arrived_customer') return err(res, 400, 'WRONG_STAGE', 'Expected stage: arrived_customer');
        if (o.delivery_photo) return err(res, 400, 'PHOTO_EXISTS', 'This order already has a delivery photo — delivery is confirmed by the photo');
        const c = o.courier_id ? db.prepare('SELECT * FROM couriers WHERE id=?').get(o.courier_id) : null;
        const courierRow = c || { name: 'admin' };
        markOrderDelivered(db, o, courierRow, me.id, 'Delivered — confirmed by admin (no photo)');
        audit(db, me.id, 'admin_confirm_delivery', '#' + o.number, 'no photo');
        if (c) notify(db, c.user_id, 'Delivery confirmed by the admin', `Order #${o.number} — the admin confirmed the delivery because no photo was taken`, id);
        return json(res, 200, { ok: true, status: 'delivered' });
      }
      // 21 Dec 2026 (note #8): admin DELETE, extended 22 Dec 2026 (note
      // #25). Only a NON-delivered order can be deleted — pending_admin,
      // searching, assigned, arrived_shop, picked_up, arrived_customer,
      // cancelled or rejected. A delivered order is refused (its money
      // is settled — cancel it is impossible too). An active order no
      // longer needs cancelling first: delete removes it outright. The
      // row is removed entirely (events, declines, notifications, ticket
      // links), so the next poll of the courier app and the shop app no
      // longer returns it: the order disappears from both apps
      // automatically. A cancelled (not deleted) order stays visible in
      // both apps with status 'cancelled' — the apps render that state
      // in their history, so it is already out of the active view. The
      // delete is written to the audit log (the audit row survives — it
      // references the order only by number), and the shop and the
      // courier (if any) are notified AFTER the removal, with the order
      // number passed explicitly (the order row is gone by then).
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/delete$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        if (o.status === 'delivered') {
          return err(res, 400, 'CANNOT_DELETE', 'A delivered order cannot be deleted');
        }
        const shopUser = db.prepare('SELECT user_id FROM shops WHERE id=?').get(o.shop_id);
        const courierUser = o.courier_id ? db.prepare('SELECT user_id FROM couriers WHERE id=?').get(o.courier_id) : null;
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('UPDATE tickets SET order_id=NULL WHERE order_id=?').run(id);
          db.prepare('DELETE FROM order_events WHERE order_id=?').run(id);
          db.prepare('DELETE FROM declines WHERE order_id=?').run(id);
          db.prepare('DELETE FROM notifications WHERE order_id=?').run(id);
          db.prepare('DELETE FROM orders WHERE id=?').run(id);
          db.exec('COMMIT');
        } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
        audit(db, me.id, 'admin_delete_order', '#' + o.number, o.status);
        // order_id is NULL here (the order row is gone — a notifications
        // row referencing it would violate the foreign key); the order
        // number still travels as order_code for the apps to display.
        if (shopUser) notify(db, shopUser.user_id, 'Order deleted', `Order #${o.number} was deleted by the admin`, null, '', '#' + o.number);
        if (courierUser) notify(db, courierUser.user_id, 'Order deleted', `Order #${o.number} was deleted by the admin`, null, '', '#' + o.number);
        return json(res, 200, { ok: true });
      }
      // 21 Dec 2026 (note #10 — profit is AUTOMATIC): "تفاصيل المبلغ" —
      // the money breakdown of one order, from RECORDED data only. Shop
      // price = food_amount (the price of the goods); delivery price =
      // delivery_amount (the courier's fee, 55 DZD/km, min 250 DZD); our
      // profit = the full delivery fee for a delivered order — booked
      // automatically at delivery (stored in kept_blancoo) and, for orders
      // delivered before this change, derived here as the effective profit
      // even if the stored row still says 0 (the boot backfill fills the
      // stored value too). The two can never double-count: the stored
      // value is capped at the delivery fee, and the manual keep_fee op's
      // OVERPAY guard caps the total at the same fee. No profit split is
      // invented.
      if (p.match(/^\/api\/admin\/orders\/[^/]+\/money$/) && req.method === 'GET') {
        const id = p.split('/')[4];
        const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
        if (!o) return err(res, 404, 'NOT_FOUND', 'Order not found');
        const st = db.prepare('SELECT * FROM settlements WHERE order_id=?').get(id);
        const kept = o.status === 'delivered'
          ? Math.max(st ? st.kept_blancoo : 0, o.delivery_amount)
          : (st ? st.kept_blancoo : 0);
        return json(res, 200, {
          ok: true, order_number: '#' + o.number, status: o.status,
          food_amount: o.food_amount, delivery_amount: o.delivery_amount, total_amount: o.total_amount,
          kept_blancoo: kept, paid_to_shop: st ? st.paid_to_shop : 0,
          settlement_status: st ? st.status : null, settlement_id: st ? st.id : null,
        });
      }
      if (p === '/api/admin/accounts' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        let rows;
        if (q.role === 'merchant') rows = db.prepare('SELECT u.id, u.role, u.email, u.name, u.phone, u.status, u.must_reset_password, u.twofa_enabled, u.email_verified_at, u.created_at, s.trade_name, s.shop_name, s.commune, s.status AS shop_status FROM users u JOIN shops s ON s.user_id=u.id ORDER BY u.created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
        else if (q.role === 'courier') rows = db.prepare('SELECT u.id, u.role, u.email, u.name, u.phone, u.status, u.must_reset_password, u.twofa_enabled, u.email_verified_at, u.created_at, c.vehicle, c.online, c.acceptance_rate, c.status AS courier_status FROM users u JOIN couriers c ON c.user_id=u.id ORDER BY u.created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
        else rows = db.prepare('SELECT id, role, email, name, phone, status, must_reset_password, twofa_enabled, email_verified_at, created_at FROM users ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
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
        // ADMIN-PORT (l): the "why" travels with the decision — the reason
        // is told to the user and written to the audit log.
        const reason = cleanStr(b.reason || '', 200);
        notify(db, userId, 'Account ' + (status === 'active' ? 'approved' : status), status === 'active' ? 'Your Blancoo account was approved.' : `Your account was ${status}.` + (reason ? ` Reason: ${reason}` : ''), null, 'account_update');
        audit(db, me.id, 'decide_account', u.email, action + (reason ? ': ' + reason : ''));
        return json(res, 200, { ok: true, status });
      }
      // ADMIN-PORT (g): a courier's verification documents for the admin
      // reviewer. Merchants have no document slot on Railway, so they get
      // an empty list. Files themselves are served by /api/files/:name
      // (admin-or-owner only), which this endpoint's urls point to.
      if (p.match(/^\/api\/admin\/accounts\/[^/]+\/documents$/) && req.method === 'GET') {
        const userId = p.split('/')[4];
        const u = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
        if (!u) return err(res, 404, 'NOT_FOUND', 'Account not found');
        if (u.role !== 'courier') return json(res, 200, { ok: true, documents: [] });
        const courier = db.prepare('SELECT id FROM couriers WHERE user_id=?').get(userId);
        const docs = courier ? db.prepare('SELECT kind, path, created_at FROM courier_documents WHERE courier_id=? ORDER BY created_at').all(courier.id) : [];
        // PHASE 3 (20 Dec 2026): the name travels in this JSON body, never
        // inside an onclick="..." JS string in the admin UI (a courier name
        // with a quote broke out of the quoted JS string = stored XSS in
        // the admin's browser). The UI renders it with esc() in HTML.
        return json(res, 200, { ok: true, name: u.name, documents: docs.map(d => ({ kind: d.kind, url: '/api/files/' + d.path, created_at: d.created_at })) });
      }
      // 21 Dec 2026 (note #11): "الوثائق" — the admin DOCUMENTS section,
      // split in two: courier documents and shop documents. Couriers: the
      // 9 verification photos saved at registration (courier_documents,
      // served by /api/files/:name). Shops: the commercial-register
      // document + the shop photo (façade/logo) saved in shops.
      if (p === '/api/admin/documents' && req.method === 'GET') {
        const role = q.role || 'all';
        const out = { ok: true, couriers: [], shops: [] };
        if (role === 'all' || role === 'courier') {
          const rows = db.prepare(`SELECT c.id AS courier_id, c.user_id, u.name, u.email, c.phone, c.status,
            d.kind, d.path, d.created_at AS doc_at
            FROM couriers c JOIN users u ON u.id=c.user_id
            LEFT JOIN courier_documents d ON d.courier_id=c.id
            ORDER BY u.created_at DESC, d.created_at`).all();
          const byId = new Map();
          for (const r of rows) {
            if (!byId.has(r.courier_id)) byId.set(r.courier_id, { courier_id: r.courier_id, user_id: r.user_id, name: r.name, email: r.email, phone: r.phone, status: r.status, documents: [] });
            if (r.kind) byId.get(r.courier_id).documents.push({ kind: r.kind, url: '/api/files/' + r.path, created_at: r.doc_at });
          }
          out.couriers = [...byId.values()];
        }
        if (role === 'all' || role === 'shop') {
          out.shops = db.prepare(`SELECT s.id AS shop_id, s.user_id, s.shop_name, s.trade_name, s.phone, s.commune, s.status,
            s.register_number, s.register_document, s.logo_url, u.name, u.email
            FROM shops s JOIN users u ON u.id=s.user_id ORDER BY u.created_at DESC`).all()
            .map(s => ({
              shop_id: s.shop_id, user_id: s.user_id, shop_name: s.shop_name, trade_name: s.trade_name,
              phone: s.phone, commune: s.commune, status: s.status, name: s.name, email: s.email,
              register_number: s.register_number || '',
              register_document_url: s.register_document ? '/api/files/' + s.register_document : null,
              logo_url: s.logo_url ? '/api/files/' + s.logo_url : null,
            }));
        }
        return json(res, 200, out);
      }
      // 21 Dec 2026 (note #19): admin support threads — every support
      // ticket (human tickets + AI chats) with the user, the last message
      // and the message count, so the admin can reply fast. Replying
      // reopens the thread and notifies the owner.
      // 22 Dec 2026 (note #26): admin support CONTACTS — every courier
      // and shop the admin can message, searchable by name/phone, with
      // their current order (number + stage, if any) so the admin picks
      // the one he thinks is late. The admin then opens a ticket for
      // that user with POST /api/support/tickets (admin path).
      if (p === '/api/admin/support/contacts' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        const search = (q.search || '').trim();
        const like = search ? '%' + escapeLike(search) + '%' : null;
        // Perf (26 Dec 2026, fix #7 + #5): one UNION query for the
        // page (couriers + shops, sorted by name) instead of fetching
        // every contact and querying the current order per row, then
        // slicing the page in JS. Totals come from two COUNT queries.
        // Note: SQL ORDER BY name is byte order, while the old JS sort
        // was localeCompare — accented names may order slightly
        // differently; the page contents are the same.
        const courierWhere = like ? `WHERE c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\'` : '';
        const shopWhere = like ? `WHERE s.shop_name LIKE ? ESCAPE '\\' OR s.trade_name LIKE ? ESCAPE '\\' OR s.phone LIKE ? ESCAPE '\\'` : '';
        const likeArgs = like ? [like, like] : [];
        const shopLikeArgs = like ? [like, like, like] : [];
        const total = db.prepare(`SELECT COUNT(*) AS c FROM couriers c ${courierWhere}`).get(...likeArgs).c
          + db.prepare(`SELECT COUNT(*) AS c FROM shops s ${shopWhere}`).get(...shopLikeArgs).c;
        const rows = db.prepare(`SELECT user_id, role, name, phone, status, trade_name FROM (
            SELECT c.user_id AS user_id, 'courier' AS role, c.name AS name, c.phone AS phone, c.status AS status, NULL AS trade_name FROM couriers c ${courierWhere}
            UNION ALL
            SELECT s.user_id AS user_id, 'shop' AS role, s.shop_name AS name, s.phone AS phone, s.status AS status, s.trade_name AS trade_name FROM shops s ${shopWhere}
          ) ORDER BY name LIMIT ? OFFSET ?`).all(...likeArgs, ...shopLikeArgs, limit, offset);
        const currents = currentOrdersForUsers(db, rows.map(r => ({ user_id: r.user_id, role: r.role === 'shop' ? 'merchant' : 'courier' })));
        const items = rows.map(r => {
          const current = currents.get(r.user_id);
          return r.role === 'courier'
            ? { user_id: r.user_id, role: 'courier', name: r.name, phone: r.phone, status: r.status, current_order_number: current ? current.number : null, current_order_status: current ? current.status : null }
            : { user_id: r.user_id, role: 'shop', name: r.name, phone: r.phone, trade_name: r.trade_name, status: r.status, current_order_number: current ? current.number : null, current_order_status: current ? current.status : null };
        });
        return json(res, 200, { ok: true, page, total, items });
      }
      if (p === '/api/admin/support' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        const rows = db.prepare(`SELECT t.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone,
          (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id=t.id) AS messages_count,
          (SELECT body FROM ticket_messages m WHERE m.ticket_id=t.id ORDER BY at DESC LIMIT 1) AS last_message,
          (SELECT at FROM ticket_messages m WHERE m.ticket_id=t.id ORDER BY at DESC LIMIT 1) AS last_at
          FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.created_at DESC LIMIT ? OFFSET ?`).all(limit, offset);
        const total = db.prepare('SELECT COUNT(*) AS c FROM tickets').get().c;
        // 22 Dec 2026 (note #24): enriched like /api/support/tickets —
        // requester phone, current order and first message.
        return json(res, 200, { ok: true, page, total, items: enrichTickets(db, rows).map((r) => ({ ...r, requester_phone: r.user_phone || null })) });
      }
      if (p.match(/^\/api\/admin\/support\/[^/]+\/reply$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(id);
        if (!t) return err(res, 404, 'NOT_FOUND', 'Ticket not found');
        if (!b.body) return err(res, 400, 'INVALID_INPUT', 'Message is empty');
        db.prepare('INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, body, at) VALUES (?,?,?,?,?,?)')
          .run(randomId('tm_'), id, me.id, 'admin', cleanStr(b.body, 2000), Date.now());
        db.prepare("UPDATE tickets SET status='open' WHERE id=?").run(id);
        notify(db, t.user_id, 'Support reply', cleanStr(b.body, 100), t.order_id, 'support_reply');
        audit(db, me.id, 'reply_support', t.subject || id, 'admin');
        return json(res, 200, { ok: true });
      }
      // 21 Dec 2026 (note #12): invite another admin. The admin creates
      // an invite (email via Resend, or the log driver in dev); the
      // invitee opens the link and sets their OWN password (see the
      // public /api/admin-invite/accept routes above). The invite is
      // single-use, 72 h, stored only as a hash. The link is also
      // returned so the admin can share it by hand if the mail fails.
      if (p === '/api/admin/invites' && req.method === 'POST') {
        const b = await readBody(req);
        const email = (b.email || '').toLowerCase();
        if (!isEmail(email)) return err(res, 400, 'INVALID_INPUT', 'A valid email is required');
        if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return err(res, 409, 'EMAIL_TAKEN', 'This email already has an account');
        const existing = db.prepare('SELECT * FROM admin_invites WHERE email=? AND used=0 AND expires_at>?').get(email, Date.now());
        if (existing) return err(res, 409, 'INVITE_EXISTS', 'An invite for this email is already waiting');
        const token = randomBytes(24).toString('hex');
        const id = randomId('iv_');
        db.prepare('INSERT INTO admin_invites (id, email, token_hash, expires_at, invited_by, created_at) VALUES (?,?,?,?,?,?)')
          .run(id, email, tokenHash(token), Date.now() + 72 * 3600 * 1000, me.id, Date.now());
        const link = `${config.baseUrl.replace(/\/$/, '')}/api/admin-invite/accept?token=${token}`;
        background(sendMail(email, 'Blancoo — invitation administrateur',
          `Bonjour,\n${me.name} vous invite à devenir administrateur Blancoo.\nOuvrez ce lien pour créer votre compte (vous choisirez votre propre mot de passe) :\n${link}\nLe lien expire dans 72 heures. Si vous n’attendiez pas cette invitation, ignorez ce message.`), 'invite-mail');
        audit(db, me.id, 'invite_admin', email);
        return json(res, 200, { ok: true, id, email, link, expires_at: Date.now() + 72 * 3600 * 1000 });
      }
      if (p === '/api/admin/invites' && req.method === 'GET') {
        const rows = db.prepare('SELECT id, email, expires_at, used, invited_by, created_at FROM admin_invites ORDER BY created_at DESC LIMIT 50').all();
        return json(res, 200, { ok: true, items: rows });
      }
      if (p.match(/^\/api\/admin\/invites\/[^/]+\/revoke$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const row = db.prepare('SELECT * FROM admin_invites WHERE id=?').get(id);
        if (!row) return err(res, 404, 'NOT_FOUND', 'Invite not found');
        db.prepare('UPDATE admin_invites SET used=1 WHERE id=?').run(id);
        audit(db, me.id, 'revoke_admin_invite', row.email);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/map' && req.method === 'GET') {
        const couriers = db.prepare('SELECT c.id, c.name, c.phone, c.vehicle, c.online, c.last_lat, c.last_lng, c.last_gps_at, u.email FROM couriers c JOIN users u ON u.id=c.user_id WHERE c.status=\'approved\'').all();
        const shops = db.prepare('SELECT id, shop_name, trade_name, phone, lat, lng, commune FROM shops WHERE status=\'approved\'').all();
        const now = Date.now();
        // Perf (26 Dec 2026, fix #7): the current order, its shop, its
        // stage times and its decline flag used to cost up to 4 queries
        // per courier — now 4 queries total, one IN (...) each.
        // (The users JOIN is kept for u.email only: the response reads
        // c.email, the courier's account email — couriers has no email
        // column of its own. u.name is dropped: the response reads
        // c.name. Output unchanged.)
        const onlineIds = couriers.filter(c => c.online).map(c => c.id);
        const currentByCourier = new Map();
        if (onlineIds.length) {
          const actives = db.prepare(`SELECT id, number, status, shop_id, customer_name, customer_surname, customer_phone, customer_address, customer_commune, customer_lat, customer_lng, pickup_lat, pickup_lng, courier_id FROM orders WHERE courier_id IN (${inList(onlineIds)}) AND status IN ('assigned','arrived_shop','picked_up','arrived_customer') ORDER BY updated_at DESC`).all(...onlineIds);
          for (const o of actives) if (!currentByCourier.has(o.courier_id)) currentByCourier.set(o.courier_id, o);
        }
        const currentIds = [...currentByCourier.values()].map(o => o.id);
        const shopById = new Map(shops.map(s => [s.id, s]));
        const stagesByOrder = new Map();
        for (const o of currentByCourier.values()) stagesByOrder.set(o.id, { assigned: null, arrived_shop: null, picked_up: null, arrived_customer: null, delivered: null });
        if (currentIds.length) {
          for (const e of db.prepare(`SELECT order_id, status, at FROM order_events WHERE order_id IN (${inList(currentIds)}) AND status IN ('assigned','arrived_shop','picked_up','arrived_customer','delivered') ORDER BY at`).all(...currentIds)) {
            stagesByOrder.get(e.order_id)[e.status] = e.at;
          }
        }
        const declinedSet = new Set();
        if (currentIds.length && onlineIds.length) {
          for (const d of db.prepare(`SELECT order_id, courier_id FROM declines WHERE order_id IN (${inList(currentIds)}) AND courier_id IN (${inList(onlineIds)})`).all(...currentIds, ...onlineIds)) declinedSet.add(d.order_id + '|' + d.courier_id);
        }
        const mapCouriers = couriers.map(c => {
          let color = 'grey';
          const stale = !c.last_gps_at || now - c.last_gps_at > 10 * 60 * 1000;
          const current = c.online ? (currentByCourier.get(c.id) || null) : null;
          if (c.online) color = stale ? 'amber' : (current ? 'blue' : 'green');
          // NOTES 21 DEC 2026 (#9): the map popup needs the FULL picture —
          // contact, what the courier is doing now (order stage timeline),
          // and the three route points (courier / shop / customer). Stage
          // times come from order_events (accept records 'assigned', each
          // stage transition records its own event). A location that was
          // never saved stays null here — the client says so plainly
          // instead of guessing. 'declined' is whether this courier
          // declined THIS order (normally false for an assigned order).
          let currentOrder = null;
          if (current) {
            const shop = shopById.get(current.shop_id);
            const stage_at = stagesByOrder.get(current.id) || { assigned: null, arrived_shop: null, picked_up: null, arrived_customer: null, delivered: null };
            const declined = declinedSet.has(current.id + '|' + c.id);
            currentOrder = {
              id: current.id, number: '#' + current.number, status: current.status, commune: current.customer_commune,
              stage_at, declined,
              shop: shop ? { name: shop.shop_name, trade_name: shop.trade_name, commune: shop.commune, phone: shop.phone, lat: shop.lat ?? null, lng: shop.lng ?? null } : null,
              pickup: { lat: current.pickup_lat ?? null, lng: current.pickup_lng ?? null },
              customer: { name: current.customer_name, surname: current.customer_surname, phone: current.customer_phone, address: current.customer_address, commune: current.customer_commune, lat: current.customer_lat, lng: current.customer_lng },
            };
          }
          return { id: c.id, name: c.name, phone: c.phone, email: c.email || null, vehicle: c.vehicle, online: !!c.online, stale, lat: c.last_lat, lng: c.last_lng, gps_age_sec: c.last_gps_at ? Math.round((now - c.last_gps_at) / 1000) : null, color, current_order: currentOrder };
        });
        return json(res, 200, { ok: true, couriers: mapCouriers, shops: shops.map(s => ({ id: s.id, name: s.shop_name, trade_name: s.trade_name, lat: s.lat, lng: s.lng, commune: s.commune })) });
      }
      // NOTES 21 DEC 2026 (#9): road geometry courier -> shop -> customer.
      // The admin SPA cannot call OSRM directly (CSP connect-src 'self'),
      // so the server fetches the free OSRM demo server (no key, $0) and
      // returns the polyline. If OSRM is unreachable or returns no route,
      // the honest fallback is straight segments through the same real
      // points (kind 'direct') — never an invented road. Admin-only.
      // 26 Dec 2026 (systems concepts — circuit breaker): the OSRM fetch
      // goes through the `osrm` breaker — after 5 consecutive failures
      // it fails fast for 60 s and the 'direct' fallback answers at once
      // instead of each request waiting out a dead OSRM.
      if (p === '/api/admin/route' && req.method === 'GET') {
        const raw = String(q.points || '').split(';').filter(Boolean);
        if (raw.length < 2 || raw.length > 5) return err(res, 400, 'INVALID_INPUT', 'points=lat,lng;lat,lng (2-5 points) is required');
        const pts = [];
        for (const s of raw) {
          const [la, ln] = s.split(',').map(Number);
          if (!isNum(la) || !isNum(ln) || la < -90 || la > 90 || ln < -180 || ln > 180) return err(res, 400, 'INVALID_INPUT', 'Each point must be lat,lng numbers');
          pts.push([la, ln]);
        }
        try {
          const osrm = 'https://router.project-osrm.org/route/v1/driving/' + pts.map(([la, ln]) => `${ln},${la}`).join(';') + '?overview=full&geometries=geojson';
          const r = await breakers.osrm.call(() => fetch(osrm, { signal: AbortSignal.timeout(5000) }));
          const j = await r.json();
          const geom = j && j.routes && j.routes[0] && j.routes[0].geometry && j.routes[0].geometry.coordinates;
          if (Array.isArray(geom) && geom.length >= 2) {
            return json(res, 200, { ok: true, kind: 'road', coordinates: geom.map(([ln, la]) => [la, ln]) });
          }
        } catch { /* fall through to straight segments */ }
        return json(res, 200, { ok: true, kind: 'direct', coordinates: pts });
      }
      if (p === '/api/admin/finance' && req.method === 'GET') {
        const perShop = db.prepare("SELECT s.trade_name, s.shop_name, COALESCE(SUM(o.food_amount),0) AS food, COALESCE(SUM(o.delivery_amount),0) AS fees, COUNT(*) AS orders FROM orders o JOIN shops s ON s.id=o.shop_id WHERE o.status='delivered' GROUP BY s.id ORDER BY food DESC").all();
        const totals = db.prepare("SELECT COALESCE(SUM(food_amount),0) AS food, COALESCE(SUM(delivery_amount),0) AS fees, COUNT(*) AS n FROM orders WHERE status='delivered'").get();
        return json(res, 200, { ok: true, totals, perShop });
      }
      // ---- FINAL EXECUTION (20 Dec 2026): settlement ledger. ----
      // Money model (unchanged): customer pays courier the TOTAL; courier
      // gives the shop the FOOD price; Blancoo keeps the DELIVERY fee.
      // GET lists every settlement with totals + discrepancy detection
      // (delivered orders with no ledger row, and rows whose amounts do
      // not match their order). POST records a payment; the idempotency
      // key makes a double-submit replay the original op instead of
      // paying twice.
      if (p === '/api/admin/settlements' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        const totals = db.prepare(`SELECT COALESCE(SUM(food_amount),0) AS food_owed, COALESCE(SUM(paid_to_shop),0) AS paid_to_shops,
          COALESCE(SUM(food_amount - paid_to_shop),0) AS remaining_to_shops, COALESCE(SUM(delivery_amount),0) AS fees_total,
          COALESCE(SUM(kept_blancoo),0) AS fees_kept, COUNT(*) AS n FROM settlements`).get();
        const items = db.prepare(`SELECT st.*, o.number AS order_number, s.trade_name, c.name AS courier_name
          FROM settlements st JOIN orders o ON o.id=st.order_id JOIN shops s ON s.id=st.shop_id
          LEFT JOIN couriers c ON c.id=st.courier_id ORDER BY st.created_at DESC LIMIT ? OFFSET ?`).all(limit, offset);
        const total = db.prepare('SELECT COUNT(*) AS c FROM settlements').get().c;
        const missing = db.prepare(`SELECT o.id, o.number FROM orders o WHERE o.status='delivered'
          AND NOT EXISTS (SELECT 1 FROM settlements st WHERE st.order_id=o.id)`).all();
        const mismatched = db.prepare(`SELECT st.id, o.number FROM settlements st JOIN orders o ON o.id=st.order_id
          WHERE st.food_amount<>o.food_amount OR st.delivery_amount<>o.delivery_amount OR st.total_amount<>o.total_amount
            OR st.paid_to_shop>st.food_amount OR st.kept_blancoo>st.delivery_amount`).all();
        return json(res, 200, { ok: true, page, total, totals, items: items.map(s => ({ ...s, order_number: '#' + s.order_number })), discrepancies: { missing_settlements: missing, mismatched: mismatched } });
      }
      if (p.match(/^\/api\/admin\/settlements\/[^/]+$/) && req.method === 'GET') {
        const id = p.split('/')[4];
        const st = db.prepare(`SELECT st.*, o.number AS order_number, s.trade_name, c.name AS courier_name
          FROM settlements st JOIN orders o ON o.id=st.order_id JOIN shops s ON s.id=st.shop_id
          LEFT JOIN couriers c ON c.id=st.courier_id WHERE st.id=?`).get(id);
        if (!st) return err(res, 404, 'NOT_FOUND', 'Settlement not found');
        const ops = db.prepare('SELECT * FROM settlement_ops WHERE settlement_id=? ORDER BY at DESC').all(id);
        return json(res, 200, { ok: true, settlement: { ...st, order_number: '#' + st.order_number }, ops });
      }
      if (p.match(/^\/api\/admin\/settlements\/[^/]+\/record$/) && req.method === 'POST') {
        const id = p.split('/')[4];
        const b = await readBody(req);
        const key = cleanStr(b.idempotency_key || '', 128);
        if (!key) return err(res, 400, 'INVALID_INPUT', 'idempotency_key is required');
        const kind = b.kind;
        if (!['pay_shop', 'keep_fee'].includes(kind)) return err(res, 400, 'INVALID_INPUT', 'kind must be pay_shop or keep_fee');
        const amount = Math.round(Number(b.amount));
        if (!isNum(amount) || amount <= 0) return err(res, 400, 'INVALID_INPUT', 'amount must be a positive number');
        const existing = db.prepare('SELECT * FROM settlement_ops WHERE idempotency_key=?').get(key);
        if (existing) {
          const st0 = db.prepare('SELECT * FROM settlements WHERE id=?').get(existing.settlement_id);
          return json(res, 200, { ok: true, replayed: true, op: existing, settlement: st0 });
        }
        const st = db.prepare('SELECT * FROM settlements WHERE id=?').get(id);
        if (!st) return err(res, 404, 'NOT_FOUND', 'Settlement not found');
        if (kind === 'pay_shop' && st.paid_to_shop + amount > st.food_amount) return err(res, 400, 'OVERPAY', `Shop is owed ${st.food_amount - st.paid_to_shop} DZD more, not ${amount}`);
        if (kind === 'keep_fee' && st.kept_blancoo + amount > st.delivery_amount) return err(res, 400, 'OVERPAY', `Blancoo fee is ${st.delivery_amount} DZD, ${st.kept_blancoo} already kept`);
        db.exec('BEGIN IMMEDIATE');
        try {
          const opId = randomId('so_');
          db.prepare('INSERT INTO settlement_ops (id, settlement_id, idempotency_key, kind, amount, note, by_admin, at) VALUES (?,?,?,?,?,?,?,?)')
            .run(opId, id, key, kind, amount, cleanStr(b.note || '', 300), me.id, Date.now());
          const paid = kind === 'pay_shop' ? st.paid_to_shop + amount : st.paid_to_shop;
          const kept = kind === 'keep_fee' ? st.kept_blancoo + amount : st.kept_blancoo;
          const status = paid >= st.food_amount ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
          const settledAt = status === 'paid' ? Date.now() : st.settled_at;
          db.prepare('UPDATE settlements SET paid_to_shop=?, kept_blancoo=?, status=?, settled_at=? WHERE id=?').run(paid, kept, status, settledAt, id);
          db.exec('COMMIT');
          audit(db, me.id, 'settle_record', id, `${kind} ${amount} (key ${key.slice(0, 12)}…)`);
          const updated = db.prepare('SELECT * FROM settlements WHERE id=?').get(id);
          return json(res, 200, { ok: true, op: { id: opId, settlement_id: id, idempotency_key: key, kind, amount }, settlement: updated });
        } catch (e) {
          try { db.exec('ROLLBACK'); } catch {}
          if (/UNIQUE constraint failed: settlement_ops\.idempotency_key/.test(e.message || '')) {
            const again = db.prepare('SELECT * FROM settlement_ops WHERE idempotency_key=?').get(key);
            if (again) return json(res, 200, { ok: true, replayed: true, op: again, settlement: db.prepare('SELECT * FROM settlements WHERE id=?').get(again.settlement_id) });
          }
          throw e;
        }
      }
      // ---- ADMIN-PORT (i): rewards, read-only. One row per reward plus
      // per-courier totals (referral 2000 DZD rows exist today; the
      // first-week 1500 DZD is display-only in /api/courier/stats and has
      // no row — it is shown as first_week_reward on the per-courier line
      // only when the courier has actually reached 10 first-week deliveries).
      if (p === '/api/admin/rewards' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        const rows = db.prepare(`SELECT r.id, r.kind, r.amount, r.at, c.id AS courier_id, c.name AS courier_name, c.phone AS courier_phone
          FROM rewards r JOIN couriers c ON c.id=r.courier_id
          ORDER BY r.at DESC LIMIT ? OFFSET ?`).all(limit, offset);
        const total = db.prepare('SELECT COUNT(*) AS c FROM rewards').get().c;
        const perCourier = db.prepare(`SELECT c.id AS courier_id, c.name AS courier_name, c.phone AS courier_phone,
          COUNT(*) AS rewards_count, COALESCE(SUM(r.amount),0) AS total_amount,
          COALESCE(SUM(CASE WHEN r.kind='referral' THEN r.amount ELSE 0 END),0) AS referral_amount,
          COALESCE(SUM(CASE WHEN r.kind='referral' THEN 1 ELSE 0 END),0) AS referral_count
          FROM rewards r JOIN couriers c ON c.id=r.courier_id
          GROUP BY c.id ORDER BY total_amount DESC`).all();
        // First-week progress per courier (same rule as /api/courier/stats):
        // deliveries in the 7 days after the courier was created, counted
        // by DELIVERY date (the 'delivered' event), not creation date
        // (Phase 13 A10).
        for (const pc of perCourier) {
          const row = db.prepare('SELECT created_at FROM couriers WHERE id=?').get(pc.courier_id);
          pc.first_week_orders = row ? db.prepare(`SELECT COUNT(*) AS c FROM orders o WHERE o.courier_id=? AND o.status='delivered'
            AND EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=o.id AND e.status='delivered' AND e.at>=? AND e.at<?)`)
            .get(pc.courier_id, row.created_at, row.created_at + 7 * 86400 * 1000).c : 0;
          pc.first_week_reward = pc.first_week_orders >= 10 ? 1500 : 0;
        }
        const grandTotal = db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM rewards').get().t;
        return json(res, 200, { ok: true, page, total, grand_total: grandTotal, perCourier, items: rows });
      }
      // ---- ADMIN-PORT (j): pricing, READ-ONLY display. The price is a
      // hardcoded constant (55 DZD/km, minimum 250 DZD — B18 recommends
      // keeping it that way); this endpoint only shows it, it cannot
      // change it. No pricing logic is touched anywhere.
      // NOTE (22 Dec 2026, admin prices): the live price is now editable
      // via GET/POST /api/admin/prices below. This display endpoint still
      // shows the defaults — it was deliberately left untouched (no other
      // behaviour changes in the prices PR); the admin UI reads /prices.
      if (p === '/api/admin/pricing' && req.method === 'GET') {
        return json(res, 200, { ok: true, per_km: PRICE_PER_KM, min_delivery: MIN_DELIVERY, currency: 'DZD', formula: 'max(min_delivery, round(round(distance_km, 1) * per_km))', editable: false });
      }
      // ---- ADMIN PRICES (22 Dec 2026): the delivery price the admin can
      // edit. GET returns the current values (defaults 55/250 when nothing
      // was ever saved). POST validates, saves, and audits old → new.
      // New orders use the saved values; existing orders keep the price
      // they were created with. Admin-only (the /api/admin/* gate above
      // returns 403 for any other role, 401 unauthenticated).
      if (p === '/api/admin/prices' && req.method === 'GET') {
        const prices = getDeliveryPrices(db);
        return json(res, 200, { ok: true, per_km: prices.per_km, min_fee: prices.min_fee });
      }
      if (p === '/api/admin/prices' && req.method === 'POST') {
        const b = await readBody(req);
        const perKm = b.per_km, minFee = b.min_fee;
        if (typeof perKm !== 'number' || !Number.isFinite(perKm) || perKm <= 0 || perKm > 1000
          || typeof minFee !== 'number' || !Number.isFinite(minFee) || minFee < 0 || minFee > 10000) {
          return err(res, 400, 'INVALID_PRICE', 'per_km must be a number greater than 0 (max 1000) and min_fee a number of 0 or more (max 10000)');
        }
        const old = getDeliveryPrices(db);
        setDeliveryPrices(db, perKm, minFee);
        audit(db, me.id, 'admin_price_change', 'delivery prices', `per_km ${old.per_km} → ${perKm}, min_fee ${old.min_fee} → ${minFee}`);
        return json(res, 200, { ok: true, per_km: perKm, min_fee: minFee });
      }
      if (p === '/api/admin/alerts' && req.method === 'GET') {
        const tickets = db.prepare("SELECT * FROM tickets WHERE status='open' ORDER BY created_at DESC LIMIT 20").all();
        const pendingShops = db.prepare("SELECT COUNT(*) AS c FROM shops WHERE status='pending'").get().c;
        const pendingCouriers = db.prepare("SELECT COUNT(*) AS c FROM couriers WHERE status='pending'").get().c;
        const pendingOrders = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status='pending_admin'").get().c;
        const lowRate = db.prepare("SELECT u.name, c.acceptance_rate FROM couriers c JOIN users u ON u.id=c.user_id WHERE c.status='approved' AND c.acceptance_rate < 70").all();
        return json(res, 200, { ok: true, tickets, pendingShops, pendingCouriers, pendingOrders, lowAcceptanceCouriers: lowRate });
      }
      // 26 Dec 2026 (systems concepts — observability): request metrics
      // (counts, latency p50/p95, cache + queue + breaker states) — see
      // src/metrics.js and server.js. Admin only (the /api/admin/* gate
      // above). The error_logs half already existed at /api/admin/errors.
      if (p === '/api/admin/metrics' && req.method === 'GET') {
        const errorsLastHour = db.prepare('SELECT COUNT(*) AS c FROM error_logs WHERE at>=?').get(Date.now() - 3600 * 1000).c;
        return json(res, 200, { ok: true, metrics: { ...metricsSnapshot(), error_logs_last_hour: errorsLastHour } });
      }
      if (p === '/api/admin/errors' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        return json(res, 200, { ok: true, page, items: db.prepare('SELECT * FROM error_logs ORDER BY at DESC LIMIT ? OFFSET ?').all(limit, offset) });
      }
      if (p === '/api/admin/audit-log' && req.method === 'GET') {
        const { page, limit, offset } = pageOf(q);
        // ADMIN-PORT (l): resolve the opaque user_id to a name/email so the
        // "who" of each entry is readable (Phase 10 §1.13).
        const items = db.prepare(`SELECT a.*, u.name AS user_name, u.email AS user_email
          FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id
          ORDER BY a.at DESC LIMIT ? OFFSET ?`).all(limit, offset);
        return json(res, 200, { ok: true, page, items });
      }
      if (p === '/api/admin/backups' && req.method === 'GET') return json(res, 200, { ok: true, items: listBackupFiles(db) });
      if (p === '/api/admin/backups' && req.method === 'POST') {
        const b = writeBackup(db, 'manual');
        audit(db, me.id, 'create_backup', b.filename);
        return json(res, 200, { ok: true, backup: b });
      }
      // D6: download a backup file. Admin session + CSRF header are both
      // required even though this is a GET (a plain link/img tag from any
      // page the admin visits must not be able to pull a backup). The id
      // is the backups-table row id; the filename always comes from that
      // row and is passed through path.basename, never from the URL.
      // Rate limit: max 10 downloads/hour per admin.
      if (p.match(/^\/api\/admin\/backups\/[^/]+\/download$/) && req.method === 'GET') {
        const sent = req.headers['x-csrf-token'];
        if (!sent || sent !== makeCsrfToken(s.sessionId)) return err(res, 403, 'BAD_CSRF', 'Invalid request token');
        const id = p.split('/')[4];
        const row = db.prepare('SELECT * FROM backups WHERE id=?').get(id);
        if (!row) return err(res, 404, 'NOT_FOUND', 'Backup not found');
        const dlCount = db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind='backup_download' AND account=? AND at>=?").get(me.email, Date.now() - 3600 * 1000).c;
        if (dlCount >= 10) return err(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many backup downloads. Try again later.');
        const filename = path.basename(row.filename);
        const full = path.join(config.backupDir, filename);
        if (!fs.existsSync(full)) return err(res, 404, 'NOT_FOUND', 'Backup file not found on disk');
        recordSecurityEvent(db, source, 'backup_download', me.email);
        const data = fs.readFileSync(full);
        // Phase 2 hardening: never serve a backup whose bytes no longer
        // match the SHA-256 recorded at write time — a silently corrupted
        // file must be refused (409), not exported as if it were good.
        if (row.sha256) {
          let actual = null;
          try { actual = sha256File(full); } catch { /* unreadable */ }
          if (actual !== row.sha256) {
            console.error(`[backup] download refused: sha256 mismatch for ${filename} (stored ${row.sha256}, actual ${actual || 'unreadable'})`);
            return err(res, 409, 'BACKUP_CORRUPT', 'Backup file on disk does not match its recorded checksum');
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"`, 'Content-Length': data.length });
        return res.end(data);
      }
      // D9 — restore step-up (2FA), part 1: request a fresh restore code.
      // Flow (see the restore handler below for part 2):
      //   1. Admin (logged in, CSRF) calls this endpoint. The server mints
      //      a 6-digit code (30 min, single-use, max 5 attempts, max 10
      //      codes/hour/admin — same caps as login 2FA) and emails it.
      //   2. The admin submits the code with the restore request.
      // The code lives in twofa_codes with purpose='restore', so it can
      // never be used to log in, and a login code can never authorise a
      // restore. Earlier unused restore codes for this admin are retired.
      if (p === '/api/admin/backups/restore/request-code' && req.method === 'POST') {
        const sentLastHour = db.prepare("SELECT COUNT(*) AS c FROM twofa_codes WHERE user_id=? AND purpose='restore' AND created_at>=?").get(me.id, Date.now() - 3600 * 1000).c;
        if (sentLastHour >= 10) return err(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many restore codes sent. Try again later.');
        const code = makeCode();
        const rowId = randomId('t_');
        db.prepare("UPDATE twofa_codes SET used=1 WHERE user_id=? AND purpose='restore' AND used=0").run(me.id);
        db.prepare("INSERT INTO twofa_codes (id, user_id, code_hash, expires_at, purpose, created_at) VALUES (?,?,?,?,?,?)")
          .run(rowId, me.id, hashCode(code), Date.now() + 30 * 60 * 1000, 'restore', Date.now());
        const { title, body } = codeMail('2fa', code, 30);
        background(sendMail(me.email, title, body), 'restore-mail');
        return json(res, 200, { ok: true, restoreTwofaId: rowId });
      }
      // D9 — restore step-up (2FA), part 2: the restore itself.
      // A restore now REQUIRES a fresh 2FA verification: the admin must
      // submit { restoreTwofaId, code } from part 1 together with the
      // snapshot/filename. A stolen 7-day admin session alone can no longer
      // wipe the database. Restore attempts are rate-limited to 5/hour per
      // admin (counted in security_events, which a restore does NOT clear).
      // The admin can never be locked out of their own restore: the 5/hour
      // cap is per-admin and time-limited (1 hour); a wrong code never
      // counts as a restore attempt (it only burns one of the code's own 5
      // tries); and the admin can always log in again — login 2FA is a
      // separate flow with separate codes — and request a fresh restore
      // code after the window. The restore itself ends all sessions
      // (including the admin's own), so the UI reloads to login after it.
      if (p === '/api/admin/backups/restore' && req.method === 'POST') {
        const b = await readBody(req, 50 * 1024 * 1024);
        const row = db.prepare('SELECT * FROM twofa_codes WHERE id=? AND used=0').get(b.restoreTwofaId || '');
        if (!row || row.user_id !== me.id || row.purpose !== 'restore' || row.expires_at < Date.now()) {
          return err(res, 401, 'CODE_EXPIRED', 'A fresh restore code is required. Request a new code and try again.');
        }
        if (row.attempts >= 5) { db.prepare('UPDATE twofa_codes SET used=1 WHERE id=?').run(row.id); return err(res, 401, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Request a new restore code.'); }
        if (!verifyCode(String(b.code || ''), row.code_hash)) {
          db.prepare('UPDATE twofa_codes SET attempts=attempts+1 WHERE id=?').run(row.id);
          return err(res, 401, 'BAD_CODE', 'Wrong restore code');
        }
        // Rate limit BEFORE consuming the code: a refused attempt must not
        // burn the admin's fresh code (they would otherwise be locked out
        // of the restore they just proved with a valid code).
        const attemptsLastHour = db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind='restore_attempt' AND account=? AND at>=?").get(me.email, Date.now() - 3600 * 1000).c;
        if (attemptsLastHour >= 5) return err(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many restores this hour. Try again later.');
        db.prepare('UPDATE twofa_codes SET used=1 WHERE id=?').run(row.id);
        recordSecurityEvent(db, source, 'restore_attempt', me.email);
        // PHASE 13 F9 — restore verifies checksums, the same rule as
        // download (Phase 2), and never restores blind:
        //  * by filename: the file's bytes must still match the SHA-256
        //    recorded for its backups row — a tampered file is refused.
        //  * inline snapshot: the snapshot's embedded SHA-256 (written by
        //    createSnapshot) must match its content — an edited snapshot
        //    is refused. Snapshots written before that field existed have
        //    no checksum and are still restorable (logged as a warning).
        //  * a file that is not valid JSON is a clean 400 BACKUP_INVALID,
        //    never a 500 (JSON.parse used to throw out of this handler).
        // A missing file still throws ENOENT -> 500 SERVER_ERROR (the
        // documented shape for that case, covered by the F8 check).
        let snap = null;
        if (b.snapshot) {
          snap = b.snapshot;
        } else if (b.filename) {
          const filename = path.basename(b.filename);
          const full = path.join(config.backupDir, filename);
          const raw = fs.readFileSync(full);
          try {
            snap = JSON.parse(raw.toString('utf8'));
          } catch {
            return err(res, 400, 'BACKUP_INVALID', 'Backup file is not valid JSON');
          }
          const brow = db.prepare('SELECT sha256 FROM backups WHERE filename=?').get(filename);
          if (brow?.sha256) {
            const actual = createHash('sha256').update(raw).digest('hex');
            if (actual !== brow.sha256) {
              console.error(`[backup] restore refused: sha256 mismatch for ${filename} (stored ${brow.sha256}, actual ${actual})`);
              return err(res, 400, 'BACKUP_CORRUPT', 'Backup file on disk does not match its recorded checksum');
            }
          }
        }
        if (!snap) return err(res, 400, 'INVALID_INPUT', 'No snapshot provided');
        const vErr = validateSnapshot(snap);
        if (vErr) return err(res, 400, 'BACKUP_INVALID', vErr);
        const checksumOk = verifySnapshotChecksum(snap);
        if (checksumOk === false) {
          return err(res, 400, 'BACKUP_CORRUPT', 'Backup checksum mismatch — the snapshot was modified after it was written');
        }
        if (checksumOk === null) console.warn('[backup] restore of a snapshot without an embedded checksum (pre-fix backup)');
        const result = restoreSnapshot(db, snap);
        audit(db, me.id, 'restore_backup', '', JSON.stringify(result.restored));
        return json(res, 200, { ok: true, ...result });
      }
      if (p === '/api/admin/search' && req.method === 'GET') {
        // PHASE 13 A4: escape LIKE wildcards in the search term (see
        // escapeLike above) so q=% cannot match every order and user.
        const term = '%' + escapeLike(q.q || '') + '%';
        const orders = db.prepare(`SELECT ${ORDER_LIST_COLS} FROM orders WHERE CAST(number AS TEXT) LIKE ? ESCAPE '\\' OR customer_phone LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 20`).all(term, term);
        const users = db.prepare("SELECT id, role, email, name, phone, status FROM users WHERE email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' LIMIT 20").all(term, term, term);
        return json(res, 200, { ok: true, orders: orderViews(db, orders, viewer), users });
      }
    }

    // ---- uploaded document file (owner or admin only) ----
    if (p.startsWith('/api/files/') && req.method === 'GET') {
      const name = path.basename(p.slice('/api/files/'.length));
      const doc = db.prepare('SELECT * FROM courier_documents WHERE path=?').get(name);
      // Shop logos / merchant documents live in shops.logo_url / register_document.
      const shopFile = !doc ? db.prepare('SELECT * FROM shops WHERE logo_url=? OR register_document=?').get(name, name) : null;
      // 21 Dec 2026 (notes #17/#18): delivery-proof photos live in
      // orders.delivery_photo — visible to the admin, the assigned
      // courier, and the owning shop only.
      const deliveryPhoto = (!doc && !shopFile) ? db.prepare('SELECT * FROM orders WHERE delivery_photo=?').get(name) : null;
      if (!doc && !shopFile && !deliveryPhoto) return err(res, 404, 'NOT_FOUND', 'File not found');
      if (doc) {
        const courier = db.prepare('SELECT * FROM couriers WHERE id=?').get(doc.courier_id);
        if (me.role !== 'admin' && courier.user_id !== me.id) return err(res, 403, 'FORBIDDEN', 'Not your file');
      } else if (shopFile) {
        if (me.role !== 'admin' && shopFile.user_id !== me.id) return err(res, 403, 'FORBIDDEN', 'Not your file');
      } else {
        const courier = deliveryPhoto.courier_id ? db.prepare('SELECT * FROM couriers WHERE id=?').get(deliveryPhoto.courier_id) : null;
        const shop = db.prepare('SELECT * FROM shops WHERE id=?').get(deliveryPhoto.shop_id);
        const allowed = me.role === 'admin'
          || (courier && courier.user_id === me.id)
          || (shop && shop.user_id === me.id);
        if (!allowed) return err(res, 403, 'FORBIDDEN', 'Not your file');
      }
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

function finishLogin(db, res, user, via = '') {
  const token = makeToken();
  db.prepare('INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at, rotated_at) VALUES (?,?,?,?,?,?)')
    .run(randomId('se_'), tokenHash(token), user.id, Date.now() + SESSION_DAYS * 86400 * 1000, Date.now(), Date.now());
  setSessionCookie(res, token);
  // via='google' records a Google sign-in in the audit trail (same
  // session cookie, same response shape as a password login).
  audit(db, user.id, 'login', user.email, via === 'google' ? 'google' : '');
  return json(res, 200, { ok: true, user: { id: user.id, role: user.role, email: user.email, name: user.name } });
}
