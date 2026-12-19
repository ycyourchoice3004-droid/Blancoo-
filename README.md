# Blancoo Server — standalone deployable app

The real Blancoo website (admin + server + database) as a standalone app that can
be put on the internet at **blancoo.xyz**. It replaces the Muse-hosted Hub
(`blancoo-hub` artifact): same flow, same rules, same prices — but as normal
code you own, on normal hosting.

**Zero npm dependencies, no paid services.** Node.js 22.5+ only
(`node:http` + `node:sqlite` + `node:crypto`).

## What it is

- **Admin website** (Arabic / French, Oran only): today's numbers, alerts split
  shops/couriers, current orders with approve/reject + auto-assign to the
  nearest online courier, live map (couriers green/blue/amber/grey, shops),
  shops & couriers with approve/reject/suspend, finance split (food to shops,
  delivery fees to Blancoo), quick support tickets, accounts, backups,
  error log, full audit log.
- **API for the merchant and courier apps**: register/login, create/approve/
  assign orders, order stages, delivery code, GPS, support, notifications.
- **Flow** (exactly as agreed): shop creates order → admin approves/rejects →
  courier accepts → arrived shop → picked up → arrived customer → delivered
  with the customer's 4-digit code. Order numbers are digits only with `#`
  (e.g. `#1001`).
- **Pricing** (server-side only, never from the client): **55 DZD/km,
  minimum 250 DZD**, rounded to the nearest dinar. Food price + delivery price
  stay separate: the customer pays the courier the total, the courier gives
  the shop the food price, Blancoo keeps the delivery fee.
- **Oran only**: 8 communes (Oran, Bir El Djir, Es Senia, Sidi Chami,
  Ain Turk, Karma, Gdyel, Hassi Bounif). Shop GPS is mandatory and must be
  inside Oran; courier GPS only counts inside Oran; no fake positions anywhere.

## Security (from the reels + the Hub audit)

- Passwords hashed with **scrypt** (Node built-in; stronger than the Hub's
  SHA-256 ×20,000). Sessions: HttpOnly `SameSite=Lax` cookies, **7 days**,
  CSRF token on every state-changing call.
- **2FA for the admin** (emailed 6-digit code, 30 min, 5 tries, resend after
  60 s). Toggleable in the account page after confirming the password.
- Password reset: 6-digit code, hashed, 15 min, single use, max 5 attempts,
  60 s between sends, max 5/hour, identical response for unknown emails.
- **Rate limiting**: 5 failed logins/registrations from one source in 15 min
  blocks that source for 15 min; 5 s spacing on the same account; arithmetic
  CAPTCHA after 3 failed attempts (server-generated, no external service).
- **Delivery-code lock**: 5 wrong codes lock code entry for that order for
  15 minutes. Courier accept uses a guarded update (two couriers cannot take
  one order). Declines are deduplicated; courier cancel max 5/week.
- **Role-scoped data**: couriers never see customer name/phone/address or the
  delivery code before they are the assigned courier, and never see the code
  at all. All admin actions check the role server-side.
- **Uploads**: magic-bytes check (JPEG/PNG/WebP only, max 5 MB) — a
  `selfie.jpg.php` is rejected. Documents are validated *before* the account
  is created (no orphan accounts).
- **Backups**: daily automatic snapshot at 03:14 + manual backup from the
  admin page. Snapshots never contain password hashes. Restore validates the
  snapshot first, recreates accounts flagged "must reset password", ends all
  sessions, sets couriers offline. Sessions, reset codes and audit logs are
  not in backups (documented in the restore note).
- **Error monitoring**: `POST /api/log-error` (capped 100/hour), visible in
  the admin Errors page. Client errors are reported automatically.
- Pagination: 20 per page everywhere. Indexes on the hot queries.
- Login timing: unknown emails run the same hash work as real ones (no
  user-enumeration leak).

## Run it locally

```bash
cd blancoo-server
cp .env.example .env   # then edit SESSION_SECRET (long random string)
node server.js         # http://localhost:3000
```

First visit: create the admin account — either on the website (a "Create admin
account" tab appears when none exists) or:

```bash
ADMIN_EMAIL=you@example.com ADMIN_NAME="Mohamed Aissaoui" ADMIN_PASSWORD='a-strong-password' node scripts/seed-admin.mjs
```

Admin login sends a 6-digit code to the admin email. With the default mail
driver (`MAIL_DRIVER=log`) the code is written to `data/outbox/` and printed
in the server log — development only. For real email, see below.

Run the tests (full flow: admin 2FA, shop/courier approval, order to delivery,
code lockout, rate limiting, backup + restore):

```bash
npm test
```

## Deploy it (free hosting)

Recommended: **Railway** (free trial credit) or **Render** (free tier).
Vercel is **not** recommended: this app is a long-running Node server with a
local SQLite file, and Vercel is serverless.

**Railway (easiest):**
1. Push this folder to a GitHub repository (see "Accounts needed" below).
2. In Railway: New Project → Deploy from GitHub → pick the repo.
3. Variables: `SESSION_SECRET` (long random string), `MAIL_DRIVER=resend`,
   `RESEND_API_KEY`, `MAIL_FROM`, `BASE_URL=https://<your-railway-domain>`.
4. Add a **Volume** mounted at `/app/data` so the SQLite database, uploads
   and backups survive restarts (without a volume the disk is ephemeral and
   the database is lost on redeploy — the daily backup + restore is the
   safety net, but a volume is the real fix).
5. Deploy. Railway gives you a public `*.up.railway.app` URL.

**Render (free tier):**
1. Same GitHub repo. New → Web Service → pick the repo, runtime Node.
2. Build command: (none needed — zero dependencies). Start command: `node server.js`.
3. Same variables as above. Add a **Persistent Disk** (Render free tier disks
   are 1 GB; mount at `/app/data`) — same reason as Railway.
4. Deploy. Render gives you a public `*.onrender.com` URL.

**Then point blancoo.xyz at it:** in Spaceship → Domain Manager → blancoo.xyz
→ DNS: remove the current URL-forward to the landing page and add either a
`CNAME` to the Railway/Render hostname, or the `A` record they show you.
(Exact steps depend on the host; both show the DNS values in their dashboard.)
HTTPS is provided by the host automatically — do not turn it off.

**About SQLite on free hosting:** the database is one file (`data/blancoo.db`).
It is fast enough for the verified load (the Hub load test: 100 concurrent
users, 0 errors on SQLite). The limits to know: one server only (no second
instance sharing the file), and the disk must be persistent (volume/disk
above). If Blancoo outgrows it, the move is Postgres — the SQL is standard
enough to migrate, but that is a later step, not needed now.

## Mail (2FA + password reset codes)

Without real email the admin cannot log in (2FA code) and nobody can reset a
password. Two options:

- **Resend (recommended, free 100 emails/day):** sign up at
  https://resend.com, create an API key, set `MAIL_DRIVER=resend`,
  `RESEND_API_KEY`, `MAIL_FROM=Blancoo <no-reply@blancoo.xyz>`. No other
  setup. Domain verification in Resend is optional at first (sends from
  their sandbox domain); verify `blancoo.xyz` later for a clean sender.
- **Log driver (dev only):** `MAIL_DRIVER=log` — codes go to `data/outbox/`
  and the server log. Never use in production.

## What is NOT in this build (still missing)

- **No live deployment.** Nothing was deployed, no hosting account was
  created, no money spent, no link published. Deployment needs the accounts
  below.
- **No migration of the live Hub data.** The Hub artifact (`blancoo-hub`)
  and its data were not touched. Its shops/couriers/orders must be moved by
  exporting a Hub backup and restoring it here (admin → Backups → Restore),
  then every account resets its password (by design — backups never store
  password hashes). Do this only after the new server is live and tested.
- **The merchant/courier phone apps still point at the Hub**, not at this
  server. After deployment, their API base URL must be changed to the new
  server URL (one setting in each app) and re-shared.
- **No Google Play build.** That is a separate step (USD 25 developer
  account, in Mohamed's name) — the web app works in the browser without it.
- **No legal launch pieces** (Algerian reel): commercial register, `.dz`
  domain, hosting in Algeria, data declaration, DPO. This server can run
  anywhere; the legal steps are paperwork, not code.
- **Known limits carried over from the Hub:** no Argon2 (Node has no
  Argon2 built in — scrypt is used instead, which is the standard
  alternative); no per-IP data from the platform (rate limiting uses the
  connecting IP / `X-Forwarded-For`); map tiles come from OpenStreetMap via
  Leaflet (free, no key) — the merchant/courier apps use their own maps.

## Accounts / access the user must provide next

Before this can go live on blancoo.xyz, Mohamed must provide or approve:

1. **GitHub** — the repo for this code. His account is `ycyourchoice3004-droid`
   (already connected to Muse). He must choose the Google account himself at
   sign-in and confirm the repository is created (private is fine).
2. **Hosting signup** — Railway or Render account (email sign-up; free tier).
   No card is needed for Render free / Railway trial.
3. **Resend** — free account + API key, so 2FA and password-reset emails
   actually arrive. (Or another SMTP provider — the mail driver is one file,
   `src/mail.js`.)
4. **Spaceship DNS change** — replace the current blancoo.xyz forwarding
   with the hosting DNS records (he owns the domain; the values come from
   the hosting dashboard after deploy).
5. **A real test in Oran** — one real shop + one real courier, using the
   real-test guide already prepared, before announcing the launch.

## Project layout

```
server.js            entry point (HTTP server + static files + security headers)
src/util.js          config, scrypt hashing, codes, tokens, geo, pricing (55/km, min 250)
src/db.js            SQLite schema + indexes (WAL, FK on)
src/api.js           all routes: auth, merchant, courier, admin, files
src/security.js      rate limiting, CAPTCHA, image magic bytes, CSRF, error-log cap
src/mail.js          mail drivers: log (dev) / Resend (production)
src/backup.js        JSON snapshots, daily 03:14 job, validated restore
src/../public/       the website: index.html + style.css + app.js (AR/FR)
scripts/seed-admin.mjs   create the first admin from env vars
test/smoke.mjs       42 end-to-end checks (npm test)
```

## Test evidence

`npm test` — 42 checks, all passing (19 Dec 2026): admin setup + 2FA login,
shop GPS outside Oran rejected, shop/courier approval flow, order creation
with tampered prices ignored (server computes 55 DZD/km, min 250), order
numbers `#1001+`, 4-digit delivery code, fake image upload rejected, courier
accept guarded (second accept fails), customer data + code hidden from
couriers until acceptance (code never shown to couriers), full stage flow to
delivered, 5 wrong codes lock delivery for 15 min, role guards (403s),
source blocked after 5 failed logins, backup without password hashes,
restore (sessions ended, accounts forced to reset password), finance split
(food 1500 to shop, delivery fee to Blancoo).
