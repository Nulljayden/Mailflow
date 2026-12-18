// Web Push: notifies signed-up browsers/phones about new mail even when webmail isn't open.
// New mail is detected by asking Dovecot for every subscribed user's INBOX "next UID" every few seconds.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import webpush from 'web-push';
import { config } from './config.js';
import { db, kvGet, kvSet, now } from './db.js';
import { userSettings } from './directory.js';
import { withMailbox } from './imap.js';
import { log } from './log.js';

const exec = promisify(execFile);

export function vapidKeys() {
  let k = kvGet('vapid');
  if (!k) { k = webpush.generateVAPIDKeys(); kvSet('vapid', k); }
  return k;
}
function configure() {
  const k = vapidKeys();
  webpush.setVapidDetails(`mailto:postmaster@${config.primaryDomain || 'localhost'}`, k.publicKey, k.privateKey);
}

// Browsers only hand out endpoints on their vendor's push service. Accepting anything else would let a
// user make the server send requests to arbitrary hosts (including ones on your LAN).
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com',
  'web.push.apple.com', 'push.apple.com', 'notify.windows.com', 'push.microsoft.com'];
export function knownPushService(endpoint) {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== 'https:' || u.port) return false;
    const h = u.hostname.toLowerCase();
    return PUSH_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
  } catch { return false; }
}

export function saveSubscription(userId, sub, device) {
  const endpoint = String(sub?.endpoint || '');
  const p256dh = String(sub?.keys?.p256dh || '');
  const auth = String(sub?.keys?.auth || '');
  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth || !knownPushService(endpoint)) throw Object.assign(new Error('Invalid push subscription'), { status: 400 });
  db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device, failures = 0`)
    .run(userId, endpoint, p256dh, auth, String(device || '').slice(0, 120), now());
}
export function removeSubscription(userId, { endpoint, id }) {
  if (endpoint) db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, endpoint);
  if (id) db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND id = ?').run(userId, id);
}
export const listSubscriptions = (userId) => db.prepare('SELECT id, endpoint, device, created_at createdAt, last_success lastSuccess FROM push_subscriptions WHERE user_id = ? ORDER BY created_at').all(userId);

/** Send one payload to all (or some) of a user's devices. Dead subscriptions are removed. */
export async function sendToUser(userId, payload, { endpoint } = {}) {
  configure();
  const subs = db.prepare(`SELECT * FROM push_subscriptions WHERE user_id = ?${endpoint ? ' AND endpoint = ?' : ''}`).all(...(endpoint ? [userId, endpoint] : [userId]));
  const body = JSON.stringify(payload);
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 6 * 3600, urgency: 'high', timeout: 15000 });
      db.prepare('UPDATE push_subscriptions SET last_success = ?, failures = 0 WHERE id = ?').run(now(), s.id);
      sent++;
    } catch (e) {
      const gone = e.statusCode === 404 || e.statusCode === 410;
      if (gone || s.failures >= 20) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
      else db.prepare('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?').run(s.id);
      log.warn('push failed', { user: userId, status: e.statusCode, gone, err: (e.body || e.message || '').toString().slice(0, 160) });
    }
  }));
  return { devices: subs.length, sent };
}

const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function notifyNewMail(user, fromUid, unread) {
  const prefs = userSettings(user);
  const msgs = await withMailbox(user.email, 'INBOX', async (client) => {
    const out = [];
    for await (const m of client.fetch(`${fromUid}:*`, { uid: true, envelope: true, flags: true }, { uid: true })) {
      if (m.uid >= fromUid && !m.flags?.has('\\Seen')) out.push(m);
    }
    return out;
  });
  if (!msgs.length) return;
  const base = { unread, timestamp: now() };
  const link = (uid) => `/#/mail/INBOX?open=INBOX&uid=${uid}`;
  if (!prefs.notifyPreview) {
    return sendToUser(user.id, { ...base, title: 'New mail', body: msgs.length === 1 ? 'You have a new message' : `You have ${msgs.length} new messages`, tag: 'newmail', url: '/#/mail/INBOX' });
  }
  if (msgs.length <= 3) {
    for (const m of msgs) {
      const f = m.envelope?.from?.[0] || {};
      await sendToUser(user.id, { ...base, title: short(f.name || f.address || 'New mail', 60), body: short(m.envelope?.subject || '(no subject)', 140), tag: `m${m.uid}`, url: link(m.uid) });
    }
    return null;
  }
  const names = [...new Set(msgs.map((m) => m.envelope?.from?.[0]?.name || m.envelope?.from?.[0]?.address).filter(Boolean))];
  return sendToUser(user.id, { ...base, title: `${msgs.length} new messages`, body: short(names.slice(0, 4).join(', '), 140), tag: 'newmail', url: '/#/mail/INBOX' });
}

let running = false;
export async function checkNewMail() {
  if (running) return;
  const users = db.prepare(`SELECT DISTINCT u.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id WHERE u.enabled = 1`).all();
  if (!users.length) return;
  running = true;
  try {
    const { stdout } = await exec('doveadm', ['-f', 'tab', 'mailbox', 'status', '-A', 'uidnext unseen', 'INBOX'], { timeout: 20000, maxBuffer: 8 * 1048576 });
    const status = new Map();
    for (const line of stdout.split('\n').slice(1)) {
      const [email, , uidnext, unseen] = line.split('\t');
      if (email) status.set(email.toLowerCase(), { uidnext: +uidnext, unseen: +unseen });
    }
    const state = kvGet('pushUidNext', {});
    for (const u of users) {
      const st = status.get(u.email);
      if (!st) continue;
      const prev = state[u.email];
      state[u.email] = st.uidnext;
      if (prev === undefined || st.uidnext <= prev) continue;
      try { await notifyNewMail(u, prev, st.unseen); } catch (e) { log.warn('new-mail notification failed', { user: u.email, err: e.message }); }
    }
    kvSet('pushUidNext', state);
  } finally { running = false; }
}
