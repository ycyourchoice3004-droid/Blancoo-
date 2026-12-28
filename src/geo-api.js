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

import { config, isNum, cleanStr } from './util.js';
import { getSession, json, err, readBody } from './api.js';
import { generalLimiter, rateLimitKey } from './ratelimit.js';
import { recordRateLimited } from './metrics.js';
import { isGeoAvailable, containment, nearbyPois, searchGeo, h3Cell, courierTrail, POI_CATEGORIES, listZones, createZone, updateZone, deleteZone, getZone, zoneTest } from './geo.js';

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

  // Phase 2, Step 5 — list delivery zones (admin only).
  // Geometries are simplified to ~100 m server-side (see listZones
  // in geo.js); the full boundaries (~820 KB) never reach the browser.
  if (p === '/api/geo/zones' && req.method === 'GET') {
    const s = requireAuthGeo(db, req, res);
    if (!s) return undefined; // response already sent (401/403)
    if (!requireAdminGeo(s, res)) return undefined; // 403
    if (!isGeoAvailable()) {
      return err(res, 503, 'GEO_UNAVAILABLE', 'Geospatial database is not configured');
    }
    try {
      const zones = await listZones();
      return json(res, 200, { ok: true, zones });
    } catch (e) {
      console.error('[geo] zones failed:', e?.message || e);
      return err(res, 503, 'GEO_ERROR', 'Geospatial lookup failed');
    }
  }

  // Phase 2, Step 5 — zone CRUD + dry-run (admin only).
  // POST creates a zone (active by default); PATCH edits name /
  // active / rules / geometry; DELETE deactivates (soft delete —
  // zones are never hard-deleted, see deleteZone in geo.js).
  // GET /api/geo/zones/:id/test?lat&lng dry-runs the eligibility
  // check for one point against one zone (and the global decision)
  // without creating an order. Every mutation writes a zone_audit
  // row. Bodies are capped at 1 MB; geometries at 20,000 points.
  const zoneIdMatch = p.match(/^\/api\/geo\/zones\/(\d+)$/);
  const zoneTestMatch = p.match(/^\/api\/geo\/zones\/(\d+)\/test$/);

  if (zoneTestMatch && req.method === 'GET') {
    const s = requireAuthGeo(db, req, res);
    if (!s) return undefined; // response already sent (401/403)
    if (!requireAdminGeo(s, res)) return undefined; // 403
    const ll = parseLatLng(q, res);
    if (!ll) return undefined; // response already sent (400)
    const { lat, lng } = ll;
    if (!isGeoAvailable()) {
      return err(res, 503, 'GEO_UNAVAILABLE', 'Geospatial database is not configured');
    }
    try {
      const zone = await getZone(Number(zoneTestMatch[1]));
      if (!zone) return err(res, 404, 'ZONE_NOT_FOUND', 'No delivery zone with that id');
      const result = await zoneTest(lat, lng, zone.id);
      return json(res, 200, { ok: true, lat, lng, zone, ...result });
    } catch (e) {
      console.error('[geo] zone test failed:', e?.message || e);
      return err(res, 503, 'GEO_ERROR', 'Geospatial lookup failed');
    }
  }

  if (p === '/api/geo/zones' && req.method === 'POST') {
    const s = requireAuthGeo(db, req, res);
    if (!s) return undefined; // response already sent (401/403)
    if (!requireAdminGeo(s, res)) return undefined; // 403
    let b;
    try {
      b = await readBody(req, 1024 * 1024);
    } catch (e) {
      if (e.message === 'BODY_TOO_LARGE') return err(res, 413, 'BODY_TOO_LARGE', 'Request is too large');
      return err(res, 400, 'BAD_JSON', 'Invalid JSON body');
    }
    const nameAr = cleanStr(b.name_ar || '', 100) || null;
    const nameFr = cleanStr(b.name_fr || '', 100) || null;
    if (!nameAr && !nameFr) return err(res, 400, 'INVALID_INPUT', 'A zone needs a name (name_ar or name_fr)');
    const geomCheck = validateZoneGeometryInput(b.geom);
    if (!geomCheck.ok) return err(res, 400, 'INVALID_INPUT', geomCheck.reason);
    if (b.rules !== undefined && (typeof b.rules !== 'object' || b.rules === null || Array.isArray(b.rules))) {
      return err(res, 400, 'INVALID_INPUT', 'rules must be an object');
    }
    if (!isGeoAvailable()) {
      return err(res, 503, 'GEO_UNAVAILABLE', 'Geospatial database is not configured');
    }
    try {
      const zone = await createZone({
        nameAr, nameFr, geomGeoJSON: b.geom, rules: b.rules || {},
        createdBy: 'admin:' + s.user.id, adminId: s.user.id,
      });
      return json(res, 200, { ok: true, zone });
    } catch (e) {
      if (e.message === 'ZONE_GEOM_INVALID') return err(res, 400, 'ZONE_GEOM_INVALID', 'The zone geometry is not a valid polygon');
      if (e.message === 'ZONE_GEOM_EMPTY') return err(res, 400, 'ZONE_GEOM_EMPTY', 'The zone geometry has zero area');
      if (e.message === 'ZONE_OUTSIDE_ORAN') return err(res, 400, 'ZONE_OUTSIDE_ORAN', 'The zone does not intersect Oran wilaya');
      console.error('[geo] zone create failed:', e?.message || e);
      return err(res, 503, 'GEO_ERROR', 'Geospatial lookup failed');
    }
  }

  if (zoneIdMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
    const s = requireAuthGeo(db, req, res);
    if (!s) return undefined; // response already sent (401/403)
    if (!requireAdminGeo(s, res)) return undefined; // 403
    const zoneId = Number(zoneIdMatch[1]);
    try {
      if (req.method === 'DELETE') {
        if (!isGeoAvailable()) {
          return err(res, 503, 'GEO_UNAVAILABLE', 'Geospatial database is not configured');
        }
        const zone = await deleteZone(zoneId, s.user.id);
        return json(res, 200, { ok: true, zone });
      }
      let b;
      try {
        b = await readBody(req, 1024 * 1024);
      } catch (e) {
        if (e.message === 'BODY_TOO_LARGE') return err(res, 413, 'BODY_TOO_LARGE', 'Request is too large');
        return err(res, 400, 'BAD_JSON', 'Invalid JSON body');
      }
      const patch = { adminId: s.user.id };
      if (b.name_ar !== undefined) patch.nameAr = cleanStr(b.name_ar || '', 100) || null;
      if (b.name_fr !== undefined) patch.nameFr = cleanStr(b.name_fr || '', 100) || null;
      if (b.active !== undefined) {
        if (typeof b.active !== 'boolean') return err(res, 400, 'INVALID_INPUT', 'active must be a boolean');
        patch.active = b.active;
      }
      if (b.rules !== undefined) {
        if (typeof b.rules !== 'object' || b.rules === null || Array.isArray(b.rules)) {
          return err(res, 400, 'INVALID_INPUT', 'rules must be an object');
        }
        patch.rules = b.rules;
      }
      if (b.geom !== undefined) {
        const geomCheck = validateZoneGeometryInput(b.geom);
        if (!geomCheck.ok) return err(res, 400, 'INVALID_INPUT', geomCheck.reason);
        patch.geomGeoJSON = b.geom;
      }
      // Body validated first (400s above), then the geo check —
      // so a malformed PATCH is a 400 even when the geo DB is down.
      if (!isGeoAvailable()) {
        return err(res, 503, 'GEO_UNAVAILABLE', 'Geospatial database is not configured');
      }
      const zone = await updateZone(zoneId, patch);
      return json(res, 200, { ok: true, zone });
    } catch (e) {
      if (e.message === 'ZONE_NOT_FOUND') return err(res, 404, 'ZONE_NOT_FOUND', 'No delivery zone with that id');
      if (e.message === 'ZONE_NO_CHANGES') return err(res, 400, 'INVALID_INPUT', 'Nothing to update');
      if (e.message === 'ZONE_GEOM_INVALID') return err(res, 400, 'ZONE_GEOM_INVALID', 'The zone geometry is not a valid polygon');
      if (e.message === 'ZONE_GEOM_EMPTY') return err(res, 400, 'ZONE_GEOM_EMPTY', 'The zone geometry has zero area');
      if (e.message === 'ZONE_OUTSIDE_ORAN') return err(res, 400, 'ZONE_OUTSIDE_ORAN', 'The zone does not intersect Oran wilaya');
      console.error('[geo] zone update failed:', e?.message || e);
      return err(res, 503, 'GEO_ERROR', 'Geospatial lookup failed');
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

// Structural validation of an admin-supplied zone geometry
// (Node-side, no database): Polygon/MultiPolygon type, every ring
// >= 4 finite [lng, lat] points, total point count capped (a zone
// with more than 20,000 points is a 400 — the 26 commune boundaries
// together hold ~15,000). PostGIS re-validates what only it can know
// (ST_IsValid, area, intersection with the wilaya) in geo.js.
const MAX_ZONE_POINTS = 20000;
function validateZoneGeometryInput(geom) {
  if (!geom || typeof geom !== 'object') return { ok: false, reason: 'geom must be a GeoJSON Polygon or MultiPolygon object' };
  if (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon') return { ok: false, reason: 'geom.type must be Polygon or MultiPolygon' };
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  if (!Array.isArray(polys) || !polys.length) return { ok: false, reason: 'geom.coordinates is empty' };
  let points = 0;
  for (const poly of polys) {
    if (!Array.isArray(poly) || !poly.length) return { ok: false, reason: 'polygon with no rings' };
    for (const ring of poly) {
      if (!Array.isArray(ring) || ring.length < 4) return { ok: false, reason: 'ring with fewer than 4 points' };
      for (const pt of ring) {
        if (!Array.isArray(pt) || pt.length < 2 || !isNum(pt[0]) || !isNum(pt[1])) {
          return { ok: false, reason: 'ring point is not [lng, lat] numbers' };
        }
        if (++points > MAX_ZONE_POINTS) return { ok: false, reason: `geometry has more than ${MAX_ZONE_POINTS} points` };
      }
    }
  }
  return { ok: true };
}
