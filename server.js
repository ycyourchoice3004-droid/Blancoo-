// Blancoo Server — entry point. Serves the admin website + API.
// Zero dependencies: node:http + node:sqlite + node:crypto only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, config } from './src/util.js';
import { openDb } from './src/db.js';
import { handleApi, err } from './src/api.js';
import { scheduleDailyBackup } from './src/backup.js';

loadEnv();
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const db = openDb(path.isAbsolute(config.dbPath) ? config.dbPath : path.join(ROOT, config.dbPath));

for (const d of [config.uploadDir, config.backupDir]) fs.mkdirSync(path.isAbsolute(d) ? d : path.join(ROOT, d), { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serveStatic(req, res, pathname) {
  let file = pathname === '/' ? 'index.html' : pathname.slice(1);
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

const server = http.createServer(async (req, res) => {
  // Security headers on every response (HTTPS itself must come from the host/proxy).
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(db, req, res, url);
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
  const hasAdmin = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='admin'").get().c;
  if (!hasAdmin) console.log('No admin account yet — create one at /api/setup-admin or run: npm run seed:admin');
  scheduleDailyBackup(db);
});
