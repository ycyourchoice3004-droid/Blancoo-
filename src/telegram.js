// Telegram admin notifications (note #21, 21 Dec 2026).
// Posts to the Telegram Bot API with the token from env TELEGRAM_BOT_TOKEN
// and the admin chat id from TELEGRAM_ADMIN_CHAT_ID. When either is unset
// the notification is SKIPPED (logged) — never invented, never thrown:
// email + in-app notifications are the reliable path and must never break
// because Telegram is unconfigured. No token is ever created here — the
// admin creates the bot with @BotFather and sets the two env vars.
//
// Circuit breaker (26 Dec 2026): the Telegram call goes through the
// `telegram` breaker — after 5 consecutive failures it fails fast for
// 60 s. The caller (src/queue.js) retries later; a failure here never
// fails the request that triggered the alert.
import { config } from './util.js';
import { breakers } from './breaker.js';

export async function notifyTelegram(text) {
  if (!config.telegramBotToken || !config.telegramAdminChatId) {
    console.log('[telegram] skipped — TELEGRAM_BOT_TOKEN / TELEGRAM_ADMIN_CHAT_ID not set');
    return { sent: false, skipped: true };
  }
  try {
    const res = await breakers.telegram.call(() => fetch(`https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: config.telegramAdminChatId, text }),
    }));
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.error(`[telegram] send failed (${res.status}): ${body.slice(0, 200)}`);
      return { sent: false, error: `Telegram ${res.status}` };
    }
    return { sent: true };
  } catch (e) {
    console.error('[telegram] send failed:', e.message);
    return { sent: false, error: e.message };
  }
}
