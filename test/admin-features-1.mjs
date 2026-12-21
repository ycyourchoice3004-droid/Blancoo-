// Admin Features-1 — VM render tests for the round-3 features, 20 Dec 2026.
// Runs the real public/app.js in node:vm with a minimal DOM stub, as an
// ADMIN user, and proves:
//  1. index.html loads the JS/CSS with a version query (?v=20261221-admin-restyle),
//     with a comment telling the next editor to bump it on every change;
//  2. the login screen has a SEPARATE hopping rabbit (mascot.webp embedded
//     as a data URI — the hero image is untouched) with a tap handler that
//     adds the bigger-hop class;
//  3. the single map is split into TWO nav sections — خريطة المندوبين and
//     خريطة المحلات — each a full-screen Oran map with pins, filter chips,
//     a list panel and a legend, from the real /api/admin/map response:
//     couriers only when the server stored a real GPS position, shops only
//     as approved (no open/closed is invented — the endpoint has no such
//     field, so the shops view shows مقبول and filters by commune);
//  4. clicking a courier pin/row opens a MODAL POPUP (model shop-modal
//     pattern) with the courier's real details, and its foot button goes
//     to the full couriers view; the popup shows no invented distance,
//     time or amounts (the endpoint has none);
//  5. the alerts view is split like the model — تنبيهات المحلات alone and
//     تنبيهات المندوبين alone — from the real tickets data (role field);
//     each alert's main title is its real kind (مشكلة طلب / مشكلة زبون),
//     any other kind keeps its real subject as the title, and the
//     notifications inbox below is unchanged.
// Read-only: no server, no DB, no network — the fetch stub answers.
import fs from 'node:fs';
import vm from 'node:vm';

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`);
  if (!ok) failures++;
};

const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const styleCss = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

// ---- static checks ----
check('index.html loads /app.js with ?v=20261221-admin-restyle', indexHtml.includes('/app.js?v=20261221-admin-restyle'));
check('index.html loads /style.css with ?v=20261221-admin-restyle', indexHtml.includes('/style.css?v=20261221-admin-restyle'));
check('index.html has no unversioned /app.js or /style.css ref',
  !/src="\/app\.js"/.test(indexHtml) && !/href="\/style\.css"/.test(indexHtml));
check('index.html tells the next editor to bump ?v= on every change',
  /bump \?v= on EVERY public\/ front-end change/.test(indexHtml));
check('index.html has the modal root', indexHtml.includes('<div id="modal-root"></div>'));

// 2. rabbit
check('rabbit element exists on the login screen (data-action, no inline handler)',
  appJs.includes('class="login-rabbit"') && appJs.includes("act('rabbitHop')"));
check('rabbit hop classes + tap handler present',
  appJs.includes("window.rabbitHop") && appJs.includes("classList.add('hop-big')")
  && appJs.includes("classList.remove('hop-big')") && /animationend/.test(appJs));
check('rabbit hop keyframes in style.css',
  /@keyframes rabbitHop/.test(styleCss) && /@keyframes rabbitBig/.test(styleCss) && /\.login-rabbit\s*\{/.test(styleCss));
const rabbitMatch = appJs.match(/RABBIT_IMG = 'data:image\/webp;base64,([A-Za-z0-9+/=]+)'/);
check('rabbit is a base64 data URI (text-pushable, no binary asset needed)', !!rabbitMatch);
if (rabbitMatch) {
  const buf = Buffer.from(rabbitMatch[1], 'base64');
  check('embedded rabbit bytes are a real WebP (RIFF…WEBP)',
    buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP');
  check('embedded rabbit is the small mascot (<= 150 KB)', buf.length <= 150 * 1024, `${buf.length} bytes`);
}
check('hero image is still referenced untouched (never cut apart)',
  appJs.includes('src="/blancoo-admin-hero.webp"'));

// 3. two maps
check('nav has two map pills (map + shopsMap)',
  appJs.includes("pillBtn('map', t('mapCouriers')") && appJs.includes("pillBtn('shopsMap', t('mapShops'))"));
check('both map views exist and render() routes them',
  appJs.includes('async function adminMapCouriers()') && appJs.includes('async function adminMapShops()')
  && appJs.includes("if (VIEW === 'map') return adminMapCouriers();")
  && appJs.includes("if (VIEW === 'shopsMap') return adminMapShops();"));
check('mapShops i18n exists in both languages',
  (appJs.match(/mapShops: '/g) || []).length === 2);
check('map filters are delegated data-actions (mapFilter in ACTIONS)',
  appJs.includes("act('mapFilter', 'couriers'") && appJs.includes("act('mapFilter', 'shops'")
  && /const ACTIONS = \{[\s\S]*?mapFilter[\s\S]*?\};/.test(appJs));
check('courier pins only when the server stored GPS (lat != null guard)',
  /d\.couriers\.filter\(c => c\.lat != null\)/.test(appJs));
check('shops map shows the real stored status (approved) and filters by commune',
  appJs.includes("pill('approved')") && appJs.includes("s.commune === MAP_SHOP_FILTER"));
check('shops map invents no open/closed state',
  !/adminMapShops[\s\S]*?st_open|adminMapShops[\s\S]*?st_closed/.test(appJs));

// 4. courier popup
check('courier popup uses the model modal pattern (openModal/closeModal/modal-root)',
  appJs.includes('function openModal(html)') && appJs.includes('function closeModal()')
  && appJs.includes("act('closeModal')") && appJs.includes("window.mapCourierPopup"));
check('courier pin click opens the popup (not the old below-map detail card)',
  /mk\.on\('click', \(\) => mapCourierPopup\(c\.id\)\)/.test(appJs) && !appJs.includes('map-detail'));
check('courier list rows open the same popup',
  appJs.includes("act('mapCourierPopup', c.id)"));
check('popup foot has the full-details button going to the couriers view',
  appJs.includes("act('mapCourierFull')") && appJs.includes("t('viewFullDetails')")
  && /mapCourierFull = \(\) => \{ closeModal\(\); go\('couriers'\); \}/.test(appJs));
check('modal CSS present (.overlay + .modal + head/body/foot)',
  /\.overlay\s*\{/.test(styleCss) && /\.modal\s*\{/.test(styleCss)
  && /\.modal-head\s*\{/.test(styleCss) && /\.modal-body\s*\{/.test(styleCss) && /\.modal-foot\s*\{/.test(styleCss));
check('map list panel CSS present', /\.map-panel\s*\{/.test(styleCss) && /\.map-row\s*\{/.test(styleCss));

// 5. alerts split
check('alerts columns exist (shopAlerts + courierAlerts, both languages)',
  (appJs.match(/shopAlerts: '/g) || []).length === 2 && (appJs.match(/courierAlerts: '/g) || []).length === 2);
check('alerts split filters the real tickets by role',
  appJs.includes("tickets.filter(x => x.role === 'merchant')")
  && appJs.includes("tickets.filter(x => x.role === 'courier')")
  && appJs.includes("await api('/api/support/tickets')"));
check('alert main title comes from the real kind (order/customer), other kinds keep their subject',
  appJs.includes("x.kind === 'customer' ? t('problemCustomer')")
  && appJs.includes("x.kind === 'order' ? t('problemOrder')")
  && appJs.includes(": (x.subject || '')"));
check('alerts columns CSS present', /\.alerts-cols\s*\{/.test(styleCss) && /\.alerts-col-head\s*\{/.test(styleCss));
check('inbox (mark-read) is unchanged below the columns',
  appJs.includes("act('markRead', n.id)") && appJs.includes("act('markAllRead')") && appJs.includes("t('inboxTitle')"));

check('served app.js has 0 inline onclick=" attributes', !/onclick="/.test(appJs));
check('no setInterval / polling in app.js', !/setInterval/.test(appJs));

// ---- VM render test ----
class El {
  constructor() {
    this.style = {}; this._html = ''; this.dataset = {}; this.value = '';
    this.files = []; this.children = []; this.textContent = ''; this.placeholder = '';
    this.hidden = false; this._listeners = {};
  }
  set innerHTML(v) { this._html = String(v); }
  get innerHTML() { return this._html; }
  setAttribute() {} getAttribute() { return null; }
  addEventListener(ev, fn) { (this._listeners[ev] ||= []).push(fn); }
  removeEventListener() {}
  appendChild(c) { this.children.push(c); return c; }
  querySelector() { return new El(); }
  querySelectorAll() { return []; }
  closest() { return null; }
  focus() {}
  requestSubmit() { (this._listeners.submit || []).forEach((fn) => fn({ preventDefault() {} })); }
  dispatch(ev, arg) { (this._listeners[ev] || []).forEach((fn) => fn(arg)); }
  get classList() { return { add() {}, remove() {}, toggle() {}, contains() { return false; } }; }
}

const els = new Map();
const getEl = (key) => { if (!els.has(key)) els.set(key, new El()); return els.get(key); };
const appEl = getEl('#app');
const setViewCalls = [];
const leafletStub = {
  map: () => { const m = { setView(latLng, zoom) { setViewCalls.push([latLng, zoom]); return m; } }; return m; },
  tileLayer: () => ({ addTo() {} }),
  marker: () => { const mk = { addTo() { return mk; }, bindPopup() { return mk; }, on() { return mk; }, openPopup() {} }; return mk; },
  circleMarker: () => { const mk = { addTo() { return mk; }, on() { return mk; }, bindPopup() { return mk; } }; return mk; },
  divIcon: () => ({}),
};
const tickets = [
  { id: 'tk_1', role: 'merchant', kind: 'order', subject: 'تأخر الطلب', status: 'open', created_at: 1797771500000 },
  { id: 'tk_2', role: 'courier', kind: 'customer', subject: 'الزبون غاضب', status: 'open', created_at: 1797771500000 },
  { id: 'tk_3', role: 'merchant', kind: 'other', subject: 'سؤال عام', status: 'closed', created_at: 1797771400000 },
];
const mapData = {
  couriers: [
    { id: 'c_1', name: 'مندوب الاختبار', phone: '0550000001', vehicle: 'motorbike', online: true, lat: 35.7, lng: -0.63, gps_age_sec: 45, color: 'green', current_order: { number: '#1003', status: 'assigned', commune: 'Bir El Djir' } },
    { id: 'c_2', name: 'مندوب بلا GPS', phone: '0550000002', vehicle: 'car', online: false, lat: null, lng: null, gps_age_sec: null, color: 'grey', current_order: null },
  ],
  shops: [
    { id: 's_1', name: 'مطعم الاختبار', trade_name: 'مطعم الاختبار', lat: 35.69, lng: -0.64, commune: 'Oran' },
    { id: 's_2', name: 'مخبزة النور', trade_name: 'مخبزة النور', lat: 35.71, lng: -0.62, commune: 'Bir El Djir' },
  ],
};
const fetchStub = async (url, opts = {}) => {
  const u = String(url);
  let data = { ok: true };
  if (u === '/api/me') data = { ok: true, user: { role: 'admin', name: 'Admin', csrf: 'vm-csrf' } };
  else if (u === '/api/admin/stats') data = { ok: true, ordersToday: 4, deliveredToday: 2, pendingOrders: 2, couriersOnline: 1, shopsPending: 1, couriersPending: 1, blancooFees: 770 };
  else if (u === '/api/admin/alerts') data = { ok: true, tickets: [], lowAcceptanceCouriers: [] };
  else if (u === '/api/admin/map') data = { ok: true, ...mapData };
  else if (u === '/api/notifications') data = { ok: true, unread: 1, items: [{ id: 'n_1', title: 'إشعار اختبار', body: 'طلب جديد للمراجعة', created_at: 1797771500000 }] };
  else if (u === '/api/support/tickets') data = { ok: true, items: tickets };
  else if (u.startsWith('/api/admin/accounts')) data = { ok: true, items: [] };
  return { ok: true, status: 200, json: async () => data };
};
const sandbox = {
  console, setTimeout, clearTimeout,
  document: {
    querySelector: (s) => getEl(s),
    querySelectorAll: () => [],
    getElementById: (id) => getEl('#' + id),
    addEventListener: () => {},
    createElement: () => new El(),
    documentElement: { lang: '', dir: '' },
    body: new El(),
  },
  addEventListener() {},
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  navigator: { userAgent: 'vm-test' },
  fetch: fetchStub,
  alert: () => {},
  crypto: globalThis.crypto,
  URL: globalThis.URL,
  URLSearchParams: globalThis.URLSearchParams,
  L: leafletStub,
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(appJs, sandbox, { filename: 'app.js' });
const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));
await tick(250);

// 2. nav has both map items — ADMIN RESTYLE (21 Dec 2026): the admin nav
// moved from the top-bar pill row (#topnav) into the Starloom sidebar
// (#sidebar-nav); the check reads the sidebar now, same two sections.
const navHtml = getEl('#sidebar-nav').innerHTML;
check('sidebar nav shows خريطة المندوبين', navHtml.includes('خريطة المندوبين'), navHtml.slice(0, 300));
check('sidebar nav shows خريطة المحلات', navHtml.includes('خريطة المحلات'), navHtml.slice(0, 300));

// 5. alerts split renders shop tickets alone and courier tickets alone
sandbox.window.go('notif');
await tick(200);
const notifHtml = appEl.innerHTML;
const iShop = notifHtml.indexOf('تنبيهات المحلات');
const iCourier = notifHtml.indexOf('تنبيهات المندوبين');
const iOrderTicket = notifHtml.indexOf('تأخر الطلب');
const iCustTicket = notifHtml.indexOf('الزبون غاضب');
const iOtherTicket = notifHtml.indexOf('سؤال عام');
check('alerts view has both columns', iShop > -1 && iCourier > -1, notifHtml.slice(0, 300));
check('shop ticket is inside the shop column only',
  iShop > -1 && iOrderTicket > iShop && iOrderTicket < iCourier, `positions shop=${iShop} order=${iOrderTicket} courier=${iCourier}`);
check('courier ticket is inside the courier column only',
  iCourier > -1 && iCustTicket > iCourier, `positions courier=${iCourier} cust=${iCustTicket}`);
check('order-kind alert main title is مشكلة طلب (exactly once)',
  (notifHtml.match(/مشكلة طلب/g) || []).length === 1, notifHtml.slice(0, 600));
check('customer-kind alert main title is مشكلة زبون (exactly once)',
  (notifHtml.match(/مشكلة زبون/g) || []).length === 1, notifHtml.slice(0, 600));
check('other-kind alert keeps its real subject as the title (no invented kind title)',
  iOtherTicket > -1 && (notifHtml.match(/مشكلة/g) || []).length === 2, notifHtml.slice(0, 600));
check('inbox below the columns is unchanged (notification + mark-read button)',
  notifHtml.includes('إشعار اختبار') && notifHtml.includes('تعليم كمقروء'), notifHtml.slice(0, 600));

// 3. couriers map: only the courier with real GPS is shown
sandbox.window.go('map');
await tick(200);
const mapHtml = appEl.innerHTML;
check('couriers map title is خريطة المندوبين', mapHtml.includes('خريطة المندوبين'), mapHtml.slice(0, 300));
check('couriers map shows the courier with real GPS', mapHtml.includes('مندوب الاختبار'), mapHtml.slice(0, 600));
check('couriers map hides the courier with no GPS (no invented position)',
  !mapHtml.includes('مندوب بلا GPS'), mapHtml.slice(0, 600));
check('couriers map has status filter chips + legend',
  mapHtml.includes('متصل') && mapHtml.includes('غير متصل') && mapHtml.includes('في طلب'), mapHtml.slice(0, 600));
check('couriers map has the list panel', mapHtml.includes('المندوبون على الخريطة'), mapHtml.slice(0, 600));

// 3. shops map: approved shops only, no invented open/closed
sandbox.window.go('shopsMap');
await tick(200);
const shopsHtml = appEl.innerHTML;
check('shops map title is خريطة المحلات', shopsHtml.includes('خريطة المحلات'), shopsHtml.slice(0, 300));
check('shops map lists both approved shops', shopsHtml.includes('مطعم الاختبار') && shopsHtml.includes('مخبزة النور'), shopsHtml.slice(0, 600));
check('shops map shows the real stored status (مقبول), never open/closed',
  shopsHtml.includes('مقبول') && !shopsHtml.includes('مفتوح') && !shopsHtml.includes('مغلق'), shopsHtml.slice(0, 600));
check('shops map filters by commune', shopsHtml.includes('Bir El Djir'), shopsHtml.slice(0, 600));

// 3b. shop filter narrows the list to that commune only
sandbox.window.mapFilter('shops', 'Oran');
await tick(200);
const shopsOran = appEl.innerHTML;
check('commune filter shows only the Oran shop',
  shopsOran.includes('مطعم الاختبار') && !shopsOran.includes('مخبزة النور'), shopsOran.slice(0, 600));

// 3c. shop row pans the map to that shop
setViewCalls.length = 0;
sandbox.window.mapShopFocus('s_2');
check('shop row pans the map to the shop position',
  setViewCalls.some(([ll, z]) => ll[0] === 35.71 && ll[1] === -0.62 && z === 15), JSON.stringify(setViewCalls));

// 4. courier popup opens from the map, shows only real fields, closes again
sandbox.window.go('map');
await tick(200);
sandbox.window.mapCourierPopup('c_1');
const modalHtml = getEl('#modal-root').innerHTML;
check('courier popup opens as a modal with head + body + foot',
  modalHtml.includes('modal-head') && modalHtml.includes('modal-body') && modalHtml.includes('modal-foot'), modalHtml.slice(0, 400));
check('popup shows the courier name, phone, vehicle and current order',
  modalHtml.includes('مندوب الاختبار') && modalHtml.includes('0550000001')
  && modalHtml.includes('دراجة نارية') && modalHtml.includes('#1003'), modalHtml.slice(0, 600));
check('popup shows the real GPS position and its age',
  modalHtml.includes('35.7') && modalHtml.includes('-0.63') && modalHtml.includes('45'), modalHtml.slice(0, 600));
check('popup invents no distance/time/amounts',
  !modalHtml.includes('كم') && !modalHtml.includes('دج'), modalHtml.slice(0, 600));
check('popup foot has عرض التفاصيل الكاملة', modalHtml.includes('عرض التفاصيل الكاملة'), modalHtml.slice(0, 600));
sandbox.window.closeModal();
check('closeModal empties the modal root', getEl('#modal-root').innerHTML === '');

// 4b. full-details button closes the popup and opens the couriers view
sandbox.window.mapCourierPopup('c_1');
sandbox.window.mapCourierFull();
await tick(200);
check('full-details closes the popup and shows the couriers accounts view',
  getEl('#modal-root').innerHTML === '' && appEl.innerHTML.includes('المندوبون'), appEl.innerHTML.slice(0, 300));

console.log(failures === 0 ? 'ALL ADMIN-FEATURES-1 CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
