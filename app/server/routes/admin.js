// Admin panel API: users, aliases, DNS/deliverability, queue and server status.
import express from 'express';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import nodemailer from 'nodemailer';
import { config, validateConfig } from '../config.js';
import { log } from '../log.js';
import { db, kvGet, kvSet, now } from '../db.js';
import {
  listUsers, publicUser, createUser, updateUser, deleteUser, listAliases, saveAlias, deleteAlias,
  syncLdap, normalizeLocal, getUser,
} from '../directory.js';
import { checkRecords, expectedRecords, ddnsState, runDdns, cfApplyAll, reverseDns, blacklistCheck, testPort25Outbound } from '../dns.js';
import { certInfo, ensureCertificate, acmeState } from '../acme.js';
import { oidcStatus } from '../auth.js';
import { dropConnection } from '../imap.js';

export const router = express.Router();

// Evidence trail: every admin change goes to the container log (docker logs mailflow | grep "admin change").
router.use((req, res, next) => {
  if (req.method !== 'GET') {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    log.info('admin change', { actor: req.user?.email, method: req.method, path: req.path, ip: req.ip,
      fields: Object.keys(b).filter((k) => !/pass|secret|token|key/i.test(k)) });
  }
  next();
});
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const exec = promisify(execFile);

function portOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.connect({ port, host, timeout: 1500 });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.once('timeout', () => { s.destroy(); resolve(false); });
  });
}

async function queue() {
  try {
    const { stdout } = await exec('postqueue', ['-j'], { timeout: 10000, maxBuffer: 10 * 1048576 });
    return stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((q) => ({
      id: q.queue_id, queue: q.queue_name, arrival: q.arrival_time * 1000, size: q.message_size, sender: q.sender,
      recipients: (q.recipients || []).map((r) => ({ address: r.address, reason: r.delay_reason || '' })),
    }));
  } catch (e) { return { error: e.message }; }
}

router.get('/overview', wrap(async (req, res) => {
  const [smtp, smtps, submission, imaps, imap, rspamd, redis, q] = await Promise.all([
    portOpen(config.ports.smtp), portOpen(config.ports.submissions), portOpen(config.ports.submission), portOpen(config.ports.imaps), portOpen(config.ports.imap), portOpen(11334), portOpen(6379), queue(),
  ]);
  res.json({
    hostname: config.hostname, domains: config.domains, webUrl: config.webUrl,
    problems: validateConfig(),
    services: { [`SMTP (${config.ports.smtp})`]: smtp, [`SMTPS (${config.ports.submissions})`]: smtps, [`Submission (${config.ports.submission})`]: submission, [`IMAPS (${config.ports.imaps})`]: imaps, [`IMAP internal (${config.ports.imap})`]: imap, Rspamd: rspamd, Redis: redis },
    web: { mode: config.webMode, tunnel: config.webMode === 'tunnel' ? { builtIn: config.tunnel.builtIn, tunnelId: config.tunnel.tunnelId || null } : null },
    queue: Array.isArray(q) ? { count: q.length, deferred: q.filter((m) => m.queue === 'deferred').length } : q,
    users: db.prepare('SELECT COUNT(*) n, SUM(enabled) active FROM users').get(),
    ddns: { provider: config.ddns.provider, ...ddnsState() },
    tls: { mode: config.tlsMode, challenge: config.acmeChallenge, cert: certInfo(), acme: acmeState() },
    relay: config.relay.host ? { host: config.relay.host, port: config.relay.port, user: config.relay.user } : null,
    sso: { issuer: config.oidc.issuer, ...oidcStatus(), adminGroup: config.oidc.adminGroup, allowedGroup: config.oidc.allowedGroup },
    ldap: config.ldap.url ? { url: config.ldap.url, last: kvGet('ldapSync') } : null,
    cloudflare: !!config.cloudflare.token,
  });
}));

// ---------- users ----------
router.get('/users', (req, res) => {
  const counts = new Map(db.prepare('SELECT user_id, COUNT(*) n FROM app_passwords GROUP BY user_id').all().map((r) => [r.user_id, r.n]));
  res.json({ items: listUsers().map((u) => ({ ...publicUser(u), appPasswords: counts.get(u.id) || 0 })) });
});
router.post('/users', wrap(async (req, res) => {
  const username = normalizeLocal(req.body.username);
  const domain = config.domains.includes(req.body.domain) ? req.body.domain : config.primaryDomain;
  const u = createUser({ email: `${username}@${domain}`, username, name: String(req.body.name || ''), isAdmin: !!req.body.isAdmin });
  if (req.body.quotaMb !== undefined) updateUser(u.id, { quotaMb: req.body.quotaMb === '' ? null : parseInt(req.body.quotaMb, 10) });
  res.json({ user: publicUser(getUser(u.id)) });
}));
router.patch('/users/:id', wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (id === req.user.id && (req.body.isAdmin === false || req.body.enabled === false)) return res.status(400).json({ error: 'You can\'t remove your own admin access or disable yourself' });
  const f = {};
  for (const k of ['name', 'isAdmin', 'enabled']) if (req.body[k] !== undefined) f[k] = req.body[k];
  if (req.body.quotaMb !== undefined) f.quotaMb = req.body.quotaMb === null || req.body.quotaMb === '' ? null : parseInt(req.body.quotaMb, 10);
  const u = updateUser(id, f);
  if (f.enabled === false) await dropConnection(u.email);
  res.json({ user: publicUser(u) });
}));
router.delete('/users/:id', wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (id === req.user.id) return res.status(400).json({ error: 'You can\'t delete yourself' });
  const u = getUser(id);
  if (u) await dropConnection(u.email);
  deleteUser(id, { purgeMail: req.query.purge === '1' });
  res.json({ ok: true });
}));

// ---------- aliases / groups ----------
router.get('/aliases', (req, res) => res.json({ items: listAliases() }));
router.post('/aliases', (req, res) => { saveAlias(req.body); res.json({ ok: true }); });
router.delete('/aliases/:id', (req, res) => { deleteAlias(parseInt(req.params.id, 10)); res.json({ ok: true }); });

// ---------- DNS + deliverability ----------
router.get('/dns', wrap(async (req, res) => {
  const out = [];
  for (const d of config.domains) out.push({ domain: d, records: req.query.check === '0' ? expectedRecords(d) : await checkRecords(d) });
  res.json({ domains: out, cloudflare: !!config.cloudflare.token });
}));
router.post('/dns/cloudflare', wrap(async (req, res) => {
  if (!config.cloudflare.token) return res.status(400).json({ error: 'Set CLOUDFLARE_API_TOKEN to use this' });
  if (!ddnsState().ip) await runDdns();
  res.json({ results: await cfApplyAll() });
}));
router.post('/ddns/run', wrap(async (req, res) => res.json(await runDdns())));

router.get('/deliverability', wrap(async (req, res) => {
  const ip = ddnsState().ip || (await runDdns()).ip;
  const [ptr, bl, port25] = await Promise.all([
    ip ? reverseDns(ip) : [], ip ? blacklistCheck(ip) : [], config.relay.host ? Promise.resolve(null) : testPort25Outbound(),
  ]);
  const ptrOk = ptr.some((p) => p.toLowerCase() === config.hostname);
  const residentialHint = bl.some((b) => b.pbl) || ptr.some((p) => /(dyn|dhcp|pool|cable|dsl|fiber|static|res|cust|ip-?\d+|\d+-\d+-\d+)/i.test(p));
  const advice = [];
  if (!config.relay.host) {
    if (port25 && !port25.ok) advice.push('Outbound port 25 is blocked. You must use a relay (RELAY_HOST) to send mail to other servers.');
    if (!ptrOk) advice.push(`Your IP's reverse DNS (PTR) is ${ptr[0] || 'missing'}, not ${config.hostname}. Gmail/Outlook will spam-folder or reject direct mail without a matching PTR. Ask your ISP to set it, or use a relay.`);
    if (residentialHint) advice.push('This looks like a residential/dynamic IP. Big providers distrust these no matter what - a relay (SMTP2GO, Brevo, Amazon SES, Mailgun, Postmark...) is the reliable fix.');
  }
  res.json({ ip, ptr, ptrOk, blacklists: bl, port25, relay: config.relay.host || null, advice });
}));

router.post('/test-email', wrap(async (req, res) => {
  const to = String(req.body.to || '').trim();
  if (!/^[^@\s]+@[^@\s]+$/.test(to)) return res.status(400).json({ error: 'Enter an address' });
  const t = nodemailer.createTransport({ host: config.smtpHost, port: config.smtpPort, secure: false, ignoreTLS: true });
  const info = await t.sendMail({
    from: { name: 'Mailflow test', address: req.user.email }, to,
    subject: `Mailflow test from ${config.hostname}`,
    text: `This is a test message from your Mailflow server (${config.hostname}).\n\nIf it landed in spam, open the Deliverability tab in the admin panel for hints.\n`,
    html: `<p>This is a test message from your Mailflow server (<b>${config.hostname}</b>).</p><p>If it landed in spam, open the Deliverability tab in the admin panel for hints.</p>`,
  });
  kvSet('setupTestSent', now());
  res.json({ ok: true, messageId: info.messageId });
}));

router.get('/queue', wrap(async (req, res) => res.json({ items: await queue() })));
router.post('/queue/flush', wrap(async (req, res) => { await exec('postqueue', ['-f']).catch(() => {}); res.json({ ok: true }); }));

router.post('/ldap-sync', wrap(async (req, res) => {
  const r = await syncLdap();
  if (r) kvSet('ldapSync', r);
  res.json(r || { error: 'LDAP is not configured' });
}));
router.post('/cert/renew', wrap(async (req, res) => {
  if (config.tlsMode !== 'acme') return res.status(400).json({ error: 'TLS_MODE is not acme' });
  await ensureCertificate({ force: true });
  res.json({ cert: certInfo(), acme: acmeState() });
}));

export { now };
