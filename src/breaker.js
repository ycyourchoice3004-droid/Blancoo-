// Circuit breaker — fail fast on a dead external service instead of
// letting every request hang on it and drag the server down.
//
// One breaker per external service: resend (mail), telegram, osrm
// (road geometry), google (OAuth token + JWKS). Closed = calls pass
// through; after `failureThreshold` consecutive failures the breaker
// OPENS for `cooldownMs` (default 60 s) and calls fail immediately
// with CIRCUIT_OPEN — no socket, no wait. After the cooldown one
// probe is allowed (half-open): success closes it, failure re-opens.
//
// What each caller does on CIRCUIT_OPEN:
//   - mail: the job fails and the queue retries it later; a 2FA/reset
//     login surfaces a 500 until Resend recovers (fail-fast, honest —
//     the code is already stored, the mail is the only missing step).
//   - telegram: already fail-open by design — logged, skipped.
//   - osrm: the existing 'direct' straight-segments fallback answers.
//   - google: the OAuth callback redirects with google_failed.
// Only TRANSPORT failures count: a Google token that fails signature
// verification is a bad token, not a dead Google, so it never trips
// the breaker. States are visible in /api/admin/metrics.
export class CircuitBreaker {
  constructor(name, { failureThreshold = 5, cooldownMs = 60000 } = {}) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.cooldownMs = cooldownMs;
    this.state = 'closed';
    this.failures = 0;
    this.openedAt = 0;
  }
  async call(fn) {
    if (this.state === 'open') {
      if (Date.now() - this.openedAt >= this.cooldownMs) {
        this.state = 'half-open';
        console.warn(`[breaker] ${this.name} half-open — probing`);
      } else {
        const e = new Error(`CIRCUIT_OPEN: ${this.name}`);
        e.code = 'CIRCUIT_OPEN';
        throw e;
      }
    }
    try {
      const r = await fn();
      this.onSuccess();
      return r;
    } catch (e) {
      this.onFailure();
      throw e;
    }
  }
  onSuccess() {
    if (this.state === 'half-open') {
      this.state = 'closed';
      this.failures = 0;
      console.log(`[breaker] ${this.name} closed — service recovered`);
    } else {
      this.failures = 0;
    }
  }
  onFailure() {
    this.failures++;
    if (this.state === 'half-open' || this.failures >= this.failureThreshold) {
      if (this.state !== 'open') {
        console.error(`[breaker] ${this.name} OPEN after ${this.failures} failure(s) — failing fast for ${this.cooldownMs / 1000}s`);
      }
      this.state = 'open';
      this.openedAt = Date.now();
    }
  }
  snapshot() {
    return { name: this.name, state: this.state, failures: this.failures, opened_at: this.openedAt || null };
  }
  reset() { this.state = 'closed'; this.failures = 0; this.openedAt = 0; }
}

export const breakers = {
  resend: new CircuitBreaker('resend'),
  telegram: new CircuitBreaker('telegram'),
  osrm: new CircuitBreaker('osrm'),
  google: new CircuitBreaker('google'),
};

export function breakerSnapshots() {
  return Object.values(breakers).map((b) => b.snapshot());
}
export function resetBreakers() {
  for (const b of Object.values(breakers)) b.reset();
}
