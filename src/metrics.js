// Observability — in-memory request metrics (no dependency, no storage).
//
// Recorded for every /api/* request (see server.js, res 'finish'):
// total requests, counts by status class, per-route counts + errors +
// average / p50 / p95 latency (from a fixed ms histogram — no
// unbounded per-request storage). Route names are normalised so a
// random id segment (o_xxx, tk_xxx, ...) collapses to :id and the
// route table cannot grow without bound.
//
// snapshot() also folds in the cache stats, the queue stats (via a
// provider registered by src/queue.js) and the circuit-breaker
// states. Served at GET /api/admin/metrics (admin only). The
// error_logs table (POST /api/log-error, GET /api/admin/errors)
// already existed — this adds the missing request/latency half.
import { cache } from './cache.js';
import { breakerSnapshots } from './breaker.js';

const startedAt = Date.now();
// Latency histogram edges (ms). p50/p95 are reported as the edge of
// the bucket they fall in — an upper bound, not an exact percentile.
const LATENCY_BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];

let total = 0;
let byStatus = { '2xx': 0, '4xx': 0, '5xx': 0, other: 0 };
let rateLimited = 0;
// Phase 2, Step 6: failed courier-position history writes. The sync is
// fail-open, so these never surface as 5xx on /api/courier/gps — this
// counter is the only visibility. Reported in snapshot() under requests.
let geoHistoryFailures = 0;
// route -> { count, errors, sumMs, buckets: [...] }
const routes = new Map();
let queueStatsProvider = null;
export function setQueueStatsProvider(fn) { queueStatsProvider = fn; }

// Collapse random id segments so /api/admin/orders/o_abc… and
// /api/admin/orders/o_def… count as one route.
export function normalizeRoute(p) {
  return p.split('/').map((seg) => {
    if (/^[a-z]+_[0-9a-f]{24}$/.test(seg)) return ':id';
    if (/^[0-9a-f]{32}$/.test(seg) || /^[0-9a-f]{48}$/.test(seg)) return ':id';
    return seg;
  }).join('/');
}

export function recordRequest(route, status, ms) {
  total++;
  const bucket = status >= 200 && status < 300 ? '2xx'
    : status >= 400 && status < 500 ? '4xx'
    : status >= 500 ? '5xx' : 'other';
  byStatus[bucket]++;
  let r = routes.get(route);
  if (!r) {
    r = { count: 0, errors: 0, sumMs: 0, buckets: new Array(LATENCY_BUCKETS.length + 1).fill(0) };
    routes.set(route, r);
  }
  r.count++;
  if (status >= 500) r.errors++;
  r.sumMs += ms;
  const i = LATENCY_BUCKETS.findIndex((b) => ms <= b);
  r.buckets[i === -1 ? LATENCY_BUCKETS.length : i]++;
}

export function recordRateLimited() { rateLimited++; }

// Phase 2, Step 5 (28 Dec 2026): how many times the order-create
// zone check failed open (geo error while GEO_ZONE_ENFORCEMENT is
// on — the order proceeds, so it never shows up as a 5xx). Surfaced
// in GET /api/admin/metrics as geo_zone_fail_open; an admin watching
// that number grow knows the geo sidecar is down.
let geoZoneFailOpen = 0;
export function recordGeoZoneFailOpen() { geoZoneFailOpen++; }
export function recordGeoHistoryFailure() { geoHistoryFailures++; }

function histogramPercentile(buckets, count, pct) {
  if (!count) return 0;
  const target = Math.ceil(count * pct);
  let seen = 0;
  for (let i = 0; i < buckets.length; i++) {
    seen += buckets[i];
    if (seen >= target) return i < LATENCY_BUCKETS.length ? LATENCY_BUCKETS[i] : 5000;
  }
  return 5000;
}

export function snapshot() {
  const routeList = [...routes.entries()].map(([route, r]) => ({
    route,
    requests: r.count,
    errors: r.errors,
    avg_ms: r.count ? Math.round(r.sumMs / r.count) : 0,
    p50_ms: histogramPercentile(r.buckets, r.count, 0.5),
    p95_ms: histogramPercentile(r.buckets, r.count, 0.95),
  })).sort((a, b) => b.requests - a.requests);
  return {
    uptime_sec: Math.round((Date.now() - startedAt) / 1000),
    requests: { total, by_status: byStatus, rate_limited: rateLimited, geo_history_failures: geoHistoryFailures },
    geo_zone_fail_open: geoZoneFailOpen,
    routes: routeList,
    cache: cache.stats(),
    queue: queueStatsProvider ? queueStatsProvider() : { depth: 0, active: 0, processed: 0, dead: 0 },
    breakers: breakerSnapshots(),
  };
}

export function resetMetrics() {
  total = 0;
  byStatus = { '2xx': 0, '4xx': 0, '5xx': 0, other: 0 };
  rateLimited = 0;
  geoZoneFailOpen = 0;
  geoHistoryFailures = 0;
  routes.clear();
}
