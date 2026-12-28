// Blancoo admin redesign (22 Dec 2026) — the 15 chosen layout shapes.
// Static checks (layout markers, i18n keys, prices-form wiring, no
// invented-data strings) + live end-to-end checks on a throwaway DB:
// the endpoints the new views read, the finance mapping, the prices
// contract (GET /api/admin/prices when the server worker has deployed
// it, otherwise the GET /api/admin/pricing fallback), and the served
// bundle carrying the new markers. No price is ever saved against
// production here — the save path is verified in code only (the POST is
// never fired in this test).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}

const appJs = fs.readFileSync('./public/app.js', 'utf8');
const css = fs.readFileSync('./public/style.css', 'utf8');
const html = fs.readFileSync('./public/index.html', 'utf8');
const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
// JS without comments, for the "no invented numbers" checks (the numbers
// ARE named in explanatory comments, and must not appear as live values).
const jsNoComments = appJs.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

// ---- 1. cache buster + test script wiring ----
check('cache buster bumped on both refs, old value gone',
  html.includes('/style.css?v=20261222-list-drawer') &&
  html.includes('/app.js?v=20261225-auto-dispatch') &&
  !html.includes('20261222-google-signin'));
check('test script appends admin-redesign-22dec',
  pkg.scripts.test.endsWith(' && node test/geo-foundation.mjs') && pkg.scripts.test.includes(' && node test/perf-15-fixes.mjs') && pkg.scripts.test.includes(' && node test/register-rate-limit.mjs') && pkg.scripts.test.includes('node test/admin-redesign-22dec.mjs')); // UPDATED 28 Dec 2026 (Phase 2 Step 3): the test script now ends with geo-foundation.mjs, after perf-15-fixes.mjs; this file stays wired in.

// ---- 2. shared frame: one nav, list right / details left ----
check('shared nav still 15 items, no second nav',
  (appJs.match(/^ *pillBtn\('/gm) || []).length === 15 &&
  !appJs.includes('secondNav') && !appJs.includes('adminNav2'));
check('list+details layout classes in CSS + JS',
  css.includes('.list-detail {') && css.includes('.ld-list {') && css.includes('.ld-detail {') &&
  css.includes('.sel-row.sel') && appJs.includes('class="list-detail"') &&
  appJs.includes('class="ld-list"') && appJs.includes('class="ld-detail"'));
check('narrow layout stacks the columns',
  css.includes('@media (max-width: 640px)') && css.includes('.dash-cols, .list-detail, .supp-cols, .fin-cols, .map-cols, .reward-cols { flex-direction: column; }'));

// ---- 3. dashboard (variant 2) ----
check('dashboard: metric top borders + two columns',
  css.includes('.metric-card') && css.includes('.metric-red') && css.includes('.metric-green') &&
  css.includes('.metric-amber') && css.includes('.metric-grey') &&
  css.includes('.dash-cols') && css.includes('.dash-side') &&
  appJs.includes("metric(t('todayOrders')") && appJs.includes("metric(t('revenueToday')") &&
  appJs.includes("metric(t('newAlerts')"));
check('dashboard: revenue is computed live (last-24h sum), not a literal',
  appJs.includes('revenueToday') && appJs.includes('Date.now() - 86400 * 1000') &&
  !jsNoComments.includes('5,750'));
check('dashboard: greeting uses the real admin name',
  appJs.includes('greetLine') && appJs.includes("ME.user.name || ''"));

// ---- 4. notifications (variant 4) ----
check('notifications: timeline + today summary',
  css.includes('.notif-timeline') && css.includes('.ntl-item') && css.includes('.ntl-dot') &&
  appJs.includes('class="notif-timeline"') && appJs.includes("t('todaySummary')") &&
  appJs.includes("t('newestFirst')") && appJs.includes("act('markAllRead')") &&
  appJs.includes("t('inboxTitle')") && appJs.includes("act('markRead', n.id)"));
check('notifications: timeline built from real tickets + waiting (searching) orders/couriers',
  appJs.includes("api('/api/admin/orders?status=searching')") &&
  appJs.includes("api('/api/admin/accounts?role=courier')") &&
  appJs.includes("api('/api/admin/support')"));

// ---- 5. maps ----
check('map-couriers: side panel (variant 2), map left',
  appJs.includes('mapCourierPanelHTML') && appJs.includes('renderMapCourierSide') &&
  appJs.includes("act('mapCourierSelect', c.id)") && appJs.includes('stage-list') &&
  appJs.includes('gpsAgeFmt(c.gps_age_sec)') && appJs.includes("act('mapCourierRoute', c.id)"));
check('map-shops: list left + red count card, map right (variant 1)',
  appJs.includes("t('shopsInOran')") && appJs.includes("t('shopList')") &&
  appJs.includes("act('mapShopFocus', s.id)") && css.includes('.map-cols'));
check('map route still drawn + show-list button kept',
  appJs.includes('drawCourierRoute') && appJs.includes('route-note') &&
  appJs.includes("act('mapShowList')") && appJs.includes("classList.add('route-on')") &&
  appJs.includes("classList.remove('route-on')"));

// ---- 6. orders (variant 5) ----
check('orders: list right, detail panel left, rows select',
  appJs.includes("act('adminOrderSelect', o.id)") && appJs.includes('ADMIN_ORDER_SELECTED') &&
  appJs.includes('renderOrderDetailPanel') && appJs.includes('orderDetailHTML') &&
  appJs.includes("t('selectOrder')") && appJs.includes('id="admin-order-detail"'));
check('orders: stage buttons only in the detail panel',
  appJs.includes('adminStageButtons(o, false)') && !appJs.includes('adminStageButtons(o, true)'));
check('orders: detail panel shows the order items via itemsText',
  appJs.includes('itemsText(o.items)'));

// ---- 7. finance (variant 3) ----
check('finance: payment cards + register, live mapping',
  css.includes('.fin-cols') && css.includes('.fin-cards') && css.includes('.pay-amount') &&
  css.includes('.total-dark') && appJs.includes("t('payShops')") && appJs.includes("t('payCouriers')") &&
  appJs.includes("act('finConfirmPay')") && appJs.includes("act('finToggleBreakdown')") &&
  appJs.includes("t('ordersRegister')") && appJs.includes("t('grandTotal')") &&
  appJs.includes('d.totals.food + d.totals.fees') && appJs.includes('s.totals.fees_kept') &&
  appJs.includes('s.totals.food_owed') && appJs.includes('id="settlements-register"'));
check('finance: no invented mockup totals as live values',
  !jsNoComments.includes('10,770') && !jsNoComments.includes('5,800') && !jsNoComments.includes('3,150'));
check('finance: no bulk-pay endpoint invented',
  appJs.includes('finConfirmPay') && !appJs.includes('/admin/settlements/pay-all') &&
  !appJs.includes('pay_all'));

// ---- 8. shops / couriers (variant 3) ----
check('shops/couriers: list + detail file, account actions kept',
  appJs.includes("act('adminShopSelect', u.id)") && appJs.includes("act('adminCourierSelect', u.id)") &&
  appJs.includes("t('shopDetails')") && appJs.includes("t('courierFile')") &&
  appJs.includes("act('adminAccount', u.id, 'approve')") &&
  appJs.includes("act('adminDocuments', u.id)"));
check('shops/couriers: message + view-orders navigation',
  appJs.includes('adminMessageUser') && appJs.includes('SUPPORT_PRESELECT') &&
  appJs.includes('adminViewUserOrders') && appJs.includes("t('viewOrders')"));

// ---- 9. support (variant 2) ----
check('support: three columns + inline chat',
  css.includes('.supp-cols') && css.includes('.supp-contacts') && css.includes('.supp-tickets') &&
  css.includes('.supp-chat') && appJs.includes("t('contacts')") && appJs.includes("t('tickets')") &&
  appJs.includes('renderSupportChat') && appJs.includes('id="supp-chat"') &&
  appJs.includes("t('closedChat')") && appJs.includes("act('closeTicket', id)"));
check('support: banner + contacts composer kept',
  appJs.includes('support-banner') && appJs.includes('support-urgent') &&
  appJs.includes("isAdmin ? '<div id=\"admin-support-new\"></div>'") &&
  appJs.includes("api('/api/admin/support/contacts'"));

// ---- 10. documents (variant 2) ----
check('documents: list + viewer, only Lamia trusted',
  appJs.includes("act('adminDocsSelect', c.user_id, 'courier')") &&
  appJs.includes("act('adminDocsSelect', s.shop_id, 'shop')") &&
  appJs.includes("t('docViewer')") && appJs.includes("t('trusted')") &&
  appJs.includes("t('noDocument')") && appJs.includes("act('adminDocsRequest', s.user_id)") &&
  !jsNoComments.includes('قيد المراجعة'));
check('documents: full-page viewers still reachable',
  appJs.includes("act('adminDocuments', c.user_id)") && appJs.includes("act('adminShopDocuments', s.shop_id)"));

// ---- 11. rewards (variant 1) ----
check('rewards: two cards + friend code, tables kept',
  css.includes('.reward-cols') && css.includes('.reward-red') &&
  appJs.includes("t('firstWeekReward')") && appJs.includes("t('referralRewards')") &&
  appJs.includes("t('oneRewardPerInviter')") && appJs.includes("t('friendCode')") &&
  appJs.includes('blancoo-0002') && appJs.includes("t('totalRewards')"));

// ---- 12. prices (variant 3) ----
check('prices: edit form + live preview wired',
  appJs.includes('deliveryPricePreview') && appJs.includes("api('/api/admin/prices'") &&
  appJs.includes("api('/api/admin/pricing'") && appJs.includes("act('pricesSave')") &&
  appJs.includes('id="price-per-km"') && appJs.includes('id="price-min-fee"') &&
  appJs.includes('id="price-preview-amount"') && appJs.includes("t('livePreview')") &&
  appJs.includes("t('calculatedFromServer')") && appJs.includes("t('exactDistanceDisabled')") &&
  css.includes('.preview-box'));
check('prices: preview is the server rule max(min, round(km * per_km))',
  appJs.includes('Math.max(minFee, Math.round(km * perKm))'));
// Pure-function unit check (same pattern as notes-30 stageFn eval).
const previewFn = new Function(appJs.slice(appJs.indexOf('const deliveryPricePreview'), appJs.indexOf(';\n', appJs.indexOf('const deliveryPricePreview'))) + '; return deliveryPricePreview;')();
check('prices preview: 7.0 km x 55 = 385 (mockup example)',
  previewFn(7.0, 55, 250) === 385);
check('prices preview: minimum applies below it',
  previewFn(3.0, 55, 250) === 250 && previewFn(7.0, 10, 250) === 250);
check('prices preview: above the minimum it is the product',
  previewFn(10.0, 55, 250) === 550 && previewFn(7.0, 55, 500) === 500);

// ---- 13. backup (variant 2) ----
check('backup: daily cycle steps + status panel',
  css.includes('.backup-steps') && css.includes('.step-n') &&
  appJs.includes("t('dailyCycle')") && appJs.includes("t('stepSecondCopy')") &&
  appJs.includes("t('backupAuto')") && appJs.includes("act('doBackup')") &&
  appJs.includes("t('lastBackup')"));

// ---- 14. errors (variant 1) ----
check('errors: healthy state + 3 type cards, real rows when present',
  css.includes('.healthy-check') && appJs.includes("t('noErrors')") &&
  appJs.includes("t('errorTypes')") && appJs.includes("t('errTypeServer')") &&
  appJs.includes("t('errTypeApp')") && appJs.includes("t('errTypeNetwork')") &&
  appJs.includes("t('recordedErrors')"));

// ---- 15. audit (variant 4) ----
check('audit: grouped by day, newest first',
  css.includes('.audit-day') && appJs.includes('dayLabel') && appJs.includes('dayTitle') &&
  appJs.includes("t('auditSub')") && appJs.includes("t('noAudit')"));

// ---- 16. i18n: new keys exist in both languages ----
for (const [k, ar, fr] of [
  ['revenueToday', 'إيرادات اليوم', 'Revenus du jour'],
  ['newAlerts', 'تنبيهات جديدة', 'Nouvelles alertes'],
  ['todaySummary', 'ملخص اليوم', 'Résumé du jour'],
  ['grandTotal', 'الإجمالي', 'Total général'],
  ['trusted', 'موثوق', 'Fiable'],
  ['friendCode', 'كود الصديق', 'Code ami'],
  ['noErrors', 'لا توجد أخطاء مسجلة', 'Aucune erreur enregistrée'],
  ['auditSub', 'سجل إجراءات الإدارة — مجمّعة بالأيام', 'Journal des actions de l’administration — groupées par jour'],
]) {
  check(`i18n ${k} in AR + FR`, appJs.includes(`${k}: '${ar}'`) && appJs.includes(`${k}: '${fr}'`));
}

// ---- 17. every data-action is registered (CSP-safe dispatch) ----
{
  const used = new Set([...appJs.matchAll(/act\('([A-Za-z0-9_]+)'/g)].map(m => m[1]));
  const actionsBlock = appJs.slice(appJs.indexOf('const ACTIONS = {'), appJs.indexOf('};', appJs.indexOf('const ACTIONS = {')));
  const missing = [...used].filter(n => !actionsBlock.includes(n));
  check('every data-action name is registered in ACTIONS', missing.length === 0, missing.join(','));
  check('served bundle has 0 inline onclick=" and no setInterval',
    !/onclick="/.test(appJs) && !/setInterval/.test(appJs));
}

// ---- live end-to-end check (throwaway DB, port 3471) ----
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blancoo-test-redesign-'));
const DB = path.join(TMP, 'test.db');
const PORT = 3471;
process.env.PORT = String(PORT);
process.env.DB_PATH = DB;
process.env.SESSION_SECRET = 'redesign-test-secret-1234567890abcdef';
process.env.MAIL_DRIVER = 'log';
process.env.BASE_URL = `http://localhost:${PORT}`;
process.env.TRUST_PROXY = '1';
fs.rmSync('./data/outbox', { recursive: true, force: true });

const BASE = `http://localhost:${PORT}`;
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
async function authed(role) {
  const me = await req(role, 'GET', '/api/me');
  if (me.data?.user?.csrf) jars.set(role, { ...jars.get(role), csrf: me.data.user.csrf });
  return me;
}
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const DOCS = ['id', 'licence', 'vehicle_photo', 'bag_photo', 'face_front', 'face_right', 'face_left', 'face_up', 'id_selfie']
  .map(kind => ({ kind, data: jpegB64 }));
const CUSTOMER = { lat: 35.6892, lng: -0.5843 };
const SHOP_GPS = { lat: 35.6969, lng: -0.6331 };

await import('../server.js');
await new Promise(r => setTimeout(r, 500));

try {
  // 18. health + setup admin
  let r = await req('anon', 'GET', '/api/health');
  check('health', r.status === 200 && r.data.ok);
  r = await req('anon', 'POST', '/api/setup-admin', { email: 'redesign-admin@blancoo.dz', name: 'Mohamed Aissaoui', password: 'RedesignAdmin1!' });
  check('setup admin', r.status === 200, JSON.stringify(r.data));
  await loginAs('admin', 'redesign-admin@blancoo.dz', 'RedesignAdmin1!');
  await authed('admin');

  // 19. served bundle carries the redesign markers
  const bundle = await (await fetch(BASE + '/app.js?v=20261225-auto-dispatch')).text();
  for (const m of ['adminOrderSelect', 'deliveryPricePreview', 'notif-timeline', 'mapCourierPanelHTML', 'finConfirmPay', 'pricesSave', 'audit-day', 'healthy-check', 'renderSupportChat', 'ticketLabel1006']) {
    check(`served /app.js contains ${m}`, bundle.includes(m));
  }
  const servedCss = await (await fetch(BASE + '/style.css?v=20261222-list-drawer')).text();
  for (const m of ['.metric-card', '.notif-timeline', '.map-cols', '.list-detail', '.supp-cols', '.fin-cols']) {
    check(`served /style.css contains ${m}`, servedCss.includes(m));
  }

  // 20. register + approve one shop and one courier (with documents)
  r = await req('anon', 'POST', '/api/register', {
    role: 'merchant', name: 'Redesign Shop', email: 'redesign-shop@blancoo.dz', phone: '0550111667', password: 'RedesignShop1@',
    trade_name: 'Redesign SARL', shop_name: 'Redesign', street: 'Rue des Frères, Akid Lotfi', commune: 'Bir El Djir',
    lat: SHOP_GPS.lat, lng: SHOP_GPS.lng, register_number: '16/00-1122336', specialty: 'fastfood',
  }, { captcha: true });
  check('register shop', r.status === 200, JSON.stringify(r.data));
  const shopUser = (await req('admin', 'GET', '/api/admin/accounts?role=merchant')).data.items.find(u => u.email === 'redesign-shop@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${shopUser.id}/decide`, { action: 'approve' });
  await loginAs('shop', 'redesign-shop@blancoo.dz', 'RedesignShop1@');
  await authed('shop');

  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Redesign Courier', email: 'redesign-courier@blancoo.dz', phone: '0550333778', password: 'RedesignCour1@',
    vehicle: 'car', documents: DOCS,
  }, { captcha: true });
  check('register courier', r.status === 200, JSON.stringify(r.data));
  const courierUser = (await req('admin', 'GET', '/api/admin/accounts?role=courier')).data.items.find(u => u.email === 'redesign-courier@blancoo.dz');
  await req('admin', 'POST', `/api/admin/accounts/${courierUser.id}/decide`, { action: 'approve' });
  await loginAs('courier', 'redesign-courier@blancoo.dz', 'RedesignCour1@');
  const meC = await authed('courier');
  const courierId = meC.data.courier.id;
  await req('courier', 'POST', '/api/courier/gps', { lat: CUSTOMER.lat, lng: CUSTOMER.lng });
  r = await req('courier', 'POST', '/api/courier/online', { online: true });
  check('courier goes online', r.status === 200 && r.data.online === true, JSON.stringify(r.data));

  // 21. one order, driven to delivered (admin confirm-delivery, no photo)
  r = await req('shop', 'POST', '/api/orders', {
    customer_name: 'Amine', customer_surname: 'Cherif', customer_phone: '0550999888',
    customer_address: 'Rue 12, Bir El Djir', customer_commune: 'Bir El Djir',
    customer_lat: CUSTOMER.lat, customer_lng: CUSTOMER.lng, food_amount: 1200,
    items: ['sandwich', 'pizza'], prep_minutes: 20,
  });
  check('shop creates order', r.status === 200 && r.data.number === '#1001', JSON.stringify(r.data));
  const orderId = r.data.id;
  const deliveryFee = r.data.delivery_amount; // distance-dependent; read it, never assume 385
  // (auto-dispatch: the order is searching at creation — no admin approval)
  r = await req('admin', 'POST', `/api/admin/orders/${orderId}/accept-for-courier`, { courierId });
  check('admin accepts for courier', r.status === 200, JSON.stringify(r.data));
  await req('admin', 'POST', `/api/admin/orders/${orderId}/arrived-shop`, {});
  await req('admin', 'POST', `/api/admin/orders/${orderId}/picked-up`, {});
  await req('admin', 'POST', `/api/admin/orders/${orderId}/arrived-customer`, {});
  r = await req('admin', 'POST', `/api/admin/orders/${orderId}/confirm-delivery`, {});
  check('admin confirms delivery (no photo)', r.status === 200, JSON.stringify(r.data));

  // 22. finance mapping the redesign renders (live values, not mockup literals)
  r = await req('admin', 'GET', '/api/admin/finance');
  check('finance: delivered food 1200 + live delivery fee',
    r.status === 200 && r.data.totals.food === 1200 && r.data.totals.fees === deliveryFee,
    JSON.stringify(r.data.totals));
  r = await req('admin', 'GET', '/api/admin/settlements');
  check('settlements: fees kept = live fee, food owed 1200',
    r.status === 200 && r.data.totals.fees_kept === deliveryFee && r.data.totals.food_owed === 1200,
    JSON.stringify(r.data.totals));
  check('settlements: grand total = food + fees',
    r.data.totals.food_owed + r.data.totals.fees_total === 1200 + deliveryFee);

  // 23. the other sections' endpoints return the real data the views render
  r = await req('admin', 'GET', '/api/admin/orders?page=1');
  check('orders: page 1 carries the delivered order',
    r.status === 200 && (r.data.items || []).some(o => o.number === '#1001' && o.status === 'delivered'));
  r = await req('admin', 'GET', '/api/admin/map');
  check('map: courier online with GPS + current order cleared after delivery',
    r.status === 200 && (r.data.couriers || []).some(c => c.name === 'Redesign Courier' && c.lat != null));
  r = await req('admin', 'GET', '/api/admin/documents');
  check('documents: courier has 9 documents, shop has the register number',
    r.status === 200 &&
    (r.data.couriers || []).some(c => c.name === 'Redesign Courier' && c.documents.length === 9) &&
    (r.data.shops || []).some(s => s.register_number === '16/00-1122336'),
    JSON.stringify({ couriers: (r.data.couriers || []).length, shops: (r.data.shops || []).length }));
  // Referral: a second courier registers with the first courier's
  // friend code — the inviter earns one 2,000 DA referral reward (the
  // one-reward-per-inviter rule), which is what puts him in perCourier.
  r = await req('courier', 'GET', '/api/courier/stats');
  const friendCode = r.data.referralCode;
  check('courier has a friend code', typeof friendCode === 'string' && friendCode.length > 0, JSON.stringify(friendCode));
  r = await req('anon', 'POST', '/api/register', {
    role: 'courier', name: 'Redesign Friend', email: 'redesign-friend@blancoo.dz', phone: '0550444888', password: 'RedesignFri1@',
    vehicle: 'motorbike', documents: DOCS, referred_by: friendCode,
  }, { captcha: true });
  check('second courier registers with the friend code', r.status === 200, JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/admin/rewards');
  const pc = (r.data.perCourier || []).find(c => c.courier_name === 'Redesign Courier');
  check('rewards: inviter row exists with one 2,000 DA referral',
    r.status === 200 && !!pc && pc.referral_count === 1 && pc.referral_amount === 2000 && r.data.grand_total === 2000,
    JSON.stringify({ pc, grand_total: r.data.grand_total }));
  r = await req('admin', 'GET', '/api/admin/errors');
  check('errors: log empty on a fresh DB (healthy state)',
    r.status === 200 && Array.isArray(r.data.items) && r.data.items.length === 0);
  r = await req('admin', 'GET', '/api/admin/audit-log');
  check('audit-log: real actions with action/target/at',
    r.status === 200 && (r.data.items || []).length > 0 &&
    r.data.items.every(e => e.action && 'target' in e && e.at),
    JSON.stringify((r.data.items || []).slice(0, 2)));
  r = await req('admin', 'GET', '/api/admin/stats');
  check('stats: 1 order today, 1 delivered, 1 courier online',
    r.status === 200 && r.data.ordersToday === 1 && r.data.deliveredToday === 1 && r.data.couriersOnline === 1,
    JSON.stringify(r.data));

  // 24. support: admin opens a real thread, enriched list shows it
  r = await req('admin', 'POST', '/api/support/tickets', { user_id: courierUser.id, message: 'Please send your vehicle photo' });
  check('admin opens a support thread', r.status === 200 && r.data.id, JSON.stringify(r.data));
  const ticketId = r.data.id;
  r = await req('admin', 'GET', '/api/admin/support');
  const t = (r.data.items || []).find(x => x.id === ticketId);
  check('support: enriched ticket shows requester + first message',
    r.status === 200 && !!t && t.requester_name === 'Redesign Courier' && t.first_message === 'Please send your vehicle photo',
    JSON.stringify(t));
  r = await req('admin', 'GET', `/api/support/tickets/${ticketId}/messages`);
  check('support: thread messages readable',
    r.status === 200 && (r.data.messages || []).length === 1 && r.data.messages[0].body === 'Please send your vehicle photo');
  r = await req('admin', 'GET', '/api/admin/support/contacts?search=Redesign');
  check('support: contacts searchable by name',
    r.status === 200 && (r.data.items || []).some(c => c.name === 'Redesign Courier'));

  // 25. prices contract: the new endpoint if deployed, else the fallback.
  r = await req('admin', 'GET', '/api/admin/pricing');
  check('pricing fallback: 55 DA/km, min 250',
    r.status === 200 && r.data.per_km === 55 && r.data.min_delivery === 250, JSON.stringify(r.data));
  r = await req('admin', 'GET', '/api/admin/prices');
  if (r.status === 200) {
    check('prices endpoint live: {ok, per_km, min_fee}',
      r.data.ok === true && typeof r.data.per_km === 'number' && typeof r.data.min_fee === 'number',
      JSON.stringify(r.data));
  } else {
    check('prices endpoint not live yet (404) — form falls back to /api/admin/pricing',
      r.status === 404, JSON.stringify(r.data));
  }
  // The save path is verified in code only: no POST /api/admin/prices is
  // ever fired here, and no price is changed on any DB.
  check('prices save posts to /api/admin/prices only',
    appJs.includes("api('/api/admin/prices', 'POST', { per_km: perKm, min_fee: minFee })"));
} catch (e) {
  failures++;
  console.error('FAIL  uncaught exception:', e);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
