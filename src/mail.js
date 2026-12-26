// Mail: two drivers, no dependency.
//  - "log" (default): writes every email as JSON into data/outbox/ and logs the
//    6-digit code to the server console — for local development ONLY.
//  - "resend": sends via the Resend HTTPS API (free tier 100/day).
//    Needs RESEND_API_KEY + MAIL_FROM in .env. Used in production so the
//    admin 2FA code and password-reset code actually reach the inbox.
//
// Circuit breaker (26 Dec 2026): the Resend call goes through the
// `resend` breaker — after 5 consecutive failures it fails fast for
// 60 s instead of hanging every request on a dead Resend. Queued jobs
// (see src/queue.js) retry later; a synchronous 2FA/reset mail then
// surfaces a 500 until Resend recovers (fail-fast, honest — the code
// is already stored, only the mail is missing).
import fs from 'node:fs';
import path from 'node:path';
import { config, randomId } from './util.js';
import { breakers } from './breaker.js';

const OUTBOX = './data/outbox';

export async function sendMail(to, subject, text) {
  if (config.mailDriver === 'resend' && config.resendApiKey) {
    const res = await breakers.resend.call(() => fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: config.mailFrom, to: [to], subject, text }),
    }));
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Resend failed (${res.status}): ${body.slice(0, 200)}`);
    }
    return { sent: true, driver: 'resend' };
  }
  // log driver (dev): keep a copy on disk so the code can be read locally.
  fs.mkdirSync(OUTBOX, { recursive: true });
  const file = path.join(OUTBOX, `${Date.now()}-${randomId()}.json`);
  fs.writeFileSync(file, JSON.stringify({ to, subject, text, at: new Date().toISOString() }, null, 2));
  console.log(`[mail:log] to=${to} subject="${subject}" :: ${text.replace(/\n/g, ' | ')}`);
  return { sent: true, driver: 'log', file };
}

export function codeMail(kind, code, minutes) {
  const title = kind === '2fa' ? 'Blancoo — code de connexion' : 'Blancoo — réinitialisation du mot de passe';
  const body = kind === '2fa'
    ? `Votre code de connexion Blancoo est : ${code}\nIl expire dans ${minutes} minutes. Ne le partagez avec personne.`
    : `Votre code de réinitialisation Blancoo est : ${code}\nIl expire dans ${minutes} minutes. Ne le partagez avec personne.`;
  return { title, body };
}

// CLOSURE 1 — A7: email-verification mail. The link carries a single-use
// token (48 hex chars, valid 24 h). French, like the other Blancoo mails.
export function verifyMail(link) {
  return {
    title: 'Blancoo — vérifiez votre adresse e-mail',
    body: `Bienvenue sur Blancoo !\nPour vérifier votre adresse e-mail, ouvrez ce lien :\n${link}\nIl expire dans 24 heures. Si vous n'avez pas créé ce compte, ignorez ce message.`,
  };
}
