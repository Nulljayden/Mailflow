// Account settings, filters, app passwords, contacts and the people directory.
import express from 'express';
import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { log } from '../log.js';
import {
  userSettings, saveUserSettings, sendAsAddresses, publicUser, createAppPassword, directoryEntries,
  DEFAULT_SETTINGS, validEmail, listUsers,
} from '../directory.js';
import { installSieve } from '../sieve.js';
import { oidcStatus } from '../auth.js';

import * as push from '../push.js';

export const router = express.Router();

router.get('/me', (req, res) => {
  res.json({
    user: publicUser(req.user),
    settings: userSettings(req.user),
    sendAs: sendAsAddresses(req.user),
    server: { hostname: config.hostname, domains: config.domains, webUrl: config.webUrl, maxMessageMb: config.maxMessageMb },
  });
});

const clampStr = (v, n) => String(v ?? '').slice(0, n);
router.put('/settings', (req, res) => {
  const cur = userSettings(req.user);
  const b = req.body || {};
  const next = { ...cur };
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (b[k] === undefined) continue;
    const def = DEFAULT_SETTINGS[k];
    if (typeof def === 'boolean') next[k] = !!b[k];
    else if (typeof def === 'number') next[k] = Number.isFinite(Number(b[k])) ? Number(b[k]) : def;
    else if (typeof def === 'string') next[k] = clampStr(b[k], k === 'signature' ? 20000 : 200);
  }
  if (b.vacation) {
    next.vacation = {
      enabled: !!b.vacation.enabled, subject: clampStr(b.vacation.subject, 200), body: clampStr(b.vacation.body, 10000),
      start: /^\d{4}-\d{2}-\d{2}$/.test(b.vacation.start || '') ? b.vacation.start : '',
      end: /^\d{4}-\d{2}-\d{2}$/.test(b.vacation.end || '') ? b.vacation.end : '',
      days: Math.min(Math.max(parseInt(b.vacation.days, 10) || 1, 1), 30),
    };
  }
  if (b.forwarding) {
    const addr = clampStr(b.forwarding.address, 200).trim().toLowerCase();
    if (b.forwarding.enabled && !validEmail(addr)) return res.status(400).json({ error: 'Enter a valid forwarding address' });
    next.forwarding = { enabled: !!b.forwarding.enabled, address: addr, keepCopy: b.forwarding.keepCopy !== false };
  }
  if (Array.isArray(b.filters)) {
    next.filters = b.filters.slice(0, 200).map((f) => ({
      id: clampStr(f.id || crypto.randomUUID(), 64), name: clampStr(f.name, 120), enabled: f.enabled !== false,
      match: f.match === 'any' ? 'any' : 'all',
      conditions: (f.conditions || []).slice(0, 20).map((c) => ({
        field: ['from', 'to', 'cc', 'subject', 'any', 'list', 'size', 'attachment'].includes(c.field) ? c.field : 'from',
        op: ['contains', 'not_contains', 'is', 'matches', 'smaller', 'larger'].includes(c.op) ? c.op : 'contains',
        value: clampStr(c.value, 500),
      })),
      actions: {
        moveTo: clampStr(f.actions?.moveTo, 200), markRead: !!f.actions?.markRead, star: !!f.actions?.star,
        delete: !!f.actions?.delete, forwardTo: clampStr(f.actions?.forwardTo, 200).toLowerCase(),
      },
    }));
  }
  if (next.defaultFrom && !sendAsAddresses(req.user).includes(next.defaultFrom)) next.defaultFrom = '';
  next.undoSendSeconds = Math.min(Math.max(next.undoSendSeconds | 0, 0), 30);
  next.pageSize = Math.min(Math.max(next.pageSize | 0 || 50, 10), 200);
  saveUserSettings(req.user.id, next);
  if (b.vacation || b.forwarding || b.filters) installSieve(req.user, next);
  res.json({ settings: next });
});

// ---------- app passwords ----------
router.get('/app-passwords', (req, res) => {
  res.json({ items: db.prepare('SELECT id, name, created_at, last_used FROM app_passwords WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id) });
});
router.post('/app-passwords', (req, res) => {
  const password = createAppPassword(req.user.id, req.body.name);
  log.info('app password created', { user: req.user.email, name: String(req.body.name || '').slice(0, 80), ip: req.ip });
  res.json({ password, username: req.user.email });
});
router.delete('/app-passwords/:id', (req, res) => {
  db.prepare('DELETE FROM app_passwords WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  log.info('app password deleted', { user: req.user.email, id: req.params.id, ip: req.ip });
  res.json({ ok: true });
});

router.get('/connect-info', (req, res) => {
  res.json({
    username: req.user.email,
    imap: { host: config.hostname, port: config.publicPorts.imaps, security: 'SSL/TLS' },
    smtp: { host: config.hostname, port: config.publicPorts.submissions, security: 'SSL/TLS', altPort: config.publicPorts.submission, altSecurity: 'STARTTLS' },
    sieve: { host: config.hostname, port: 4190 },
    sso: oidcStatus(),
  });
});

// Apple "configuration profile" - one tap setup on iPhone/iPad/Mac with a fresh app password.
router.post('/apple-profile', (req, res) => {
  const pw = createAppPassword(req.user.id, `Apple device (${new Date().toISOString().slice(0, 10)})`);
  const x = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const name = userSettings(req.user).displayName;
  const uuid = () => crypto.randomUUID().toUpperCase();
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PayloadContent</key><array><dict>
<key>EmailAccountDescription</key><string>${x(req.user.email)}</string>
<key>EmailAccountName</key><string>${x(name)}</string>
<key>EmailAccountType</key><string>EmailTypeIMAP</string>
<key>EmailAddress</key><string>${x(req.user.email)}</string>
<key>IncomingMailServerAuthentication</key><string>EmailAuthPassword</string>
<key>IncomingMailServerHostName</key><string>${x(config.hostname)}</string>
<key>IncomingMailServerPortNumber</key><integer>${config.publicPorts.imaps}</integer>
<key>IncomingMailServerUseSSL</key><true/>
<key>IncomingMailServerUsername</key><string>${x(req.user.email)}</string>
<key>IncomingPassword</key><string>${x(pw)}</string>
<key>OutgoingMailServerAuthentication</key><string>EmailAuthPassword</string>
<key>OutgoingMailServerHostName</key><string>${x(config.hostname)}</string>
<key>OutgoingMailServerPortNumber</key><integer>${config.publicPorts.submissions}</integer>
<key>OutgoingMailServerUseSSL</key><true/>
<key>OutgoingMailServerUsername</key><string>${x(req.user.email)}</string>
<key>OutgoingPasswordSameAsIncomingPassword</key><true/>
<key>PayloadDisplayName</key><string>Mail (${x(req.user.email)})</string>
<key>PayloadIdentifier</key><string>mailflow.${x(config.hostname)}.${uuid()}</string>
<key>PayloadType</key><string>com.apple.mail.managed</string>
<key>PayloadUUID</key><string>${uuid()}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></array>
<key>PayloadDisplayName</key><string>${x(config.primaryDomain)} mail</string>
<key>PayloadIdentifier</key><string>mailflow.${x(config.hostname)}</string>
<key>PayloadType</key><string>Configuration</string>
<key>PayloadUUID</key><string>${uuid()}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></plist>`;
  res.set('Content-Type', 'application/x-apple-aspen-config');
  res.set('Content-Disposition', `attachment; filename="${config.primaryDomain}-mail.mobileconfig"`);
  res.send(plist);
});

// ---------- contacts + directory ----------
router.get('/contacts', (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM contacts WHERE user_id = ? ORDER BY name COLLATE NOCASE, email').all(req.user.id) });
});
router.post('/contacts', (req, res) => {
  const c = req.body || {};
  const email = clampStr(c.email, 200).trim().toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email address' });
  const vals = [clampStr(c.name, 200), email, clampStr(c.phone, 60), clampStr(c.company, 200), clampStr(c.notes, 4000)];
  if (c.id) db.prepare('UPDATE contacts SET name = ?, email = ?, phone = ?, company = ?, notes = ? WHERE id = ? AND user_id = ?').run(...vals, c.id, req.user.id);
  else db.prepare('INSERT INTO contacts (name, email, phone, company, notes, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...vals, req.user.id, now());
  res.json({ ok: true });
});
router.delete('/contacts/:id', (req, res) => {
  db.prepare('DELETE FROM contacts WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});
router.post('/contacts/import', (req, res) => {
  // Accepts vCard (.vcf) or CSV text with name,email columns.
  const text = String(req.body.text || '');
  const found = [];
  if (/BEGIN:VCARD/i.test(text)) {
    for (const card of text.split(/END:VCARD/i)) {
      const fn = (card.match(/^FN[^:]*:(.*)$/im) || [])[1] || '';
      for (const m of card.matchAll(/^EMAIL[^:]*:(.*)$/gim)) found.push({ name: fn.trim(), email: m[1].trim() });
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const cells = line.split(/[,;\t]/).map((s) => s.replace(/^"|"$/g, '').trim());
      const email = cells.find(validEmail);
      if (email) found.push({ name: cells.find((c) => c && c !== email && !validEmail(c)) || '', email });
    }
  }
  let added = 0;
  const exists = db.prepare('SELECT 1 FROM contacts WHERE user_id = ? AND email = ?');
  const ins = db.prepare('INSERT INTO contacts (user_id, name, email, created_at) VALUES (?, ?, ?, ?)');
  for (const f of found) {
    const e = f.email.toLowerCase();
    if (!validEmail(e) || exists.get(req.user.id, e)) continue;
    ins.run(req.user.id, f.name.slice(0, 200), e, now()); added++;
  }
  res.json({ added, found: found.length });
});
router.get('/contacts/export', (req, res) => {
  const rows = db.prepare('SELECT * FROM contacts WHERE user_id = ?').all(req.user.id);
  const v = (s) => String(s || '').replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  res.set('Content-Type', 'text/vcard; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="contacts.vcf"');
  res.send(rows.map((r) => `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${v(r.name || r.email)}\r\nEMAIL;TYPE=INTERNET:${r.email}\r\n${r.phone ? `TEL:${v(r.phone)}\r\n` : ''}${r.company ? `ORG:${v(r.company)}\r\n` : ''}${r.notes ? `NOTE:${v(r.notes)}\r\n` : ''}END:VCARD\r\n`).join(''));
});

router.get('/directory', (req, res) => { res.json({ items: directoryEntries() }); });

/** Autocomplete for To/Cc/Bcc: SSO directory first, then personal contacts and people you've emailed. */
router.get('/suggest', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) return res.json({ items: [] });
  const match = (e) => e.email.toLowerCase().includes(q) || (e.name || '').toLowerCase().includes(q);
  const out = new Map();
  for (const e of directoryEntries().filter(match)) out.set(e.email, { ...e, kind: e.kind === 'user' ? 'directory' : e.kind });
  const like = `%${q}%`;
  for (const c of db.prepare('SELECT name, email FROM contacts WHERE user_id = ? AND (email LIKE ? OR name LIKE ?) LIMIT 20').all(req.user.id, like, like)) {
    if (!out.has(c.email)) out.set(c.email, { email: c.email, name: c.name, kind: 'contact' });
  }
  for (const c of db.prepare('SELECT name, email FROM recents WHERE user_id = ? AND (email LIKE ? OR name LIKE ?) ORDER BY uses DESC, last_used DESC LIMIT 20').all(req.user.id, like, like)) {
    if (!out.has(c.email)) out.set(c.email, { email: c.email, name: c.name, kind: 'recent' });
  }
  res.json({ items: [...out.values()].slice(0, 12) });
});

// ---------- push notifications (per device) ----------
router.get('/push/key', (req, res) => res.json({ publicKey: push.vapidKeys().publicKey }));
router.get('/push/devices', (req, res) => res.json({ items: push.listSubscriptions(req.user.id).map(({ endpoint, ...d }) => ({ ...d, endpointHash: crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 16) })) }));
router.post('/push/subscribe', (req, res) => { push.saveSubscription(req.user.id, req.body.subscription, req.body.device); res.json({ ok: true }); });
router.post('/push/unsubscribe', (req, res) => { push.removeSubscription(req.user.id, { endpoint: req.body.endpoint, id: req.body.id }); res.json({ ok: true }); });
router.post('/push/test', async (req, res, next) => {
  try {
    const r = await push.sendToUser(req.user.id, { title: 'Notifications are on', body: `New mail for ${req.user.email} will show up here.`, tag: 'test', url: '/#/settings/general', timestamp: Date.now() }, { endpoint: req.body.endpoint || undefined });
    if (!r.devices) return res.status(400).json({ error: 'This device is not signed up for notifications' });
    if (!r.sent) return res.status(502).json({ error: 'The browser\'s push service refused the message. Turn notifications off and on again.' });
    res.json(r);
  } catch (e) { next(e); }
});

export { listUsers };
