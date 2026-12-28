// Phase 2, Step 3 — /api/geo/* routes (28 Dec 2026).
//
// Wiring note: these routes live here, NOT inside handleApi in
// src/api.js. api.js is a single 5,628-line file; a surgical seam in
// server.js (which routes /api/geo/* here before handleApi) keeps it
// untouched. Behaviour is identical to an in-handleApi route: the
// same session helper (getSession, exported by api.js), the same
// general rate-limit bucket, the same error codes, and the same
// metrics wrapper (server.js records every /api/* request).
// Only GET /api/geo/containment exists in Step 3.

import { config, isNum } from './util.js';
import { getSession, json, err } from './api.js';
import { generalLimiter, rateLimitKey } from './ratelimit.js';
import { recordRateLimited } from './metrics.js';
import { isGeoAvailable, containment } from './geo.js';

// Mirror of requireAuth in api.js (module-private there): a missing
// or expired session is 401, an account forced to reset its password
// is 403. CSRF does not apply: this module serves GET only, and
// csrfOk() in api.js already returns true for GET/HEAD.
function requireAuthGeo(db, req, res) {
  const s = getSession(db, req, res);
  if (!s) { err(res, 401, 'UNAUTHORIZED', 'Login required'); return null; }
  if (s.user.must_reset_password) { err(res, 403, 'MUST_RESET_PASSWORD', 'Password reset required'); return null; }
  return s;
}

function sourceOf(req) {
  return (config.trustProxy ? (req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '')
    || req.socket.remoteAddress || 'unknown';
}

export async function handleGeoApi(db, req, res, url) {
  const p = url.pathname;
  const q = Object.fromEntries(url.searchParams);

  // Same general rate-limit bucket as any other non-auth, non-order
  // route in handleApi (120/min per session/IP, 429 + Retry-After).
  const rl = generalLimiter.check(rateLimitKey(req, sourceOf(req)));
  if (!rl.allowed) {
    recordRateLimited();
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    return err(res, 429, 'RATE_LIMITED', `Too many requests. Try again in ${rl.retryAfterSec}s.`);
  }

  if (p === '/api/geo/containment' && req.method === 'GET') {
    const s = requireAuthGeo(db, req, res);
    if (!s) return undefined; // response already sent (401/403)
    const lat = Number(q.lat);
    const lng = Number(q.lng);
    if (!isNum(lat) || !isNum(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return err(res, 400, 'INVALID_INPUT', 'lat and lng query parameters are required');
    }
    if (!isGeoAvailable()) {
      return err(res, 503, 'GEO_UNAVAILABLE', 'Geospatial database is not configured');
    }
    try {
      const result = await containment(lat, lng);
      return json(res, 200, { ok: true, lat, lng, ...result });
    } catch (e) {
      // Never leak Postgres internals in the response (same err()
      // pattern as the rest of the API: codes, not internals).
      console.error('[geo] containment failed:', e?.message || e);
      return err(res, 503, 'GEO_ERROR', 'Geospatial lookup failed');
    }
  }

  return err(res, 404, 'NOT_FOUND', 'Unknown geo endpoint');
}
