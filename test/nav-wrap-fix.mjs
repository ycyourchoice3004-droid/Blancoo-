// Blancoo admin nav-wrap fix (22 Dec 2026) — static checks, no server.
// The defect: on the checker's device the admin nav is one horizontally
// scrolling row showing only 3 of 16 items, although PR #21 deployed a
// wrap fix for 641–900px.
//   Root cause (measured in real Chrome 158, live style.css md5
//   5be47831…): the wrap rule is present and correct and WORKS at a true
//   886px CSS viewport (2 wrapped rows, overflow 0, all 16 visible) —
//   but the checker's effective CSS width is ~390px, not 886px. Proof:
//   at the failing check the tables render as stacked cards, and cards
//   exist ONLY in the ≤640px block. At ≤640px the old rule puts the nav
//   back to one scrolling row by design (PR #21 §5.3). So the fix is:
//   the nav keeps wrapping at ≤640px too, with tighter sizing.
//   Measured (Chrome 158, live CSS, replica of the real admin shell +
//   16 real nav labels + dashboard table): unpatched — 886px: 2 rows,
//   overflow 0, 16/16 visible; 390px: 1 row, scrolls, 2/16 visible.
//   Patched (this fix) — 390px: 5 rows, 197px tall, overflow 0, 16/16
//   visible; 640px: 3 rows, 116px; 886px: 2 rows (unchanged); 1920px:
//   right sidebar column, unchanged. (This VM's fallback font is
//   narrower than Noto Sans Arabic, so on the real device expect one
//   more row at 390px — 6 rows, ~235px.)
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

// 1. CSS braces still balance (comment-stripped, like the 22 Dec test)
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const opens = (cssNoComments.match(/\{/g) || []).length;
const closes = (cssNoComments.match(/\}/g) || []).length;
check('CSS braces balance', opens === closes && opens > 0, `open=${opens} close=${closes}`);

// 2. The 640 block and the 900 block, located for the checks below
const m900 = css.indexOf('@media (max-width: 900px)');
const m640 = css.indexOf('@media (max-width: 640px)');
const mMotion = css.indexOf('@media (prefers-reduced-motion: reduce)');
const block640 = css.slice(m640, mMotion);
check('640 block exists after the 900 blocks', m640 > m900 && m640 !== -1 && mMotion > m640);

// 3. The fix — nav wraps in the 640 block, with compact items
const NAV_WRAP_640 = '.sidebar .nav { flex-wrap: wrap; overflow-x: visible; overflow-y: visible; }';
const ITEM_640 = '.nav-item { padding: 8px 10px; font-size: 13px; gap: 6px; }';
check('640px nav wrap rule present', block640.includes(NAV_WRAP_640));
check('640px nav-item compact rule present', block640.includes(ITEM_640));

// 4. Cascade order — the 640 rules come AFTER the 900 rules, so they win at ≤640px
const NAV_WRAP_900 = '.sidebar .nav { flex-direction: row; flex-wrap: wrap; overflow-x: visible; overflow-y: visible; margin-top: 0; }';
const ITEM_900 = '.nav-item { white-space: nowrap; width: auto; flex: none; padding: 9px 11px; font-size: 13.5px; gap: 8px; }';
check('640 nav rule comes AFTER the 900 nav rule',
  css.indexOf(NAV_WRAP_640) > css.indexOf(NAV_WRAP_900) && css.indexOf(NAV_WRAP_900) !== -1);
check('640 item rule comes AFTER the 900 item rule',
  css.indexOf(ITEM_640) > css.indexOf(ITEM_900) && css.indexOf(ITEM_900) !== -1);

// 5. The old scroll fallback is gone
check('old 640 nav scroll rule is gone',
  !css.includes('.sidebar .nav { flex-wrap: nowrap; overflow-x: auto;'));
check('old 640 nav-item large rule is gone',
  !css.includes('.nav-item { padding: 12px 14px; font-size: 15px; gap: 12px; }'));

// 6. The 641–900px wrap is untouched
check('900px nav wrap rule still present', css.includes(NAV_WRAP_900));
check('900px nav-item rule still present', css.includes(ITEM_900));

// 7. Base sidebar rules untouched
check('base sidebar nav column rule still present',
  css.includes('.sidebar .nav { display: flex; flex-direction: column;'));

// 8. Table behaviour untouched (guards against accidental damage)
check('900px col-opt hide rule still present',
  css.includes('.table-scroll .col-opt { display: none; }'));
check('640px table card reflow still present',
  block640.includes('.table-scroll table td { display: block; padding: 3px 0; border-bottom: none; }'));
check('640px hidden columns still return in card view',
  block640.includes('.table-scroll table td.col-opt { display: block; }'));

// 9. The nav still has all its items — 15 now, not 16: notes #24–#29
//    (#25) deleted the الحسابات section (22 Dec 2026). Updated per the
//    PR #19 precedent: only the assertion this program supersedes changes.
check('admin nav still has all 15 items',
  (appJs.match(/^ *pillBtn\('/gm) || []).length === 15);

// 10. Cache buster + test script wiring — bumped again by note #30
//    admin (22 Dec 2026): the value this check pins is the CURRENT one.
check('cache buster bumped on both refs, old value gone',
  html.includes('/style.css?v=20261222-admin-redesign') &&
  html.includes('/app.js?v=20261222-admin-redesign') &&
  !html.includes('20261222-notes30'));
check('test script includes nav-wrap-fix',
  pkg.scripts.test.includes('node test/nav-wrap-fix.mjs'));

console.log(failures === 0 ? '\nALL NAV-WRAP-FIX CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
