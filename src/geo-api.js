// Phase 2, Step 3 — /api/geo/* routes (28 Dec 2026).
//
// Wiring note: these routes live here, NOT inside handleApi in
// src/api.js. api.js is a single 5,628-line file; a surgical seam in
// server.js (which routes /api/geo/* here before handleApi) keeps it
// untouched. Behaviour is identical to an in-handleApi route: the
// same session helper (getSession, exported by api.js), the same
// general rate-limit bucket, the same error codes, and the same
// metrics wrapper (server.js records every /api/* request).
// Step 3 added GET /api/geo/containment; Step 4 (28 Dec 2026) adds
// GET /api/geo/nearby-pois, /api/geo/search and /api/geo/h3 — all
// three admin-only, while containment stays any-role.

import { config, isNum } from './util.js';
import { getSession, json, err } from './api.js';
import { generalLimiter, rateLimitKey } from './ratelimit.js';
import { recordRateLimited } from './metrics.js';
import { isGeoAvailable, containment, nearbyPois, searchGeo, h3Cell, courierTrail, POI_CATEGORIES } from './geo.js';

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

// Phase 2, Step 4 — admin-only gate for the new geo endpoints.
// Containment (Step 3) stays any-role, as before; the new endpoints
// are admin-first (the admin dashboard is their first consumer), so a
// shop or courier gets a clear 403, not a misleading 404. Same wording
// as the /api/admin/ prefix guard in api.js ('Admin only').
function requireAdminGeo(s, res) {
  if (s.user.role !== 'admin') { err(res, 403, 'FORBIDDEN', 'Admin only'); return false; }
  return true;
}

// Shared lat/lng validation (same ranges as containment): sends 400
// and returns null on bad input, otherwise { lat, lng }.
function parseLatLng(q, res) {
  const lat = Number(q.lat);
  const lng = Number(q.lng);
  if (!isNum(lat) || !isNum(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    err(res, 400, 'INVALID_INPUT', 'lat and lng query parameters are required');
    return null;
  }
  return { lat, lng };
}

// Integer query parameter with a default and an inclusive range:
// sends 400 and returns null when present but out of range / not an
// integer; returns the default when absent.
function parseIntParam(q, res, name, def, min, max) {
  if (q[name] === undefined || q[name] === '') return def;
  const v = Number(q[name]);
  if (!Number.isInteger(v) || v < min || v > max) {
    err(res, 400, 'INVALID_INPUT', `${name} must be an integer between ${min} and ${max}`);
    return null;
  }
  return v;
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
    const ll = parseLatLng(q, res);
    if (!ll) return undefined; // response already sent (400)
    const { lat, lng } = ll;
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

  // Phase 2, Step 4 — nearby POIs (admin only).
  // KNN-ordered, nearest first; ?category= filters to one of the 17
  // names (unknown category is a 400, not a silent empty result).
  // Hard cap: limit 1..100, offset 0..10000. Radius 1..50000 m,
  // default 2000 m.
  if (p === '/api/geo/nearby-pois' && req.method === 'GET') {
    const s = requireAuthGeo(db, req, res);
    if (!s) return undefined; // response already sent (401/403)
    if (!requireAdminGeo(s, res)) return undefined; // 403
    const ll = parseLatLng(q, res);
    if (!ll) return undefined; // response already sent (400)
    const { lat, lng } = ll;
    const radiusM = parseIntParam(q, res, 'radius_m', 2000, 1, 50000);
    if (radiusM === null) return undefined; // response already sent (400)
    const limit = parseIntParam(q, res, 'limit', 20, 1, 100);
    if (limit === null) return undefined; // response already sent (400)
    const offset = parseIntParam(q, res, 'offset', 0, 0, 10000);
    if (offset === null) return undefined; // response already sent (400)
    const category = (q.category === undefined || q.category === '') ? null : String(q.category);
    if (category !== null && !POI_CATEGORIES.includes(category)) {
      return err(res, 400, 'INVALID_INPUT', 'category must be one of: ' + POI_CATEGORIES.join(', '));
    }
    if (!isGeoAvailable()) {
      return err(res, 503, 'GEO_UNAVAILABLE', 'Geospatial database is not configured');
    }
    try {
      const result = await nearbyPois(lat, lng, radiusM, category, limit, offset);
      return json(res, 200, { ok: true, lat, lng, radius_m: radiusM, category, limit, offset, total: result.total, items: result.items });
    } catch (e) {
      console.error('[geo] nearby-pois failed:', e?.message || e);
      return err(res, 503, 'GEO_ERROR', 'Geospatial lookup failed');
    }
  }

  // Phase 2, Step 4 — name search over streets + POIs (admin only).
  // ?q= is required, 2..100 chars after trimming; limit 1..50,
  // default 20. POIs sort before streets; streets return their
  // centroid as the pin position.
  if (p === '/api/geo/search' && req.method === 'GET') {
    const s = requireAuthGeo(db, req, res);
    if (!s) return undefined; // response already sent (401/403)
    if (!requireAdminGeo(s, res)) return undefined; // 403
    const query = typeof q.q === 'string' ? q.q.trim() : '';
    if (query.length < 2 || query.length > 100) {
      return err(res, 400, 'INVALID_INPUT', 'q query parameter is required (2-100 characters)');
    }
    const limit = parseIntParam(q, res, 'limit', 20, 1, 50);
    if (limit === null) return undefined; // response already sent (400)
    if (!isGeoAvailable()) {
      return err(res, 503, 'GEO_UNAVAILABLE', 'Geospatial database is not configured');
    }
    try {
      const items = await searchGeo(query, limit);
      return json(res, 200, { ok: true, q: query, limit, items });
    } catch (e) {
      console.error('[geo] search failed:', e?.message || e);
      return err(res, 503, 'GEO_ERROR', 'Geospatial lookup failed');
    }
  }

  // Phase 2, Step 4 — H3 cell for a point (admin only).
  // Pure computation in Node (h3-js): needs NO database, so there is
  // no GEO_UNAVAILABLE here — it answers 200 even when DATABASE_URL
  // is unset. Res 0..15, default 8 (primary); 7 is the overview,
  // 9 the hotspots.
  if (p === '/api/geo/h3' && req.method === 'GET') {
    const s = requireAuthGeo(db, req, res);
    if (!s) return undefined; // response already sent (401/403)
    if (!requireAdminGeo(s, res)) return undefined; // 403
    const ll = parseLatLng(q, res);
    if (!ll) return undefined; // response already sent (400)
    const { lat, lng } = ll;
    const resolution = parseIntParam(q, res, 'res', 8, 0, 15);
    if (resolution === null) return undefined; // response already sent (400)
    try {
      const cell = await h3Cell(lat, lng, resolution);
      return json(res, 200, { ok: true, lat, lng, res: resolution, cell });
    } catch (e) {
      console.error('[geo] h3 failed:', e?.message || e);
      return err(res, 503, 'GEO_ERROR', 'H3 lookup failed');
    }
  }

  // Phase 2, Step 6 — courier trail (admin only).
  // ?courier_id= is required; ?from= / ?to= are ISO timestamps
  // (default: last 24 h); limit 1..1000, default 1000. Time-ordered.
  if (p === '/api/geo/courier-trail' && req.method === 'GET') {
    const s = requireAuthGeo(db, req, res);
    if (!s) return undefined; // response already sent (401/403)
    if (!requireAdminGeo(s, res)) return undefined; // 403
    const courierId = typeof q.courier_id === 'string' ? q.courier_id.trim() : '';
    if (!courierId || courierId.length > 64) {
      return err(res, 400, 'INVALID_INPUT', 'courier_id query parameter is required');
    }
    const now = Date.now();
    const toMs = q.to === undefined || q.to === '' ? now : Date.parse(String(q.to));
    const fromMs = q.from === undefined || q.from === '' ? now - 24 * 60 * 60 * 1000 : Date.parse(String(q.from));
    if (!Number.isFinite(toMs) || !Number.isFinite(fromMs) || fromMs > toMs) {
      return err(res, 400, 'INVALID_INPUT', 'from and to must be ISO timestamps with from <= to');
    }
    const limit = parseIntParam(q, res, 'limit', 1000, 1, 1000);
    if (limit === null) return undefined; // response already sent (400)
    if (!isGeoAvailable()) {
      return err(res, 503, 'GEO_UNAVAILABLE', 'Geospatial database is not configured');
    }
    try {
      const points = await courierTrail(courierId, new Date(fromMs).toISOString(), new Date(toMs).toISOString(), limit);
      return json(res, 200, { ok: true, courier_id: courierId, from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), limit, count: points.length, points });
    } catch (e) {
      console.error('[geo] courier-trail failed:', e?.message || e);
      return err(res, 503, 'GEO_ERROR', 'Geospatial lookup failed');
    }
  }

  return err(res, 404, 'NOT_FOUND', 'Unknown geo endpoint');
}
