// Telegram admin notifications (note #21, 21 Dec 2026).
// Posts to the Telegram Bot API with the token from env TELEGRAM_BOT_TOKEN
// and the admin chat id from TELEGRAM_ADMIN_CHAT_ID. When either is unset
// the notification is SKIPPED (logged) — never invented, never thrown:
// email + in-app notifications are the reliable path and must never break
// because Telegram is unconfigured. No token is ever created here — the
// admin creates the bot with @BotFather and sets the two env vars.
import { config } from './util.js';

export async function notifyTelegram(text) {
  if (!config.telegramBotToken || !config.telegramAdminChatId) {
    console.log('[telegram] skipped — TELEGRAM_BOT_TOKEN / TELEGRAM_ADMIN_CHAT_ID not set');
    return { sent: false, skipped: true };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: config.telegramAdminChatId, text }),
    });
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
