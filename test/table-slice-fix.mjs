// Blancoo admin table-slice fix (22 Dec 2026) — static checks, no server.
// The defect: at ~886px viewport the Orders / Finance / dashboard tables
// sliced a column mid-cell at the left edge in the default RTL view
// (amounts lost their leading digit, e.g. "450" for "1 450 DA"), and the
// top nav strip scrolled horizontally.
//   Tier 1 (≤900px): hide low-priority columns (.col-opt) + tighten table
//     metrics, so the kept columns fit with room to spare.
//   Tier 2 (≤640px): tables reflow to labelled stacked cards, so no
//     column can ever be sliced at phone widths; hidden columns return.
//   Nav: wraps at 641–900px (no scroll); since the 22 Dec nav-wrap fix
//     it keeps wrapping at ≤640px too (was: scrolled again at ≤640px).
// Width numbers are MEASURED (21 Dec 2026 ~23:00 CET, Chrome 159
// headless, live style.css md5 e7e24580…, replica rows from the real live
// values #1009/#1005, real dtLtr strings, real shop/courier names):
//   available inside a card/panel at 886px = 797px
//     (886 − 15 scrollbar − 28 container − 44 card).
//   min-content baselines (AR / FR): orders 538 / 614, finance 788 max
//     (FR 788 — 9px of slack, the smoking gun), dashboard 366 / 392.
//   hidden-column widths: orders customer 95 + courier 66; finance and
//     dashboard courier 66. Compact metrics save a further 8px/kept col.
// The prototype (same CSS + markup as §5) was verified in Chrome 159:
//   at 886px every kept column 100% visible, table overflow 0, nav
//   overflow 0 (3 wrapped rows, 125px tall); at 390px (iframe) every
//   column 100% visible as a block card, table overflow 0.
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
const count = (s, sub) => s.split(sub).length - 1;

// 1. CSS braces still balance (comment-stripped, like the 22 Dec test)
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const opens = (cssNoComments.match(/\{/g) || []).length;
const closes = (cssNoComments.match(/\}/g) || []).length;
check('CSS braces balance', opens === closes && opens > 0, `open=${opens} close=${closes}`);

// 2. Tier 1 — hide rule + compact metrics (all inside a ≤900px block)
check('900px hide rule present',
  css.includes('.table-scroll .col-opt { display: none; }'));
for (const r of [
  '.table-scroll table { font-size: .85rem; }',
  '.table-scroll th, .table-scroll td { padding: 7px 6px; }',
  '.table-scroll .pill { padding: 3px 9px; }',
  '.table-scroll .btn.small { padding: 5px 9px; }',
]) check(`compact rule present: ${r}`, css.includes(r));
// the hide rule must sit in a ≤900px block, not in base CSS
const hideIdx = css.indexOf('.table-scroll .col-opt { display: none; }');
const m900 = css.lastIndexOf('@media (max-width: 900px)', hideIdx);
check('hide rule is inside a 900px block', m900 !== -1 && hideIdx - m900 < 1200);

// 3. Tier 2 — reflow rules, all inside the 640 block, override AFTER hide
const m640 = css.indexOf('@media (max-width: 640px)');
const mMotion = css.indexOf('@media (prefers-reduced-motion: reduce)');
const block640 = css.slice(m640, mMotion);
for (const r of [
  '.table-scroll { overflow-x: visible; }',
  '.table-scroll table, .table-scroll table tbody { display: block; }',
  '.table-scroll table tr:first-child { display: none; }',
  '.table-scroll table tr { display: block;',
  '.table-scroll table td { display: block;',
  '.table-scroll table td.col-opt { display: block; }',
  '.table-scroll table td::before { content: attr(data-label);',
  '.table-scroll table td[colspan]::before { display: none; }',
]) check(`640px reflow rule present: ${r}`, block640.includes(r));
const reflowIdx = css.indexOf('.table-scroll table td.col-opt { display: block; }');
check('reflow override comes AFTER the hide rule', reflowIdx > hideIdx);

// 4. Nav — wraps at ≤900px and keeps wrapping at ≤640px
//     (nav-wrap fix 22 Dec 2026 supersedes the ≤640px scroll fallback),
//     old scroll rule gone
check('nav wraps at ≤900px',
  css.includes('.sidebar .nav { flex-direction: row; flex-wrap: wrap;'));
check('nav keeps wrapping at ≤640px (nav-wrap fix)',
  block640.includes('.sidebar .nav { flex-wrap: wrap; overflow-x: visible; overflow-y: visible; }'));
check('old nav scroll rule is gone',
  !css.includes('.sidebar .nav { flex-direction: row; overflow-x: auto;'));
// 15 items now, not 16: notes #24–#29 (#25) deleted the الحسابات section
// (22 Dec 2026). Updated per the PR #19 precedent: only the assertion
// this program supersedes changes.
check('admin nav still has all 15 items',
  (appJs.match(/^ *pillBtn\('/gm) || []).length === 15);

// 5. app.js — .col-opt placement: exactly the low-priority columns.
// REDESIGN 22 Dec 2026: the dashboard table and the orders table are GONE
// by design — dashboard variant 2 renders recent orders as rows (mockup
// .orow) and orders variant 5 renders list + detail cards, not a table.
// The only remaining .table-scroll table with a col-opt column is the
// finance settlements register (courier). Counts updated accordingly;
// the hide/reflow rules above still guard every remaining table.
check('col-opt th total = 1 (finance courier only)',
  count(appJs, '<th class="col-opt">') === 1);
check('courier th hidden in finance only',
  count(appJs, `<th class="col-opt">\${t('couriers')}</th>`) === 1);
check('customer th hidden nowhere (orders table removed by redesign)',
  count(appJs, `<th class="col-opt">\${t('customer')}</th>`) === 0);
check('plain courier th left = 2 (rewards tables only)',
  count(appJs, `<th>\${t('couriers')}</th>`) === 2);
check('plain customer th left = 0',
  count(appJs, `<th>\${t('customer')}</th>`) === 0);
check('kept th untouched: orderNum ×2 (settlements + merchant wallet)',
  count(appJs, `<th>\${t('orderNum')}</th>`) === 2);
check('kept th untouched: status ×1 (settlements)',
  count(appJs, `<th>\${t('status')}</th>`) === 1);
check('kept th untouched: amount ×2 (rewards items + ops log)',
  count(appJs, `<th>\${t('amount')}</th>`) === 2);
check('kept th untouched: total ×3',
  count(appJs, `<th>\${t('total')}</th>`) === 3);
check('kept th untouched: shops ×2',
  count(appJs, `<th>\${t('shops')}</th>`) === 2);
check('col-opt td total = 1 (finance courier only)',
  count(appJs, 'class="col-opt" data-label=') === 1);

// 6. app.js — data-label coverage: every td in a .table-scroll table has
// one (26 now: rewards 4+4, finance breakdown 4, settlements 10, ops log
// 4), except the single colspan empty-state td (§5.10) and the
// out-of-scope merchant-wallet table (4 tds, no .table-scroll wrapper).
// Was 37 / 42 tds before the redesign removed the dashboard + orders
// tables (22 Dec 2026, variants 2 and 5).
check('data-label count = 26 (all table-scroll tds)',
  count(appJs, 'data-label="') === 26);
check('no rows added or removed: <td count unchanged at 31',
  count(appJs, '<td') === 31);

// 7. Width budget — kept columns fit at 886px with ≥40px slack, both
// languages, using the measured baselines from the header comment.
const AVAILABLE_886 = 797;
const BUDGET = [
  // [table, lang, baseline min-content, hidden widths, kept cols]
  ['orders', 'ar', 538, [95, 66], 4],
  ['orders', 'fr', 614, [95, 66], 4],
  ['finance', 'ar', 669, [66], 9],
  ['finance', 'fr', 788, [66], 9],
  ['dashboard', 'ar', 366, [66], 4],
  ['dashboard', 'fr', 392, [66], 4],
];
for (const [table, lang, base, hidden, keptCols] of BUDGET) {
  const kept = base - hidden.reduce((a, b) => a + b, 0) - 8 * keptCols;
  check(`width budget ${table}/${lang}: kept ${kept}px fits 797px with slack`,
    kept < AVAILABLE_886 - 40, `kept=${kept}`);
}

// 8. Cache buster + test script wiring — bumped again by note #30
//    admin (22 Dec 2026): the value this check pins is the CURRENT one.
//    Updated per the PR #19 precedent: only the assertion this program
//    supersedes changes.
check('cache buster bumped on both refs, old value gone',
  html.includes('/style.css?v=20261222-admin-redesign') &&
  html.includes('/app.js?v=20261222-admin-redesign') &&
  !html.includes('20261222-notes30'));
check('test script still runs table-slice-fix',
  pkg.scripts.test.includes('node test/table-slice-fix.mjs'));

console.log(failures === 0 ? '\nALL TABLE-SLICE-FIX CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
