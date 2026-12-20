// Admin Fixes-1 — VM render tests for the cosmetic defects found in the
// live verification of the redesigned admin (PR #11), 20 Dec 2026.
// Runs the real public/app.js in node:vm with a minimal DOM stub, as an
// ADMIN user, and proves:
//  1. orders table renders item objects ({label} and {name, qty}) as text —
//     no "[object Object]" under the shop name;
//  2. order #1004 totals render as the real DB value 1585 (fr-FR grouped
//     "1 585 DA"), never 815 — the live "815 DA" reading was a misread;
//  3. audit rows keep the timestamp whole in an isolated dir="ltr"
//     element with no invisible U+200F marks (ar-DZ dates embed them);
//  4. the top search placeholder translates (French here);
//  5. pressing Enter in the top search runs the search exactly once;
//  6. the top search magnifier is a real submit button (static check).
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
check('top search magnifier is a real submit button', /<form id="top-search-form"[^>]*>[\s\S]*?<button type="submit" class="search-btn"/.test(indexHtml));
check('style.css has .search-btn rule', /\.search-btn\s*\{/.test(styleCss));
check('style.css has .audit-row + .audit-date rules', /\.audit-row\s*\{/.test(styleCss) && /\.audit-date\s*\{/.test(styleCss));
check('served app.js has 0 inline onclick=" attributes', !/onclick="/.test(appJs));
check('orders table renders items via itemsText (no raw join on o.items)', appJs.includes('itemsText(o.items)') && !/o\.items \|\| \[\]\)\.join/.test(appJs));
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
const order1004 = {
  id: 'o_1004', number: '#1004', status: 'delivered', trade_name: 'مطعم الاختبار — وهران (TEST)',
  items: [{ label: 'بيتزا مارغريتا × 2 — TEST' }], customer_name: 'زبون الاختبار',
  customer_phone: '0550000003', customer_commune: 'Bir El Djir', created_at: 1797771424883,
  food_amount: 1200, delivery_amount: 385, total_amount: 1585,
  courier_name: 'مندوب الاختبار', courier_vehicle: 'Moto',
};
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
  else if (u.startsWith('/api/admin/orders')) data = { ok: true, page: 1, total: 2, items: [order1004, order1003] };
  else if (u === '/api/admin/audit-log') data = { ok: true, page: 1, items: [{ action: 'login', target: 'yc.your.choice3004@gmail.com', details: '', user_name: 'Mohamed Aissaoui', user_email: 'yc.your.choice3004@gmail.com', at: 1797779508871 }] };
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
  // French on purpose: proves the top-search placeholder translates.
  localStorage: { getItem: (k) => (k === 'blancoo-lang' ? 'fr' : null), setItem() {}, removeItem() {} },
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

// 4. placeholder translates (LANG=fr at load)
check('top search placeholder is French after load', getEl('#top-search').placeholder === 'N° de commande ou téléphone du client…', JSON.stringify(getEl('#top-search').placeholder));

// 1+2. orders table
sandbox.window.go('orders');
await tick(200);
const ordersHtml = appEl.innerHTML;
check('orders table shows the item label text', ordersHtml.includes('بيتزا مارغريتا × 2 — TEST'), ordersHtml.slice(0, 300));
check('orders table has no "[object Object]"', !ordersHtml.includes('[object Object]'), ordersHtml.slice(0, 500));
check('order #1004 total renders as the real 1585 ("1 585 DA")', ordersHtml.includes('1\u202F585 DA'), ordersHtml.slice(0, 500));
check('orders table never shows 815 DA', !ordersHtml.includes('815 DA'), ordersHtml.slice(0, 500));

// 3. audit log
sandbox.window.go('audit');
await tick(200);
const auditHtml = appEl.innerHTML;
check('audit row wraps the date in a dir="ltr" element', /<time[^>]*dir="ltr"[^>]*>/.test(auditHtml), auditHtml.slice(0, 400));
check('audit date shows the full day (20/12/2026)', auditHtml.includes('20/12/2026'), auditHtml.slice(0, 400));
check('audit HTML contains no invisible U+200F marks', !auditHtml.includes('\u200F'), auditHtml.slice(0, 400));

// 5. Enter in the top search runs the search exactly once
calls.length = 0;
getEl('#top-search').value = '1004';
getEl('#top-search').dispatch('keydown', { key: 'Enter', preventDefault() {} });
await tick(200);
const searchCalls = calls.filter((c) => c.url.includes('/api/admin/orders') && c.url.includes('search=1004'));
check('Enter in top search fetches the orders search exactly once', searchCalls.length === 1, JSON.stringify(calls.map((c) => c.url)));
check('orders view after Enter still shows no "[object Object]"', !appEl.innerHTML.includes('[object Object]'));

console.log(failures === 0 ? 'ALL ADMIN-FIXES-1 CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
