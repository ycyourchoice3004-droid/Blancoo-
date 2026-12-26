// Background job queue — mail + Telegram without blocking the response.
//
// Before this, alertAdmins() awaited one Resend call per admin (and a
// Telegram call) INSIDE the request that triggered the alert, so a
// slow or dead Resend held the registration / ticket response hostage.
// Now the request only does the reliable part synchronously — the
// in-app notification row in the DB — and the mail/Telegram jobs go
// on this queue. The response returns at once; a worker sends the
// jobs with concurrency 2.
//
// Delivery guarantees: at-least-once, best-effort. A failed job
// retries 3 times (1 s, 5 s, 15 s backoff) and then is dead-lettered
// (counted + logged, never retried forever). The queue is in-process
// memory: a restart drops pending jobs. That is acceptable because
// every queued job is a duplicate of something already stored
// reliably — the in-app notification row, the 2FA/reset code row, the
// ticket itself. Security-critical mails (2FA login code, password
// reset, restore code, admin invite) are NOT queued: the user is
// waiting for that code to take the next step, so they still send
// synchronously in the request.
//
// Queue depth / processed / dead counts are exposed in
// /api/admin/metrics.
import { sendMail } from './mail.js';
import { notifyTelegram } from './telegram.js';
import { config } from './util.js';
import { setQueueStatsProvider } from './metrics.js';

let seq = 0;
const pending = [];
let active = 0;
let processed = 0;
let dead = 0;
let scheduled = false;

const RETRY_DELAYS_MS = [1000, 5000, 15000];

export function enqueueMail({ to, subject, text }) {
  return enqueue({ kind: 'mail', to, subject, text });
}
export function enqueueTelegram(text) {
  return enqueue({ kind: 'telegram', text });
}
function enqueue(job) {
  const item = { id: ++seq, attempts: 0, ...job };
  pending.push(item);
  pump();
  return item.id;
}
function pump() {
  if (scheduled) return;
  scheduled = true;
  setImmediate(() => { scheduled = false; runQueue(); });
}
function runQueue() {
  while (pending.length > 0 && active < config.queueConcurrency) {
    const item = pending.shift();
    active++;
    runJob(item).finally(() => {
      active--;
      if (pending.length > 0) pump();
    });
  }
}
async function runJob(item) {
  try {
    if (item.kind === 'mail') await sendMail(item.to, item.subject, item.text);
    else if (item.kind === 'telegram') await notifyTelegram(item.text);
    processed++;
  } catch (e) {
    item.attempts++;
    if (item.attempts <= config.queueMaxRetries) {
      const delayMs = RETRY_DELAYS_MS[item.attempts - 1] || 15000;
      console.error(`[queue] ${item.kind} job #${item.id} failed (attempt ${item.attempts}/${config.queueMaxRetries + 1}), retry in ${delayMs}ms:`, e.message);
      const t = setTimeout(() => { pending.push(item); pump(); }, delayMs);
      // Unref: a pending retry must never hold the process open on its
      // own (best-effort jobs; the server may shut down with them).
      if (typeof t.unref === 'function') t.unref();
    } else {
      dead++;
      console.error(`[queue] ${item.kind} job #${item.id} DEAD after ${item.attempts} attempts:`, e.message);
    }
  }
}
export function queueStats() {
  return { depth: pending.length, active, processed, dead };
}
setQueueStatsProvider(queueStats);
