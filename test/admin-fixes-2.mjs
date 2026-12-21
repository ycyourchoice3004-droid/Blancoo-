// Admin Fixes-2 — VM render tests for the round-2 fixes, 20 Dec 2026.
// Runs the real public/app.js in node:vm with a minimal DOM stub, as an
// ADMIN user, and proves:
//  1. index.html loads the JS/CSS with a version query (?v=20261221-admin-restyle),
//     with a comment telling the next editor to bump it on every change;
//  2. pressing Enter in the in-page #admin-order-search runs the search
//     exactly once (a non-Enter key runs nothing);
//  3. the errors view uses the same .audit-row flex layout as the audit
//     view, with the date in its own dir="ltr" nowrap .audit-date element
//     (full day shown, no invisible U+200F marks).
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
check('app.js wires Enter on #admin-order-search', appJs.includes("$('#admin-order-search')")
  && /admin-order-search'\)[\s\S]{0,400}keydown/.test(appJs)
  && appJs.includes('window.adminOrderSearch()'));
check('errors view uses the audit-row flex layout with its own date element',
  /<div class="card audit-row"><div><b>\$\{esc\(e\.message\)\}<\/b>[\s\S]*?<time class="muted audit-date" dir="ltr">/.test(appJs));
check('errors view no longer renders the date inline in a <p>',
  !/<p class="muted">\$\{esc\(e\.line\)\}.*audit-date/.test(appJs));
check('style.css still has .audit-row + .audit-date rules',
  /\.audit-row\s*\{/.test(styleCss) && /\.audit-date\s*\{/.test(styleCss));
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
const calls = [];
const order1003 = {
  id: 'o_1003', number: '#1003', status: 'pending_admin', trade_name: 'مطعم الاختبار — وهران (TEST)',
  items: [{ name: 'بيتزا مارغريتا × 2 — TEST', price: 1200, qty: 1 }], customer_name: 'زبون الاختبار',
  customer_phone: '0550000003', customer_commune: 'Bir El Djir', created_at: 1797771500000,
  food_amount: 1200, delivery_amount: 385, total_amount: 1585, courier_name: '', courier_vehicle: '',
};
const fetchStub = async (url, opts = {}) => {
  calls.push({ url: String(url), method: opts.method || 'GET' });
  const u = String(url);
  let data = { ok: true };
  if (u === '/api/me') data = { ok: true, user: { role: 'admin', name: 'Admin', csrf: 'vm-csrf' } };
  else if (u === '/api/admin/stats') data = { ok: true, ordersToday: 4, deliveredToday: 2, pendingOrders: 2, couriersOnline: 0, shopsPending: 1, couriersPending: 1, blancooFees: 770 };
  else if (u === '/api/admin/alerts') data = { ok: true, tickets: [], lowAcceptanceCouriers: [] };
  else if (u.startsWith('/api/admin/orders')) data = { ok: true, page: 1, total: 1, items: [order1003] };
  else if (u === '/api/admin/errors') data = { ok: true, items: [{ message: 'خطأ اختبار', line: 'app.js:123', device: 'TestDevice', at: 1797779508871 }] };
  else if (u === '/api/admin/audit-log') data = { ok: true, page: 1, items: [] };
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
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(appJs, sandbox, { filename: 'app.js' });
const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));
await tick(250);

// 2. Enter in the in-page orders search runs the search exactly once.
// NOTE: the DOM stub returns the same element object across renders, so the
// keydown listener accumulates on it (in a real browser innerHTML replaces
// the element, so there is exactly one listener). Only the FIRST Enter is
// asserted here; a second Enter would double-fire in the stub only.
sandbox.window.go('orders');
await tick(200);
calls.length = 0;
getEl('#admin-order-search').value = '1003';
getEl('#admin-order-search').dispatch('keydown', { key: 'Enter', preventDefault() {} });
await tick(200);
const searchCalls = calls.filter((c) => c.url.includes('/api/admin/orders') && c.url.includes('search=1003'));
check('Enter in the in-page search fetches the orders search exactly once', searchCalls.length === 1, JSON.stringify(calls.map((c) => c.url)));
const afterEnter = calls.length;
getEl('#admin-order-search').dispatch('keydown', { key: 'a', preventDefault() {} });
await tick(200);
check('a non-Enter key in the in-page search fetches nothing', calls.length === afterEnter, JSON.stringify(calls.map((c) => c.url)));

// 3. errors view flex-row layout with its own date element
sandbox.window.go('errors');
await tick(200);
const errorsHtml = appEl.innerHTML;
check('errors row is a .card.audit-row with the date in its own <time dir="ltr">',
  /<div class="card audit-row"><div>[\s\S]*?<\/div><time class="muted audit-date" dir="ltr">/.test(errorsHtml), errorsHtml.slice(0, 400));
check('errors date shows the full day (20/12/2026)', errorsHtml.includes('20/12/2026'), errorsHtml.slice(0, 400));
check('errors HTML contains no invisible U+200F marks', !errorsHtml.includes('\u200F'), errorsHtml.slice(0, 400));
check('errors date is not inside the <p> with the message details',
  !/<p class="muted">[^<]*<time/.test(errorsHtml) && !errorsHtml.includes('<p class="muted">'), errorsHtml.slice(0, 400));

console.log(failures === 0 ? 'ALL ADMIN-FIXES-2 CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
