// Blancoo notes-21dec-admin — admin notes #8, #10, #11, #12, #19, #20, #21, #23 (21 Dec 2026).
// Full flow against a throwaway DB on a random port (same pattern as
// test/notes-21dec.mjs). Run: npm test. Exits non-zero on the first failure.
//   #8  admin orders split (shop/courier), cancel + delete, auto-removal
//   #10 "تفاصيل المبلغ" — food / delivery / kept_blancoo per order
//   #11 "الوثائق" — courier + shop documents listing
//   #12 admin invite (token -> own password -> login, old admin untouched)
//   #19 AI support chat (rule-based replies, escalate, admin threads/reply)
//   #20 support section special (API side: open-thread counts via /api/admin/support)
//   #21 email alerts on the 4 events + Telegram skipped without a token
//   #23 all 26 Oran communes accepted, out-of-Oran still rejected
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
// NOTE: the src/* imports below are DYNAMIC (after the env assignments):
// src/util.js reads process.env at import time, so a static import would
// hoist above the assignments and the server would boot on port 3000 with
// ./data/blancoo.db instead of the throwaway test DB.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-21dec-admin-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3463;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'test-secret-for-notes-21dec-admin-only';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
// clean dev outbox so 2FA codes and admin alert mails are unambiguous
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
// Dynamic src imports (after the env assignments — see the NOTE above).
const { notifyTelegram } = await import('../src/telegram.js');
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

// tiny cookie jar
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
// Brute-force a 5-digit CAPTCHA answer from its salted hash (see smoke.mjs).
function solveCaptcha(id) {
  const db = new DatabaseSync(DB, { readOnly: true });
  const row = db.prepare('SELECT answer_hash FROM captchas WHERE id=?').get(id);
  db.close();
  if (!row) throw new Error('captcha row not found: ' + id);
  const [salt, h] = row.answer_hash.split('$');
  for (let ans = 10000; ans <= 99999; ans++) {
    if (createHash('sha256').update(salt + ':' + String(ans)).digest('hex') === h) return String(ans);
  }
  throw new Error('could not brute-force captcha answer');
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
function outboxHas(to, subjectPart) {
  if (!fs.existsSync('./data/outbox')) return false;
  for (const f of fs.readdirSync('./data/outbox')) {
    const j = JSON.parse(fs.readFileSync(path.join('./data/outbox', f), 'utf8'));
    if (j.to === to && String(j.subject || '').includes(subjectPart)) return true;
  }
  return false;
}
async function authed(role) {
  const me = await req(role, 'GET', '/api/me');
  if (me.data?.user?.csrf) jars.set(role, { ...jars.get(role), csrf: me.data.user.csrf });
  return me;
}
// minimal JPEG bytes (magic bytes only — the server checks bytes, not pixels)
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
// 1x1 transparent PNG (valid PNG bytes, used as the delivery photo)
const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const CUSTOMER = { lat: 35.6892, lng: -0.5843 }; // customer coords for every order
const SHOP_GPS = { lat: 35.6969, lng: -0.6331 }; // shop GPS at registration

// ---- start server ----
await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 1. health + setup admin
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'admin22@blancoo.dz', name: 'Mohamed Aissaoui', password: 'Admin22Pass!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'admin22@blancoo.dz', 'Admin22Pass!');
  await authed('admin');

  // 2. #23 — all 26 communes listed, new commune accepted, bad one rejected
  r = await req('anon', 'GET', '/api/communes');
  check('#23 GET /api/communes lists 26 communes', r.status === 200 && r.data.communes.length === 26 && r.data.communes.includes('Ben Freha') && r.data.communes.includes('Tafraoui') && r.data.communes.includes('Misserghin') && r.data.dairas['Ben Freha'] === 'Gdyel', JSON.stringify(r.data.communes));
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Admin22 Shop', email: 'admin22-shop@blancoo.dz', phone: '0550111333', password: 'Admin22Shop@',
    trade_name: 'Admin22 SARL', shop_name: 'Admin22', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-2233445', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'admin22-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'admin22-shop@blancoo.dz', 'Admin22Shop@');
  await authed('shop');
  const orderBody = {
    customer_name: 'زبون الاختبار', customer_surname: '', customer_phone: '0661234601',
    customer_address: 'Rue 12, Ben Fréha', customer_commune: 'Ben Freha',
    customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1200, prep_minutes: 20,
  };
  r = await req('shop', 'POST', '/api/orders', orderBody);
  check('#23 order to newly-added commune Ben Freha accepted', r.status === 200 && r.data.status === 'searching', JSON.stringify(r.data));
  const orderA = r.data.id;
  const deliveryA = r.data.delivery_amount;
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234602', customer_commune: 'Paris' });
  check('#23 out-of-Oran commune still rejected', r.status === 400 && r.data.error === 'INVALID_INPUT', JSON.stringify(r.data));
  // second shop registers in a newly-added commune
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Ben Freha Shop', email: 'admin22-shop2@blancoo.dz', phone: '0550111444', password: 'Admin22Shop@',
    trade_name: 'Ben Freha SARL', shop_name: 'BenFreha', street: 'Rue Principale', commune: 'Ben Freha',
    lat: 35.7010, lng: -0.6100, register_number: '16/00-5566778', specialty: 'fastfood',
  }, { captcha: true });
  check('#23 shop registration in Ben Freha accepted', r.status === 200, JSON.stringify(r.data));
  // #21: the admin got an email about the new shop waiting for approval
  check('#21 email alert: new shop approval', outboxHas('admin22@blancoo.dz', 'nouvelle boutique'), 'no boutique mail in outbox');

  // 3. register + approve two couriers (documents validated as real images)
  const docs = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
    .map(kind => ({ kind, data: jpegB64 }));
  for (const [role, email, name, phone, commune] of [
    ['courier1', 'admin22-courier1@blancoo.dz', 'Admin Livreur Un', '0550333661', undefined],
    ['courier2', 'admin22-courier2@blancoo.dz', 'Admin Livreur Deux', '0550333662', 'ben_freha'],
  ]) {
    r = await req('anon', 'POST', '/api/register', {
      role: 'courier', name, email, phone, password: 'Admin22Cour@', vehicle: 'motorbike', documents: docs, commune,
    }, { captcha: true });
    check(`register ${role}`, r.status === 200, JSON.stringify(r.data));
    const cu = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === email);
    await req('admin', 'POST', `/api/admin/accounts/${cu.id}/decide`, { action: 'approve' });
    await loginAs(role, email, 'Admin22Cour@');
    await authed(role);
  }
  // #23: courier commune key ben_freha maps to the Railway name 'Ben Freha'
  {
    const db = new DatabaseSync(DB, { readOnly: true });
    const row = db.prepare("SELECT commune FROM couriers WHERE user_id=(SELECT id FROM users WHERE email='admin22-courier2@blancoo.dz')").get();
    db.close();
    check('#23 courier commune key ben_freha -> Ben Freha', row?.commune === 'Ben Freha', JSON.stringify(row));
  }
  // #21: the admin got an email about the new courier waiting for approval
  check('#21 email alert: new courier approval', outboxHas('admin22@blancoo.dz', 'nouveau livreur'), 'no livreur mail in outbox');
  // #21: Telegram is skipped (logged) when no token is configured
  {
    const tg = await notifyTelegram('test — should be skipped');
    check('#21 Telegram skipped without token', tg.sent === false && tg.skipped === true, JSON.stringify(tg));
  }

  // 4. #8 — order A is searching at creation (auto-dispatch); courier1
  // accepts, admin cancels, then deletes
  r = await req('admin', 'GET', `/api/admin/orders/${orderA}`);
  check('order A is searching (auto-dispatch)', r.status === 200 && r.data.order.status === 'searching', JSON.stringify(r.data.order?.status));
  await req('courier1', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  await req('courier1', 'POST', '/api/courier/online', { online: true });
  r = await req('courier1', 'POST', `/api/courier/orders/${orderA}/accept`);
  check('courier1 accepts order A', r.status === 200, JSON.stringify(r.data));
  // scope split: the order has a courier, so it shows in BOTH scopes
  r = await req('admin', 'GET', '/api/admin/orders?scope=courier');
  check('#8 scope=courier lists the assigned order', r.status === 200 && r.data.items.some(o => o.id === orderA), JSON.stringify(r.data.items.map(o => o.number)));
  r = await req('admin', 'GET', '/api/admin/orders?scope=shop');
  check('#8 scope=shop lists the order too', r.status === 200 && r.data.items.some(o => o.id === orderA));
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/cancel`, { reason: 'Support request — courier problem' });
  check('#8 admin cancels order A', r.status === 200, JSON.stringify(r.data));
  // auto-removal: the courier board no longer offers it, and it shows as cancelled
  r = await req('courier1', 'GET', '/api/courier/board');
  check('#8 cancelled order is not offered any more', r.status === 200 && !r.data.offers.some(o => o.id === orderA));
  check('#8 cancelled order shows as cancelled in the courier app', r.status === 200 && r.data.own.some(o => o.id === orderA && o.status === 'cancelled'), JSON.stringify(r.data.own.map(o => o.status)));
  r = await req('shop', 'GET', '/api/orders');
  check('#8 cancelled order shows as cancelled in the shop app', r.status === 200 && r.data.items.some(o => o.id === orderA && o.status === 'cancelled'));
  // delete removes it from everywhere
  r = await req('admin', 'POST', `/api/admin/orders/${orderA}/delete`, {});
  check('#8 admin deletes cancelled order A', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${orderA}`);
  check('#8 deleted order is gone (admin detail 404)', r.status === 404, JSON.stringify(r.data));
  r = await req('courier1', 'GET', '/api/courier/orders');
  check('#8 deleted order is gone from the courier app', r.status === 200 && !r.data.items.some(o => o.id === orderA));
  r = await req('shop', 'GET', '/api/orders');
  check('#8 deleted order is gone from the shop app', r.status === 200 && !r.data.items.some(o => o.id === orderA));
  // 22 Dec 2026 (note #25) SUPERSEDES the old #8 rule below: an ACTIVE
  // non-delivered order CAN now be deleted outright (no cancel first);
  // only a DELIVERED order is refused. Order B is assigned (active), so
  // the delete must succeed and the order must disappear everywhere.
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234603', customer_commune: 'Bir El Djir' });
  const orderB = r.data.id;
  // (auto-dispatch: order B is searching at creation — no admin approval)
  await req('courier1', 'POST', `/api/courier/orders/${orderB}/accept`);
  // scope=courier lists order B (and only courier orders) — checked
  // BEFORE the delete, since the delete removes B from every scope.
  r = await req('admin', 'GET', '/api/admin/orders?scope=courier');
  check('#8 scope=courier only returns courier orders', r.status === 200 && r.data.items.length > 0 && r.data.items.every(o => o.courier_id), JSON.stringify(r.data.items.map(o => o.number)));
  r = await req('admin', 'POST', `/api/admin/orders/${orderB}/delete`, {});
  check('#25 active assigned order CAN be deleted (no cancel first)', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${orderB}`);
  check('#25 deleted active order is gone (admin detail 404)', r.status === 404, JSON.stringify(r.data));

  // 5. #10 — deliver order C end to end, then check the money breakdown
  r = await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234604', customer_commune: 'Bir El Djir' });
  const orderC = r.data.id;
  const deliveryC = r.data.delivery_amount;
  // (auto-dispatch: order C is searching at creation — no admin approval)
  await req('courier2', 'POST', `/api/courier/orders/${orderC}/accept`);
  // Stage 1 (D-05): arrived_shop is GPS-gated (200 m) — at the shop.
  for (const stage of ['arrived_shop', 'picked_up']) {
    await req('courier2', 'POST', `/api/courier/orders/${orderC}/stage`, { stage, lat: SHOP_GPS.lat, lng: SHOP_GPS.lng });
  }
  await req('courier2', 'POST', `/api/courier/orders/${orderC}/stage`, { stage: 'arrived_customer', lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  r = await req('courier2', 'POST', `/api/courier/orders/${orderC}/deliver-photo`, { dataBase64: pngB64 });
  check('order C delivered with photo', r.status === 200 && r.data.status === 'delivered', JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/admin/orders/${orderC}/money`);
  check('#10 money: shop price = food, delivery price = fee, profit automatic at delivery',
    r.status === 200 && r.data.food_amount === 1200 && r.data.delivery_amount === deliveryC && r.data.total_amount === 1200 + deliveryC
    && r.data.kept_blancoo === deliveryC && r.data.settlement_status === 'unpaid', JSON.stringify(r.data));
  // 22 Dec 2026 (note #25): order B is DELETED by the #25 edit above, so
  // it cannot serve as the "pending order" here any more — a fresh
  // searching order (never assigned) plays that role instead.
  const orderD = (await req('shop', 'POST', '/api/orders', { ...orderBody, customer_phone: '0661234605', customer_commune: 'Bir El Djir' })).data.id;
  check('#10 money on a pending order has no settlement yet',
    (await req('admin', 'GET', `/api/admin/orders/${orderD}/money`)).data.settlement_status === null);
  // 21 Dec 2026 (#10 profit is AUTOMATIC): the fee is already kept at
  // delivery, so a manual keep_fee for the same fee must NOT double-count
  // — the OVERPAY guard rejects it, and the money card keeps showing it.
  {
    const st = await req('admin', 'GET', '/api/admin/settlements');
    const orderCDetail = await req('admin', 'GET', `/api/admin/orders/${orderC}`);
    const row = st.data.items.find(s => s.order_number === orderCDetail.data.order.number);
    check('settlement row exists for order C', !!row, JSON.stringify(st.data.items.map(s => s.order_number)));
    check('settlement row already shows the automatic profit', row && row.kept_blancoo === deliveryC, JSON.stringify(row));
    r = await req('admin', 'POST', `/api/admin/settlements/${row.id}/record`, { idempotency_key: 'admin22-keepfee-c', kind: 'keep_fee', amount: deliveryC, note: 'test' });
    check('manual keep_fee on top of the automatic profit is rejected (no double-count)', r.status === 400 && r.data.error === 'OVERPAY', JSON.stringify(r.data));
    r = await req('admin', 'GET', `/api/admin/orders/${orderC}/money`);
    check('#10 money: kept_blancoo still shows the automatic profit', r.status === 200 && r.data.kept_blancoo === deliveryC, JSON.stringify(r.data));
    check('#10 money on unknown order 404', (await req('admin', 'GET', '/api/admin/orders/nope/money')).status === 404);
  }

  // 6. #11 — documents listing, couriers + shops
  r = await req('admin', 'GET', '/api/admin/documents?role=courier');
  const c1 = r.data.couriers.find(c => c.email === 'admin22-courier1@blancoo.dz');
  check('#11 courier documents: 9 kinds listed for courier1', r.status === 200 && c1 && c1.documents.length === 9 && c1.name === 'Admin Livreur Un' && c1.phone === '0550333661', JSON.stringify(c1));
  check('#11 courier document urls serve under /api/files/', c1 && c1.documents.every(d => d.url.startsWith('/api/files/')));
  r = await req('shop', 'POST', '/api/documents', { dataBase64: jpegB64 });
  check('shop uploads its register document', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/admin/documents?role=shop');
  const sh = r.data.shops.find(s => s.email === 'admin22-shop@blancoo.dz');
  check('#11 shop documents: register document listed with name + phone', r.status === 200 && sh && sh.register_document_url && sh.register_document_url.startsWith('/api/files/') && sh.shop_name === 'Admin22' && sh.phone === '0550111333', JSON.stringify(sh));
  r = await req('courier1', 'GET', '/api/admin/documents');
  check('#11 documents list is admin-only', r.status === 403, JSON.stringify(r.data));

  // 7. #12 — invite a new admin, accept with own password, log in; old admin untouched
  r = await req('admin', 'POST', '/api/admin/invites', { email: 'newadmin22@blancoo.dz' });
  check('#12 admin creates invite', r.status === 200 && r.data.id && r.data.link && r.data.link.includes('/api/admin-invite/accept?token='), JSON.stringify(r.data));
  const inviteLink = r.data.link;
  const inviteToken = new URL(inviteLink).searchParams.get('token');
  r = await req('admin', 'POST', '/api/admin/invites', { email: 'newadmin22@blancoo.dz' });
  check('#12 duplicate pending invite rejected', r.status === 409, JSON.stringify(r.data));
  r = await req('admin', 'POST', '/api/admin/invites', { email: 'admin22@blancoo.dz' });
  check('#12 invite for an existing account rejected', r.status === 409, JSON.stringify(r.data));
  {
    const fres = await fetch(BASE + `/api/admin-invite/accept?token=${inviteToken}`);
    const text = await fres.text();
    check('#12 invite link serves the accept form', fres.status === 200 && text.includes('Devenir administrateur Blancoo') && text.includes('newadmin22@blancoo.dz'), `status=${fres.status}`);
    const bad = await fetch(BASE + '/api/admin-invite/accept?token=' + '0'.repeat(48));
    check('#12 bad invite token -> 400 page', bad.status === 400);
    const formRes = await fetch(BASE + '/api/admin-invite/accept', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: inviteToken, name: 'Second Admin', password: 'SecondAdmin22!' }).toString(),
    });
    const formText = await formRes.text();
    check('#12 invitee sets their OWN password, account created', formRes.status === 200 && formText.includes('Compte administrateur créé'), `status=${formRes.status}`);
    const reuse = await fetch(BASE + '/api/admin-invite/accept', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: inviteToken, name: 'Second Admin', password: 'SecondAdmin22!' }).toString(),
    });
    check('#12 invite token is single-use', reuse.status === 400);
  }
  await loginAs('admin2', 'newadmin22@blancoo.dz', 'SecondAdmin22!');
  await authed('admin2');
  r = await req('admin2', 'GET', '/api/me');
  check('#12 new admin logs in as admin', r.status === 200 && r.data.user.role === 'admin' && !!r.data.user.twofa_enabled, JSON.stringify(r.data.user));
  // the ORIGINAL admin login still works after the invite flow
  await loginAs('admin', 'admin22@blancoo.dz', 'Admin22Pass!');
  await authed('admin');
  r = await req('admin', 'GET', '/api/admin/invites');
  check('#12 invite list shows the used invite', r.status === 200 && r.data.items.some(x => x.email === 'newadmin22@blancoo.dz' && x.used === 1), JSON.stringify(r.data.items));

  // 8. #19 — AI support chat: known problems get rule-based replies, unknown escalates
  r = await req('courier1', 'POST', '/api/support/chat', { role: 'courier', problem: 'Pas de localisation', message: 'je ne vois pas ma position' });
  check('#19 courier no-location -> GPS reply, no escalate', r.status === 200 && r.data.escalate === false && /GPS/.test(r.data.reply), JSON.stringify(r.data));
  r = await req('courier1', 'POST', '/api/support/chat', { role: 'courier', problem: 'Problème avec le vélo ou la voiture', message: 'ma moto ne démarre plus' });
  check('#19 courier vehicle problem -> reply, no escalate', r.status === 200 && r.data.escalate === false && /5 annulations|annuler/.test(r.data.reply), JSON.stringify(r.data));
  r = await req('courier1', 'POST', '/api/support/chat', { role: 'courier', problem: 'مشكلة مع الزبون', message: 'الزبون لا يرد' });
  check('#19 courier customer problem in Arabic -> Arabic reply', r.status === 200 && r.data.escalate === false && /[\u0600-\u06FF]/.test(r.data.reply), JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/support/chat', { role: 'shop', problem: 'Livreur en retard', message: 'le livreur est en retard' });
  check('#19 shop courier-late -> reply about the search/assign', r.status === 200 && r.data.escalate === false && /livreur/.test(r.data.reply), JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/support/chat', { role: 'shop', problem: 'Montant incorrect', message: 'le montant est faux' });
  check('#19 shop wrong amount -> 55 DA/km reply', r.status === 200 && r.data.escalate === false && /55/.test(r.data.reply) && /250/.test(r.data.reply), JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/support/chat', { role: 'shop', problem: 'xyzzy', message: 'blabla unknown problem' });
  check('#19 unknown problem -> escalate true', r.status === 200 && r.data.escalate === true && typeof r.data.reply === 'string' && r.data.reply.length > 0, JSON.stringify(r.data));
  const escalatedId = r.data.ticket_id;
  // #21: the escalation emailed the admin
  check('#21 email alert: support escalation', outboxHas('admin22@blancoo.dz', 'agent réel'), 'no escalation mail in outbox');
  // #20/#19: admin threads list shows the chats, with the escalated one open
  r = await req('admin', 'GET', '/api/admin/support');
  check('#19/#20 admin support threads list the AI chats', r.status === 200 && r.data.total >= 6 && r.data.items.some(x => x.id === escalatedId && x.status === 'open'), JSON.stringify(r.data.items.map(x => [x.kind, x.status])));
  r = await req('admin', 'POST', `/api/admin/support/${escalatedId}/reply`, { body: 'Bonjour, un agent s’en occupe.' });
  check('#19 admin replies to the thread', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'GET', `/api/support/tickets/${escalatedId}/messages`);
  check('#19 admin reply is stored on the thread', r.status === 200 && r.data.messages.some(m => m.sender_role === 'admin' && /agent s’en occupe/.test(m.body)), JSON.stringify(r.data.messages.map(m => m.sender_role)));
  r = await req('courier1', 'POST', `/api/admin/support/${escalatedId}/reply`, { body: 'hi' });
  check('#19 admin support reply is admin-only', r.status === 403, JSON.stringify(r.data));
  r = await req('shop', 'POST', '/api/support/chat', { role: 'shop', problem: '', message: '' });
  check('#19 empty chat -> 400', r.status === 400, JSON.stringify(r.data));

  // 9. #21 — a human support ticket also emails the admin
  r = await req('courier1', 'POST', '/api/support/tickets', { subject: 'Probleme commande', message: 'besoin d’aide', kind: 'order' });
  check('courier opens a human ticket', r.status === 200 && r.data.id, JSON.stringify(r.data));
  check('#21 email alert: new support ticket', outboxHas('admin22@blancoo.dz', 'demande de support'), 'no support mail in outbox');
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? '\nALL NOTES-21DEC-ADMIN CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
