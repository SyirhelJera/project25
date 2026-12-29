/* Makes the secrets the push-reminders function needs — `node scripts/push-keys.mjs you@example.com`.
 * Prints them once and stores nothing. Run it a single time: new keys end every device's reminders.
 * The email is where a push service would write if something were wrong; nobody else sees it. */
import { webcrypto as crypto } from 'node:crypto';
const email = process.argv[2];
if (!/^\S+@\S+$/.test(email || '')) { console.error('Usage: node scripts/push-keys.mjs you@example.com'); process.exit(1); }
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
const pub = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url');
console.log(`Keep these out of the repo. In a terminal linked to your Supabase project:

supabase secrets set PUSH_VAPID_PUBLIC=${pub} PUSH_VAPID_PRIVATE=${d} PUSH_VAPID_SUBJECT=mailto:${email} PUSH_CRON_SECRET=${secret}

The last one also goes into the vault, see supabase/setup-push-reminders.sql.`);
