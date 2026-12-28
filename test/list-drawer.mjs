// Blancoo admin list drawer (22 Dec 2026) — static checks, no server.
// The defect: on the admin's phone (~390px CSS width) the section's side
// list crowds the map/detail pages — the map pages show map + list +
// sidebar squeezed side by side, and the list-detail pages stack the
// whole list above the detail. The user chose (22 Dec ~18:14 CET,
// "نعم... هل ستصنعهم؟"): the list becomes a slide-in/out drawer on the
// LEFT at phone width, mirroring the nav drawer on the right (PR #31).
// The fix: at ≤640px the list panels (.map-side, .ld-list,
// .supp-contacts) are fixed drawers hidden off-screen left by default,
// opened by a button in the top bar labelled with the list's name
// (المندوبون / المحلات / الطلبات / ...); scrim tap, Escape, the button
// again, or a list row tap closes it. Desktop and 641–900px keep the
// side-by-side lists. Same lists, same order, same style.
import fs from 'node:fs';

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.error(`FAIL  ${name} ${extra}`); }
}
const appJs = fs.readFileSync('./public/app.js', 'utf8');
const css = fs.readFileSync('./public/style.css', 'utf8');
const html = fs.readFileSync('./public/index.html', 'utf8');
const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));

// 1. CSS braces still balance (comment-stripped, like the 22 Dec tests)
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const opens = (cssNoComments.match(/\{/g) || []).length;
const closes = (cssNoComments.match(/\}/g) || []).length;
check('CSS braces balance', opens === closes && opens > 0, `open=${opens} close=${closes}`);

// 2. The list-drawer button exists in the top bar, last in .tb-actions
//    (so in RTL it sits at the far left), with a label span, hidden
check('list button exists in the top bar', html.includes('id="list-drawer-btn"') && html.includes('☰') && html.includes('id="list-drawer-label"'));
check('list button is last in .tb-actions (far left in RTL)',
  html.indexOf('id="list-drawer-btn"') > html.indexOf('id="logout-btn"'));
check('list button starts hidden', html.includes('id="list-drawer-btn"') && /id="list-drawer-btn"[^>]*hidden/.test(html));

// 3. The button is hidden by default (all widths)
check('list button hidden by default', css.includes('#list-drawer-btn { display: none; }'));

// 4. The list-drawer rules live in the LAST 640 block, with the nav rules
const m900 = css.indexOf('@media (max-width: 900px)');
const drawerAt = css.lastIndexOf('@media (max-width: 640px)');
const drawerBlock = css.slice(drawerAt);
check('list-drawer 640 block exists after the 900 blocks', drawerAt > m900 && drawerAt !== -1);
check('nav drawer rules still in the same last 640 block',
  drawerBlock.includes('body.admin-mode #nav-drawer-btn { display: inline-flex; }'));

// 5. The list-drawer rules — button shows, panels fixed left, hidden
//    off-screen left by default, slide in on .list-open
check('list button shows in admin mode at ≤640px',
  drawerBlock.includes('body.admin-mode #list-drawer-btn {'));
check('list panels are fixed to the left edge',
  drawerBlock.includes('position: fixed; top: 0; bottom: 0; left: 0;'));
check('list drawer width is capped for phones',
  drawerBlock.includes('width: min(340px, 85vw)'));
check('list drawer sits above the map and top bar',
  drawerBlock.includes('z-index: 1200;'));
check('list drawer hidden off-screen left by default',
  drawerBlock.includes('transform: translateX(-102%)'));
check('list drawer slides in with a transition',
  drawerBlock.includes('transition: transform .25s ease;'));
check('open state slides the list panels in',
  drawerBlock.includes('body.admin-mode.list-open .map-side,') &&
  drawerBlock.includes('body.admin-mode.list-open .ld-list,') &&
  drawerBlock.includes('body.admin-mode.list-open .supp-contacts { transform: translateX(0); }'));
check('open state shows the shared scrim',
  drawerBlock.includes('body.admin-mode.list-open #nav-scrim { display: block; }'));
check('all three list panels are drawers',
  drawerBlock.includes('body.admin-mode .map-side,') &&
  drawerBlock.includes('body.admin-mode .ld-list,') &&
  drawerBlock.includes('body.admin-mode .supp-contacts {'));

// 6. Desktop and the 641–900px layouts are untouched
check('base map-side still 380px', css.includes('.map-side { width: 380px; flex-shrink: 0;'));
check('base ld-list still 380px', css.includes('.ld-list { width: 380px; flex-shrink: 0;'));
check('640px stacking rule still present',
  css.includes('.dash-side, .ld-list, .supp-contacts, .supp-tickets, .fin-cards, .map-side { width: 100%; }'));
check('900px wrapping top bar rule still present',
  css.includes('.sidebar { position: static; width: 100%; height: auto;'));
check('dashboard and finance side columns are NOT drawers',
  !drawerBlock.includes('.dash-side {') && !drawerBlock.includes('.fin-cards {'));

// 7. JS wiring — open/close, scrim, Escape, row tap, label per section
check('setListDrawer toggles body.list-open',
  appJs.includes('function setListDrawer(open)') &&
  appJs.includes("document.body.classList.toggle('list-open', open)"));
check('opening one drawer closes the other',
  appJs.includes("if (open) document.body.classList.remove('list-open');") &&
  appJs.includes("if (open) document.body.classList.remove('nav-open');"));
check('label map covers every list section',
  appJs.includes("map: 'couriers'") && appJs.includes("shopsMap: 'shops'") &&
  appJs.includes("orders: 'orders'") && appJs.includes("support: 'contacts'") &&
  appJs.includes("documents: 'documents'"));
check('button label follows the section, hidden otherwise',
  appJs.includes("label.textContent = t(key)") && appJs.includes('btn.hidden = !key'));
check('button toggles the drawer',
  appJs.includes("$('#list-drawer-btn')") && appJs.includes('setListDrawer(!document.body.classList.contains('));
check('scrim tap closes the list drawer',
  appJs.includes("$('#nav-scrim')") && appJs.includes('setListDrawer(false)'));
check('Escape closes the list drawer',
  appJs.includes("e.key === 'Escape'") && appJs.includes('setListDrawer(false)'));
check('a list row tap closes the drawer',
  appJs.includes('.map-side .sel-row') && appJs.includes('.ld-list .sel-row') &&
  appJs.includes('.supp-contacts .contact-row'));
check('pagination buttons do NOT close the drawer',
  !appJs.includes("'.ld-list button'") && !appJs.includes("'.ld-list .btn'"));
check('leaving admin mode resets the list drawer closed',
  appJs.includes("document.body.classList.remove('list-open')"));
check('drawer wired at startup and refreshed on every render',
  appJs.includes('wireListDrawer()') && appJs.includes('updateListDrawerBtn();'));

// 8. Cache buster + test script wiring — bumped by the list-drawer change
//    (22 Dec 2026): the value this check pins is the CURRENT one.
check('cache buster bumped on both refs, old value gone',
  html.includes('/style.css?v=20261222-list-drawer') &&
  html.includes('/app.js?v=20261225-auto-dispatch') &&
  !html.includes('20261222-nav-drawer'));
check('test script appends list-drawer',
  pkg.scripts.test.endsWith(' && node test/geo-foundation.mjs') && pkg.scripts.test.includes(' && node test/perf-15-fixes.mjs') && pkg.scripts.test.includes(' && node test/register-rate-limit.mjs') && pkg.scripts.test.includes('node test/list-drawer.mjs')); // UPDATED 28 Dec 2026 (Phase 2 Step 3): the test script now ends with geo-foundation.mjs, after perf-15-fixes.mjs; this file stays wired in.

console.log(failures === 0 ? '\nALL LIST-DRAWER CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
