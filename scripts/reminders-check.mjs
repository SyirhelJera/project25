/* Tests for the reminders — `node scripts/reminders-check.mjs`. Node built-ins only, no network.
 * Run it after changing supabase/functions/push-reminders. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { buildMessage, dueKinds, localTime, openDailies } from '../supabase/functions/push-reminders/message.mjs';
import { b64url, encrypt, unb64url, validSubscription, vapidHeader } from '../supabase/functions/push-reminders/webpush.mjs';

let run = 0;
const test = async (name, fn) => { run++; try { await fn(); } catch (e) { console.error('✗ ' + name + '\n  ' + e.message); process.exitCode = 1; } };
const item = (id, done = false, more = {}) => ({ id, text: 'Task ' + id, done, ...more });
const state = (items, more = {}) => ({ checklists: [{ group: ' Dailies ', resetFreq: 'daily', lastResetKey: '2026-12-30', items }, { group: 'Other', items: [item('x')] }], ...more });
const at = (hhmm, day = '2026-12-30') => ({ day, mins: Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) });

await test('local time crosses midnight', () => {
  assert.deepEqual(localTime(new Date('2026-12-29T16:05:00Z'), 'Asia/Manila'), { day: '2026-12-30', mins: 5 });
  assert.throws(() => localTime(new Date(), 'Nowhere/Land'));
});
await test('only the dailies group counts, and a failed task is not left to do', () =>
  assert.deepEqual(openDailies(state([item('a'), item('b', true), item('c', false, { failed: true, failedDate: '2026-12-30' })]), '2026-12-30').open.map((i) => i.id), ['a']));
await test('yesterday’s ticks don’t count today', () => assert.equal(openDailies(state([item('a', true)]), '2026-12-31').open.length, 1));
await test('morning names the piece and last night’s pick', () => {
  const s = state([item('a'), item('b')], { firstMove: { day: '2026-12-30', itemId: 'b' }, dayPictures: [{ from: '2026-12-01' }], dailyActivity: { '2026-11-30': { done: 1, total: 1 }, '2026-12-02': { done: 2, total: 2 }, '2026-12-03': { done: 1, total: 2 } } });
  assert.deepEqual(buildMessage('morning', s, at('08:00')), { title: 'Piece 2 opens today', body: 'First up: Task b', left: 2 });
});
await test('evening only for three or fewer', () => {
  assert.equal(buildMessage('evening', state([1, 2, 3, 4].map((n) => item('' + n))), at('20:00')), null);
  assert.deepEqual(buildMessage('evening', state([item('a'), item('b', true)]), at('20:00')), { title: '1 daily left', body: 'Finish for a perfect day.', left: 1 });
});
await test('silent when finished, protected, past bedtime, or without dailies', () => {
  assert.equal(buildMessage('evening', state([item('a', true)]), at('20:00')), null);
  assert.equal(buildMessage('morning', state([item('a')], { protectedDays: [{ startDate: '2026-12-29', endDate: '2026-12-31' }] }), at('08:00')), null);
  assert.equal(buildMessage('evening', state([item('a')], { fitness: { sleepBedGoal: '22:30' } }), at('22:45')), null);
  assert.equal(buildMessage('evening', state([item('a')], { fitness: { sleepBedGoal: '00:30' } }), at('22:45')).left, 1);
  assert.equal(buildMessage('morning', { checklists: [] }, at('08:00')), null);
});
await test('due once a day, within the hour', () => {
  const s = { morning: '08:00', evening: '20:00', last_morning: '2026-12-29' };
  assert.deepEqual(dueKinds(s, at('07:59')), []); assert.deepEqual(dueKinds(s, at('08:04')), ['morning']);
  assert.deepEqual(dueKinds(s, at('09:00')), []); assert.deepEqual(dueKinds({ ...s, last_morning: '2026-12-30' }, at('08:10')), []);
});
// the phone's half of RFC 8291, written against node:crypto rather than the code under test
await test('a phone can read what is sent', async () => {
  const phone = crypto.createECDH('prime256v1'); phone.generateKeys();
  const auth = crypto.randomBytes(16);
  const box = Buffer.from(await encrypt('{"title":"Hi ✓"}', { p256dh: b64url(phone.getPublicKey()), auth: b64url(auth) }));
  const salt = box.subarray(0, 16), len = box[20], server = box.subarray(21, 21 + len), sealed = box.subarray(21 + len);
  const hkdf = (s, k, info, n) => Buffer.from(crypto.hkdfSync('sha256', k, s, info, n));
  const ikm = hkdf(auth, phone.computeSecret(server), Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), server]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hkdf(salt, ikm, 'Content-Encoding: aes128gcm\0', 16), hkdf(salt, ikm, 'Content-Encoding: nonce\0', 12));
  d.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2); assert.equal(plain.subarray(0, -1).toString(), '{"title":"Hi ✓"}');
});
await test('the signature checks out', async () => {
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), jwk = pair.privateKey.export({ format: 'jwk' });
  const publicKey = b64url(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
  const header = await vapidHeader('https://web.push.apple.com/abc', { publicKey, privateKey: jwk.d, subject: 'mailto:a@b.c' });
  const [, body, sig] = header.match(/^vapid t=(.+)\.([^.]+), k=/);
  assert.ok(crypto.verify('sha256', Buffer.from(body), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, unb64url(sig)));
  assert.equal(JSON.parse(Buffer.from(body.split('.')[1], 'base64url')).aud, 'https://web.push.apple.com');
});
await test('only real push services are accepted', () => {
  const keys = { p256dh: b64url(new Uint8Array(65)), auth: b64url(new Uint8Array(16)) };
  for (const u of ['https://web.push.apple.com/x', 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/x']) assert.ok(validSubscription({ endpoint: u, keys }), u);
  for (const u of ['http://web.push.apple.com/x', 'https://push.apple.com.evil.com/x', 'https://127.0.0.1/x', 'https://web.push.apple.com:8443/x', 'nope']) assert.ok(!validSubscription({ endpoint: u, keys }), u);
  assert.ok(!validSubscription({ endpoint: 'https://fcm.googleapis.com/x' }));
});
if (!process.exitCode) console.log(`✓ ${run} reminder checks passed`);
