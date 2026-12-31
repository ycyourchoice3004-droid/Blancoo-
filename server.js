// Blancoo Server — entry point. Serves the admin website + API.
// Two dependencies: pg (Phase 2 Step 3 — PostGIS) and h3-js
// (Phase 2 Step 4 — H3 cells, 28 Dec 2026):
// node:http + node:sqlite + node:crypto + pg + h3-js. If server.js starts
// without DATABASE_URL, geo features are simply unavailable (see
// src/geo.js) — the server still boots and serves exactly as before.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, config } from './src/util.js';
import { openDb } from './src/db.js';
import { handleApi, err, CORS_ALLOWED_ORIGINS } from './src/api.js';
import { handleGeoApi } from './src/geo-api.js';
import { getGeoSchemaVersion, schedulePositionCleanup } from './src/geo.js';
import { scheduleDailyBackup } from './src/backup.js';
import { recordRequest, normalizeRoute } from './src/metrics.js';

loadEnv();
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const db = openDb(path.isAbsolute(config.dbPath) ? config.dbPath : path.join(ROOT, config.dbPath));

for (const d of [config.uploadDir, config.backupDir]) fs.mkdirSync(path.isAbsolute(d) ? d : path.join(ROOT, d), { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serveStatic(req, res, pathname) {
  // PRIVACY (22 Dec 2026): /privacy serves the static privacy policy page
  // (public/privacy.html — Arabic + French). Explicit route, no SPA fallback.
  let file = pathname === '/' ? 'index.html' : pathname === '/privacy' ? 'privacy.html' : pathname.slice(1);
  file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(PUBLIC, file);
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  const ext = path.extname(full);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(full).pipe(res);
}

// Stage 1 — CORS (D-19, Option A): Blancoo origins only, WITH
// credentials. An allowlisted Origin gets Access-Control-Allow-Origin
// (exact origin, never '*') + Vary: Origin +
// Access-Control-Allow-Credentials. A preflight (OPTIONS) from an
// allowlisted origin is answered 204 here with the methods/headers the
// apps actually send (Content-Type, X-CSRF-Token, Idempotency-Key).
// Any other origin gets no CORS headers at all and falls through to
// normal handling (which 401s an unauthenticated preflight) — the
// browser then blocks the call, as it should.
function handleCors(req, res) {
  const origin = req.headers.origin;
  if (!origin || !CORS_ALLOWED_ORIGINS.includes(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token, Idempotency-Key');
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  // Security headers on every response (HTTPS itself must come from the host/proxy).
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
  // PHASE 13 A5: Content-Security-Policy + Strict-Transport-Security.
  // The policy is written around what the admin UI actually loads, so it
  // does not break it: Leaflet JS/CSS come from unpkg.com (see
  // public/index.html), map tiles are <img> from any https: host (CARTO /
  // OSM), the CAPTCHA is a data: image, and the page's own inline style
  // attributes need 'unsafe-inline' for style-src. There are NO inline
  // <script> blocks and no inline event-handler attributes anywhere in
  // the UI, so script-src stays strict (no 'unsafe-inline'). HSTS is
  // ignored by browsers over plain http (local dev) and enforced once
  // the app is served over https (Railway).
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://unpkg.com; style-src 'self' https://unpkg.com 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  const url = new URL(req.url, 'http://localhost');
  // Stage 1 — CORS (D-19): answered here, before routing, rate
  // limiting and auth — a preflight carries no session and must never
  // be rate-limited or 401'd. handleCors returns true when it already
  // ended the response (allowlisted preflight).
  if (url.pathname.startsWith('/api/') && handleCors(req, res)) return;
  try {
    if (url.pathname.startsWith('/api/')) {
      // Observability (26 Dec 2026): every API request is timed and
      // counted by route (see src/metrics.js, GET /api/admin/metrics).
      // 'finish' fires for every outcome — handler return, thrown
      // error, 429 — so the counts stay complete.
      const started = Date.now();
      res.on('finish', () => recordRequest(normalizeRoute(url.pathname), res.statusCode || 500, Date.now() - started));
      // Phase 2, Step 3: /api/geo/* routes live in src/geo-api.js, not
      // in handleApi — see that file for the wiring note.
      if (url.pathname.startsWith('/api/geo/')) await handleGeoApi(db, req, res, url);
      else await handleApi(db, req, res, url);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (e) {
    console.error('[server error]', e);
    if (!res.headersSent) err(res, 500, 'SERVER_ERROR', 'Something went wrong');
  }
});

server.listen(config.port, () => {
  console.log(`Blancoo server listening on http://localhost:${config.port}`);
  console.log(`Database: ${config.dbPath} | Mail driver: ${config.mailDriver} | Admin 2FA: ${config.admin2fa ? 'on' : 'off'}`);
  // Phase 2, Step 4 (28 Dec 2026): log the applied geo schema version
  // (0 = no migrations recorded). Non-blocking and never breaks boot:
  // getGeoSchemaVersion() returns 0 on any error (no DATABASE_URL, no
  // version table, unreachable DB). Logged only when the geo sidecar
  // is configured at all.
  if (process.env.DATABASE_URL) {
    getGeoSchemaVersion().then((v) => console.log(`Geo schema version: ${v}`)).catch(() => {});
  }
  // PHASE 3 (20 Dec 2026): fail-open defaults must shout at boot.
  // A default SESSION_SECRET means session-token HMACs use a value
  // published in the repo; the 'log' mail driver writes 2FA/reset codes
  // to the console and data/outbox/*.json. Both are survivable in local
  // dev, dangerous in production — verify the live env (see the Phase 3
  // report: SESSION_SECRET live check is a main-agent step).
  if (config.sessionSecret === 'change-me-to-a-long-random-secret') {
    console.warn('[security] WARNING: SESSION_SECRET is the published default — set a long random SESSION_SECRET in production.');
  }
  if (config.mailDriver === 'log') {
    console.warn('[security] WARNING: MAIL_DRIVER=log — 2FA/reset codes are printed to the console and saved under data/outbox/. Use MAIL_DRIVER=resend in production.');
  }
  // Stage 1 — server push / VAPID (D-06): without keys the server
  // stores subscriptions but never sends a push. Generate a pair with
  // `node scripts/gen-vapid-keys.mjs` and set VAPID_PUBLIC_KEY /
  // VAPID_PRIVATE_KEY in Railway env.
  if (!config.vapidPublicKey || !config.vapidPrivateKey) {
    console.warn('[push] WARNING: VAPID keys not configured — server push is disabled (subscriptions are stored but nothing is sent).');
  }
  const hasAdmin = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='admin'").get().c;
  if (!hasAdmin) console.log('No admin account yet — create one at /api/setup-admin or run: npm run seed:admin');
  scheduleDailyBackup(db);
  // Phase 2, Step 6 (28 Dec 2026): courier position history retention
  // (7 days). Only when the geo sidecar is configured at all.
  if (process.env.DATABASE_URL) schedulePositionCleanup();
});
