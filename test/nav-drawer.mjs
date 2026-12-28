// Blancoo admin nav drawer (22 Dec 2026) — static checks, no server.
// The defect: on the admin's phone (~390px CSS width) the sidebar nav
// eats a third of the screen and crowds the map/table pages — first as a
// 5-row wrapping bar on top (PR #21/#22), still ~197px of nav above
// every section. The user chose (22 Dec ~17:45 CET, tapped option
// "على اليمين، يدخلو ويخرجو"): the nav becomes a slide-in/out drawer
// on the right at phone width. The fix: at ≤640px the sidebar is a
// fixed drawer hidden off-screen right by default, opened by the ☰
// button in the top bar; scrim tap, ✕, nav-item tap or Escape closes
// it. Desktop keeps the fixed right sidebar; 641–900px keeps the
// wrapping top bar. Same 15 items, same order, same badges, same style.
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

// 2. The drawer elements exist in the HTML
check('hamburger button exists in the top bar', html.includes('id="nav-drawer-btn"') && html.includes('☰'));
check('drawer close button exists in the sidebar', html.includes('id="nav-drawer-close"') && html.includes('✕'));
check('scrim element exists', html.includes('id="nav-scrim"'));

// 3. Drawer controls are hidden by default (all widths)
check('hamburger hidden by default', css.includes('#nav-drawer-btn { display: none; }'));
check('scrim hidden by default', css.includes('#nav-scrim { display: none; }'));
check('drawer close button hidden by default', css.includes('.nav-drawer-close { display: none; }'));

// 4. The drawer block is the LAST 640 block, after the 900 blocks
const m900 = css.indexOf('@media (max-width: 900px)');
const drawerAt = css.lastIndexOf('@media (max-width: 640px)');
const drawerBlock = css.slice(drawerAt);
check('drawer 640 block exists after the 900 blocks', drawerAt > m900 && drawerAt !== -1);

// 5. The drawer rules — hidden off-screen right, slides in on .nav-open
check('hamburger shows in admin mode at ≤640px',
  drawerBlock.includes('body.admin-mode #nav-drawer-btn { display: inline-flex; }'));
check('drawer is fixed to the right edge',
  drawerBlock.includes('position: fixed; top: 0; bottom: 0; right: 0;'));
check('drawer width is capped for phones',
  drawerBlock.includes('width: min(300px, 85vw)'));
check('drawer sits above the map and top bar',
  drawerBlock.includes('z-index: 1200;'));
check('drawer hidden off-screen right by default',
  drawerBlock.includes('transform: translateX(102%)'));
check('drawer slides in with a transition',
  drawerBlock.includes('transition: transform .25s ease;'));
check('open state slides the drawer in',
  drawerBlock.includes('body.admin-mode.nav-open .sidebar { transform: translateX(0); }'));
check('open state shows the scrim',
  drawerBlock.includes('body.admin-mode.nav-open #nav-scrim { display: block; }'));
check('scrim is fixed and covers the page',
  drawerBlock.includes('position: fixed; inset: 0; z-index: 1100;'));
check('drawer close button shows in admin mode at ≤640px',
  drawerBlock.includes('body.admin-mode .nav-drawer-close {'));

// 6. Inside the drawer the nav is a column again, with logo + user card
check('drawer nav is a vertical column',
  drawerBlock.includes('flex-direction: column; flex-wrap: nowrap;'));
check('drawer nav items are full-width rows',
  drawerBlock.includes('width: 100%; white-space: normal;'));
check('drawer shows the logo and user card again',
  drawerBlock.includes('body.admin-mode .sidebar .logo,') &&
  drawerBlock.includes('body.admin-mode .sidebar-user { display: flex; }'));

// 7. Desktop and the 641–900px bar are untouched
check('base sidebar still a fixed 264px right column',
  css.includes('width: 264px; flex-shrink: 0;') && css.includes('position: sticky; top: 0; height: 100dvh;'));
check('900px wrapping top bar rule still present',
  css.includes('.sidebar { position: static; width: 100%; height: auto;'));
check('640px table card reflow still present',
  css.includes('.table-scroll table td { display: block; padding: 3px 0; border-bottom: none; }'));
check('admin nav still has all 15 items',
  (appJs.match(/^ *pillBtn\('/gm) || []).length === 15);

// 8. JS wiring — open/close, scrim, ✕, nav-item tap, Escape, reset
check('setNavDrawer toggles body.nav-open',
  appJs.includes('function setNavDrawer(open)') &&
  appJs.includes("document.body.classList.toggle('nav-open', open)"));
check('hamburger toggles the drawer',
  appJs.includes("$('#nav-drawer-btn')") && appJs.includes('setNavDrawer(!document.body.classList.contains('));
check('scrim tap closes the drawer',
  appJs.includes("$('#nav-scrim')"));
check('close button closes the drawer',
  appJs.includes("$('#nav-drawer-close')"));
check('nav-item tap closes the drawer',
  appJs.includes("$('#sidebar-nav')") && appJs.includes("e.target.closest('.nav-item')"));
check('Escape closes the drawer',
  appJs.includes("e.key === 'Escape'") && appJs.includes('setNavDrawer(false)'));
check('entering/leaving admin mode resets the drawer closed',
  appJs.includes("document.body.classList.remove('nav-open')"));
check('drawer wired at startup',
  appJs.includes('wireNavDrawer()'));

// 9. Cache buster + test script wiring — bumped by the drawer change
//    (22 Dec 2026): the value this check pins is the CURRENT one.
check('cache buster bumped on both refs, old value gone',
  html.includes('/style.css?v=20261222-list-drawer') &&
  html.includes('/app.js?v=20261225-auto-dispatch') &&
  !html.includes('20261222-admin-redesign'));
check('test script appends nav-drawer',
  pkg.scripts.test.endsWith(' && node test/geo-foundation.mjs') && pkg.scripts.test.includes(' && node test/perf-15-fixes.mjs') && pkg.scripts.test.includes(' && node test/register-rate-limit.mjs') && pkg.scripts.test.includes('node test/nav-drawer.mjs')); // UPDATED 28 Dec 2026 (Phase 2 Step 3): the test script now ends with geo-foundation.mjs, after perf-15-fixes.mjs; this file stays wired in.

console.log(failures === 0 ? '\nALL NAV-DRAWER CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
