// Caching — a tiny in-memory TTL cache, zero dependencies.
//
// What is cached (and why it is safe):
//   - delivery-prices (60 s, invalidated on save): read on EVERY order
//     creation; the row changes only when the admin edits the price.
//   - stats:admin / stats:shop:<id> / stats:courier:<id> (5 s): the
//     dashboard counters the apps poll. A 5 s-old counter is fine for
//     a dashboard; the order data itself is never cached.
// What is deliberately NOT cached:
//   - order lists / boards / available-orders: auto-dispatch freshness
//     matters (a courier must see a new order immediately), so those
//     stay live reads. The board endpoints already collapsed 5 polling
//     calls into 1 (20 Dec 2026), which was the bigger win.
//   - anything user-specific beyond the keys above.
//
// The cache is per-process (Railway runs one instance). Stats are
// exposed through /api/admin/metrics so a hit-rate of ~0 would show.
export class TtlCache {
  constructor({ maxEntries = 500 } = {}) {
    this.maxEntries = maxEntries;
    this.map = new Map(); // key -> { value, expiresAt }
    this.hits = 0;
    this.misses = 0;
  }
  get(key) {
    const e = this.map.get(key);
    if (!e) { this.misses++; return undefined; }
    if (Date.now() > e.expiresAt) { this.map.delete(key); this.misses++; return undefined; }
    this.hits++;
    return e.value;
  }
  set(key, value, ttlMs) {
    if (this.map.size >= this.maxEntries && !this.map.has(key)) {
      // Evict the oldest entry (Map keeps insertion order).
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
  invalidate(key) { this.map.delete(key); }
  invalidatePrefix(prefix) {
    for (const k of this.map.keys()) if (k.startsWith(prefix)) this.map.delete(k);
  }
  stats() { return { hits: this.hits, misses: this.misses, size: this.map.size }; }
  reset() { this.map.clear(); this.hits = 0; this.misses = 0; }
}

export const cache = new TtlCache();

// Perf (26 Dec 2026, fix #8): plain-function API over the singleton,
// for the perf-15 test and any caller that prefers functions over the
// class. Same store, same TTL semantics as TtlCache.
export function cacheGet(key) { return cache.get(key); }
export function cacheSet(key, value, ttlMs) { cache.set(key, value, ttlMs); return value; }
export function cacheDel(key) { cache.invalidate(key); }
export function cacheOrCompute(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const v = fn();
  cache.set(key, v, ttlMs);
  return v;
}
export function cacheClear() { cache.reset(); }
