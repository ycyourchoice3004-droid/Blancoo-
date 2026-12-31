// Generate a VAPID key pair (P-256) for Web Push (Stage 1, D-06).
// Run: node scripts/gen-vapid-keys.mjs
// Prints base64url keys to paste into Railway env vars:
//   VAPID_PUBLIC_KEY  — public, served to browsers (GET /api/push/vapid-key)
//   VAPID_PRIVATE_KEY — SECRET: set it in Railway env only. Never commit
//   it, never paste it in chat, never put it in a file that is pushed.
// Optionally also set VAPID_SUBJECT (default mailto:no-reply@blancoo.xyz).
// The pair is random: generating a new one invalidates every existing
// subscription's VAPID binding (browsers keep the subscription, but the
// server must re-subscribe them with the new public key — in practice
// regenerate only if the private key ever leaks).
import { createECDH } from 'node:crypto';

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
console.log('VAPID_PUBLIC_KEY=' + ecdh.getPublicKey().toString('base64url'));
console.log('VAPID_PRIVATE_KEY=' + ecdh.getPrivateKey().toString('base64url'));
console.log('Set both in Railway (production env), then restart the service.');
