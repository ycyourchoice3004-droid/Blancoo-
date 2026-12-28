// Blancoo admin notes #24–#29 (22 Dec 2026) — static checks, no server.
//   #24 support view rework: ticket cards show requester info (name,
//       phone, courier/shop), kind, current order (number + stage) and
//       what they need (first-message excerpt).
//   #25 (a) Accounts section deleted (nav item + combined view only —
//       accounts data, /api/admin/accounts endpoints and approval via
//       المحلات / المندوبون are untouched); (b) invite-another-admin box
//       moved to the DASHBOARD (panel under the metrics); (c) per-stage
//       admin order control, gated by stage, delete everywhere except
//       delivered, NO admin mark-delivered.
//   #26 admin-initiated support conversation: the "الموضوع + الرسالة"
//       form is gone from the admin Support page; a searchable contacts
//       picker + message box opens a real chat thread instead.
//   #29 visual polish only (same sections — now 15 — same texts, same
//       buttons, no functional change).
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
const fnBody = (src, start, end) => {
  const a = src.indexOf(start);
  const b = end ? src.indexOf(end, a) : src.length;
  return a === -1 ? '' : src.slice(a, b === -1 ? src.length : b);
};

// 1. CSS braces still balance (comment-stripped, like the 22 Dec tests)
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const opens = (cssNoComments.match(/\{/g) || []).length;
const closes = (cssNoComments.match(/\}/g) || []).length;
check('CSS braces balance', opens === closes && opens > 0, `open=${opens} close=${closes}`);

// 2. #25a — the Accounts section is gone from the nav (15 items now),
//    and nothing routes to an 'accounts' view any more.
check('admin nav has 15 items (Accounts removed)',
  (appJs.match(/^ *pillBtn\('/gm) || []).length === 15);
check('no accounts nav item', !appJs.includes("pillBtn('accounts'"));
check('no route to an accounts view',
  !appJs.includes("go', 'accounts'") && !appJs.includes("VIEW === 'accounts'"));
check('accounts nav count gone', !appJs.includes('NAV_COUNTS.accounts'));

// 3. #25a — account approval still works through Shops / Couriers:
//    the same /api/admin/accounts endpoints and decide flow are called.
check('shops/couriers views still call /api/admin/accounts?role=',
  appJs.includes("api(`/api/admin/accounts?role=${role}`)"));
check('account approve/reject/suspend still calls /decide',
  appJs.includes("api(`/api/admin/accounts/${id}/decide`, 'POST', { action, reason })"));
check('adminAccounts serves shops + couriers only',
  fnBody(appJs, 'async function adminAccounts()', 'window.adminInviteRevoke').includes("VIEW === 'shops' ? 'merchant' : 'courier'"));

// 4. #25b — the invite box lives on the DASHBOARD now (panel under the
//    metrics, id="invite-card"), same form + pending list + revoke;
//    it is gone from adminAccounts.
const homeBody = fnBody(appJs, 'async function adminHome()', '// ADMIN FIXES-1: order items');
const accountsBody = fnBody(appJs, 'async function adminAccounts()', 'window.adminInviteRevoke');
check('dashboard renders the invite panel', homeBody.includes('id="invite-card"') && homeBody.includes('inviteCardHTML(invites)'));
check('dashboard wires the invite form', homeBody.includes('wireInviteForm(adminHome)'));
check('invite form gone from adminAccounts', !accountsBody.includes('f-invite') && !accountsBody.includes('inviteCard'));
check('invite revoke refreshes the dashboard', appJs.includes("if (VIEW === 'home') adminHome(); else adminAccounts();"));

// 5. #24 — enriched support cards: requester name + phone + role, kind,
//    current order number + stage, first-message excerpt.
const supportBody = fnBody(appJs, 'async function supportView()', '// NOTES 24–29 (22 Dec 2026, #26)');
check('support card shows requester name + phone',
  supportBody.includes('x.requester_name') && supportBody.includes('x.requester_phone'));
check('support card shows kind + current order',
  supportBody.includes('x.current_order_number') && supportBody.includes('x.current_order_status'));
check('support card shows first-message excerpt', supportBody.includes('x.first_message'));
check('support banner + urgent highlight kept',
  supportBody.includes('support-banner') && supportBody.includes('support-urgent'));

// 6. #26 — admin-initiated conversation: contacts picker + message box,
//    no subject/message form on the admin Support page. The form stays
//    for courier/shop users (their only way to contact support).
check('admin support renders the contacts composer, not the form',
  appJs.includes("isAdmin ? '<div id=\"admin-support-new\"></div>'"));
check('contacts picker fetches /api/admin/support/contacts',
  appJs.includes("api('/api/admin/support/contacts'"));
check('contacts picker is searchable', appJs.includes('support-contact-search') && appJs.includes("'?search=' + encodeURIComponent(search)"));
check('picker shows name, phone, status, current order',
  fnBody(appJs, 'async function renderSupportComposer()', 'window.supportSendNew').includes('c.current_order_number'));
check('send opens a real thread via POST /api/support/tickets {user_id, message}',
  fnBody(appJs, 'window.supportSendNew', 'const chatWho').includes("api('/api/support/tickets', 'POST', { user_id: SUPPORT_SELECTED, message: msg })"));
check('send handler is wired in ACTIONS', appJs.includes('supportSendNew,'));

// 7. #25c — per-stage order control, gated by stage.
const stageBody = fnBody(appJs, 'const adminStageButtons', 'const adminRefreshOrders');
check('accept-for-courier gated to searching + assigned',
  stageBody.includes("if (o.status === 'searching')") && stageBody.includes("if (o.status === 'assigned')"));
check('arrived-shop gated to assigned',
  stageBody.includes("if (o.status === 'assigned')") && stageBody.includes("act('adminArrivedShop'"));
check('picked-up gated to arrived_shop', stageBody.includes("if (o.status === 'arrived_shop')"));
check('arrived-customer gated to picked_up', stageBody.includes("if (o.status === 'picked_up')"));
check('no stage button for delivered', !stageBody.includes("o.status === 'delivered'"));
// REDESIGN 22 Dec 2026 (orders variant 5): the list rows only SELECT an
// order into the detail panel — the stage buttons live in the detail
// panel only (adminStageButtons(o, false)); the (o, true) list-row call
// site is gone by design of the chosen shape.
check('stage buttons used in the order detail panel only',
  appJs.includes('adminStageButtons(o, false)') && !appJs.includes('adminStageButtons(o, true)'));
check('orders list rows select into the detail panel',
  appJs.includes("act('adminOrderSelect', o.id)") && appJs.includes('ADMIN_ORDER_SELECTED'));
check('stage handlers call the new admin endpoints',
  appJs.includes("api(`/api/admin/orders/${id}/accept-for-courier`") &&
  appJs.includes("api(`/api/admin/orders/${id}/arrived-shop`") &&
  appJs.includes("api(`/api/admin/orders/${id}/picked-up`") &&
  appJs.includes("api(`/api/admin/orders/${id}/arrived-customer`"));
check('stage handlers are wired in ACTIONS',
  appJs.includes('adminAcceptForCourier, adminArrivedShop, adminPickedUp, adminArrivedCustomer'));
check('delete allowed at every stage except delivered',
  appJs.includes("const ADMIN_DELETABLE = ['pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'arrived_customer', 'cancelled', 'rejected']"));
check('no admin mark-delivered endpoint exists', !appJs.includes('/admin/orders/') || !appJs.includes('admin/orders/${id}/deliver'));

// 8. #29 — polish styles present; nav still 15 sections.
check('support composer + contact-row styles present',
  css.includes('.support-thread-head') && css.includes('.contact-row') && css.includes('.contact-row.on'));
check('invite panel style present', css.includes('.invite-panel'));

// 9. Cache buster + test script wiring — UPDATED 28 Dec 2026 (Phase 2
//    Step 4): app.js is now ?v=20261228-step5-zones (was ?v=20261225-
//    auto-dispatch since 25 Dec 2026, PR #34), style.css is still
//    ?v=20261222-list-drawer, and the test script now ends with
//    geo-foundation.mjs.
check('cache buster bumped on both refs, old value gone',
  html.includes('/style.css?v=20261222-list-drawer') &&
  html.includes('/app.js?v=20261228-step5-zones') &&
  !html.includes('20261222-notes30'));
check('test script appends notes-30-admin',
  pkg.scripts.test.endsWith(' && node test/geo-foundation.mjs') && pkg.scripts.test.includes(' && node test/perf-15-fixes.mjs') && pkg.scripts.test.includes(' && node test/register-rate-limit.mjs') && pkg.scripts.test.includes('node test/auto-dispatch.mjs')); // UPDATED 28 Dec 2026 (Phase 2 Step 3): the test script now ends with geo-foundation.mjs, after perf-15-fixes.mjs.

console.log(failures === 0 ? '\nALL NOTES-24-29-ADMIN CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
