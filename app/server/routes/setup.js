// Setup wizard API. Usable with the one-time setup code from the container log, or by a signed-in admin.
import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import nodemailer from 'nodemailer';
import { Issuer } from 'openid-client';
import { config } from '../config.js';
import { kvGet, kvSet, now, db } from '../db.js';
import { sessionUser } from '../auth.js';
import { SETTING_KEYS, SECRET_KEYS, readSaved, writeSaved, lockedKeys } from '../settings-store.js';
import { detectPublicIp, testPort25Outbound, lookup, cf, cfConfigureTunnel, checkRecords, tunnelHostnames, ddnsState, reverseDns } from '../dns.js';
import { certInfo, acmeState } from '../acme.js';
import { oidcStatus } from '../auth.js';
import { log } from '../log.js';

export const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const cfgDir = `${config.dataDir}/config`;
const flagFile = `${cfgDir}/.reconfigure`;
const resultFile = `${cfgDir}/.reconfigure-result`;
const startedAt = Date.now();

// ---------- setup code ----------
const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function setupCode() {
  try { return normCode(fs.readFileSync(`${config.dataDir}/secrets/setup.token`, 'utf8')); } catch { return ''; }
}
const fails = new Map();
// The setup code only works while the server has no admin yet, or for one hour after someone with shell
// access runs `docker exec mailflow mailflow-recover` (prints a fresh code). After that, the wizard is for
// signed-in admins only, so the code in old container logs can't be used to take over the server.
function codeAllowed() {
  if (config.setupMode) return true;
  const admins = db.prepare('SELECT COUNT(*) n FROM users WHERE is_admin = 1 AND enabled = 1').get().n;
  if (!admins) return true;
  try { return Date.now() - fs.statSync(`${config.dataDir}/secrets/recovery.flag`).mtimeMs < 3600e3; } catch { return false; }
}
function codeOk(req, code) {
  if (!codeAllowed()) return false;
  const ip = req.ip || req.socket.remoteAddress || '?';
  const f = fails.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - f.t > 15 * 60e3) { f.n = 0; f.t = Date.now(); }
  if (f.n >= 10) return 'locked';
  const want = setupCode();
  const got = normCode(code);
  const ok = want.length >= 12 && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
  if (!ok && code) { f.n++; fails.set(ip, f); }
  return ok;
}

router.use((req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method) && req.get('x-mailflow') !== '1') return res.status(403).json({ error: 'Missing request header' });
  next();
});

// Public: lets the web UI decide whether to show the wizard. Reveals nothing about the configuration.
router.get('/status', (req, res) => {
  let lastApply = null;
  try { lastApply = fs.readFileSync(resultFile, 'utf8').trim(); } catch { /* none */ }
  res.json({
    needsSetup: config.setupMode,
    applying: fs.existsSync(flagFile),
    lastApply,
    startedAt,
    finished: !!kvGet('setupFinished'),
  });
});

router.post('/unlock', (req, res) => {
  const r = codeOk(req, req.body?.code);
  if (r === 'locked') return res.status(429).json({ error: 'Too many wrong codes. Wait 15 minutes and try again.' });
  if (!r) return res.status(403).json({ error: codeAllowed() ? 'That setup code is not right. Copy it from the container log.' : 'Setup is finished. Sign in as an admin, or run "docker exec mailflow mailflow-recover" for a one-hour recovery code.' });
  res.json({ ok: true });
});

// Everything below needs the setup code or an admin session.
router.use((req, res, next) => {
  const user = sessionUser(req);
  if (user?.is_admin) { req.user = user; return next(); }
  const r = codeOk(req, req.get('x-setup-code'));
  if (r === true) { log.warn('setup API used with the setup code', { path: req.path, ip: req.ip }); return next(); }
  res.status(403).json({ error: r === 'locked' ? 'Too many wrong codes. Wait 15 minutes.' : 'Enter the setup code first', needCode: true });
});

const currentValues = () => {
  const saved = readSaved();
  const out = {};
  for (const k of SETTING_KEYS) out[k] = process.env[k] || saved[k] || '';
  return out;
};

router.get('/config', wrap(async (req, res) => {
  const vals = currentValues();
  const locked = lockedKeys();
  const secretsSet = {};
  for (const k of SECRET_KEYS) { secretsSet[k] = !!vals[k]; vals[k] = ''; }
  const publicIp = await Promise.race([detectPublicIp().catch(() => null), new Promise((r) => setTimeout(() => r(null), 6000))]);
  res.json({
    values: vals, locked, secretsSet, ports: config.ports, publicIp,
    setupMode: config.setupMode,
    signedInAdmin: !!req.user,
    tunnel: { accountId: config.tunnel.accountId || null, tunnelId: config.tunnel.tunnelId || null },
  });
}));

// ---------- connection tests (nothing is saved) ----------
router.post('/test/oidc', wrap(async (req, res) => {
  const issuerUrl = String(req.body.issuer || '').trim();
  if (!/^https?:\/\//.test(issuerUrl)) return res.json({ ok: false, error: 'The issuer must be a full URL starting with https://' });
  try {
    const issuer = await Issuer.discover(issuerUrl);
    const m = issuer.metadata;
    res.json({ ok: true, issuer: m.issuer, authorization: m.authorization_endpoint, token: m.token_endpoint, logout: !!m.end_session_endpoint, scopes: m.scopes_supported || [] });
  } catch (e) {
    res.json({ ok: false, error: `Could not read ${issuerUrl.replace(/\/$/, '')}/.well-known/openid-configuration: ${e.message}` });
  }
}));

const savedSecret = (k, given) => (given ? String(given) : process.env[k] || readSaved()[k] || '');

router.post('/test/cloudflare', wrap(async (req, res) => {
  const token = savedSecret('CLOUDFLARE_API_TOKEN', req.body.token);
  if (!token) return res.json({ ok: false, error: 'Enter an API token' });
  const out = { ok: false, checks: [] };
  try {
    const v = await cf('GET', '/user/tokens/verify', undefined, token);
    out.checks.push({ name: 'Token is valid', ok: v.status === 'active', detail: v.status });
  } catch (e) { out.checks.push({ name: 'Token is valid', ok: false, detail: e.message }); return res.json(out); }
  const domain = String(req.body.domain || '').toLowerCase();
  if (domain) {
    try {
      const z = await cf('GET', `/zones?name=${encodeURIComponent(domain)}`, undefined, token);
      out.checks.push({ name: `Can see the ${domain} zone`, ok: z.length > 0, detail: z.length ? 'yes' : 'not found - give the token Zone:DNS:Edit on this zone' });
      if (z.length) {
        await cf('GET', `/zones/${z[0].id}/dns_records?per_page=1`, undefined, token);
        out.checks.push({ name: 'Can read DNS records', ok: true });
      }
    } catch (e) { out.checks.push({ name: 'Zone access', ok: false, detail: e.message }); }
  }
  const t = tunnelFromToken(savedSecret('CLOUDFLARE_TUNNEL_TOKEN', req.body.tunnelToken));
  if (req.body.checkTunnel && t) {
    try {
      await cf('GET', `/accounts/${t.accountId}/cfd_tunnel/${t.tunnelId}/configurations`, undefined, token);
      out.checks.push({ name: 'Can manage the tunnel\'s public hostnames', ok: true });
    } catch (e) { out.checks.push({ name: 'Can manage the tunnel\'s public hostnames', ok: false, detail: `${e.message} (optional: add "Account - Cloudflare Tunnel - Edit", or add the hostnames by hand)` }); }
  }
  out.ok = out.checks.filter((c) => !/tunnel/i.test(c.name)).every((c) => c.ok);
  res.json(out);
}));

function tunnelFromToken(token) {
  try { const j = JSON.parse(Buffer.from(String(token).trim(), 'base64').toString()); return j.a && j.t && j.s ? { accountId: j.a, tunnelId: j.t } : null; } catch { return null; }
}
router.post('/test/tunnel-token', (req, res) => {
  const raw = String(req.body.token || '').trim().replace(/^.*--token\s+/, '').replace(/^.*TUNNEL_TOKEN=/, '');
  const t = tunnelFromToken(raw || savedSecret('CLOUDFLARE_TUNNEL_TOKEN'));
  if (!t) return res.json({ ok: false, error: 'This does not look like a tunnel token. In Cloudflare: Zero Trust → Networks → Tunnels → your tunnel → copy the token from the install command.' });
  res.json({ ok: true, ...t, token: raw || undefined });
});

router.post('/test/port25', wrap(async (req, res) => res.json(await testPort25Outbound())));

router.post('/test/relay', wrap(async (req, res) => {
  const host = String(req.body.host || '').trim();
  const port = parseInt(req.body.port, 10) || 587;
  if (!host) return res.json({ ok: false, error: 'Enter the relay server' });
  const t = nodemailer.createTransport({
    host, port, secure: port === 465, requireTLS: port !== 465,
    auth: req.body.user ? { user: String(req.body.user), pass: savedSecret('RELAY_PASSWORD', req.body.password) } : undefined,
    connectionTimeout: 10000, greetingTimeout: 10000,
  });
  try { await t.verify(); res.json({ ok: true }); } catch (e) { res.json({ ok: false, error: e.message }); }
}));

router.post('/test/dns', wrap(async (req, res) => {
  const name = String(req.body.hostname || '').toLowerCase().trim();
  const [found, ip] = await Promise.all([lookup('A', name), detectPublicIp().catch(() => null)]);
  res.json({ hostname: name, found, publicIp: ip, ok: !!ip && found.includes(ip) });
}));

// ---------- save ----------
const isHost = (s) => /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(s);
function validate(v) {
  const err = {};
  const req = (k, msg) => { if (!v[k]) err[k] = msg; };
  req('MAIL_DOMAIN', 'Enter your email domain');
  if (v.MAIL_DOMAIN && !isHost(v.MAIL_DOMAIN)) err.MAIL_DOMAIN = 'Use just the domain, like example.com';
  if (v.MAIL_HOSTNAME && !isHost(v.MAIL_HOSTNAME)) err.MAIL_HOSTNAME = 'Use a full hostname, like mail.example.com';
  for (const d of String(v.EXTRA_DOMAINS || '').split(/[,\s]+/).filter(Boolean)) if (!isHost(d)) err.EXTRA_DOMAINS = `${d} is not a domain`;
  const mode = v.WEB_MODE || 'direct';
  if (mode !== 'direct') {
    req('WEB_URL', 'Enter the address people will use for webmail');
    let u = null; try { u = new URL(v.WEB_URL); } catch { /* invalid */ }
    if (v.WEB_URL && (!u || u.protocol !== 'https:' || u.pathname !== '/')) err.WEB_URL = 'Use an https:// address without a path, like https://webmail.example.com';
    const mailHost = (v.MAIL_HOSTNAME || `mail.${v.MAIL_DOMAIN}`).toLowerCase();
    if (mode === 'tunnel' && u && u.hostname.toLowerCase() === mailHost) err.WEB_URL = `Must be different from the mail hostname (${mailHost}): mail apps and other servers need ${mailHost} to point straight at your IP, which a tunnel can't do`;
  }
  if (mode === 'tunnel' && v.TUNNEL_KIND === 'builtin' && !v.CLOUDFLARE_TUNNEL_TOKEN) err.CLOUDFLARE_TUNNEL_TOKEN = 'Paste the tunnel token';
  for (const k of ['PUBLIC_IMAPS_PORT', 'PUBLIC_SUBMISSIONS_PORT', 'PUBLIC_SUBMISSION_PORT', 'PUBLIC_HTTPS_PORT', 'RELAY_PORT', 'DEFAULT_QUOTA_MB', 'MAX_MESSAGE_SIZE_MB']) {
    if (v[k] !== undefined && v[k] !== '' && !/^\d+$/.test(String(v[k]))) err[k] = 'Must be a number';
  }
  if (v.TLS_MODE === 'acme') {
    req('ACME_EMAIL', 'Let\'s Encrypt needs an email address for expiry warnings');
    if (v.ACME_CHALLENGE === 'cloudflare' && !v.CLOUDFLARE_API_TOKEN) err.CLOUDFLARE_API_TOKEN = 'The Cloudflare DNS challenge needs an API token';
  }
  if (v.DDNS_PROVIDER === 'cloudflare' && !v.CLOUDFLARE_API_TOKEN) err.CLOUDFLARE_API_TOKEN = 'Cloudflare DDNS needs an API token';
  if (v.DDNS_PROVIDER === 'url' && !/^https?:\/\//.test(v.DDNS_UPDATE_URL || '')) err.DDNS_UPDATE_URL = 'Enter the update URL from your DDNS provider';
  req('OIDC_ISSUER', 'Enter your SSO issuer URL');
  req('OIDC_CLIENT_ID', 'Enter the client ID');
  if (v.OIDC_ISSUER && !/^https?:\/\//.test(v.OIDC_ISSUER)) err.OIDC_ISSUER = 'Must start with https://';
  if (v.RELAY_HOST && !isHost(v.RELAY_HOST)) err.RELAY_HOST = 'Enter a hostname like mail.smtp2go.com';
  return err;
}

router.post('/apply', wrap(async (req, res) => {
  const body = req.body?.values || {};
  const saved = readSaved();
  const locked = new Set(lockedKeys());
  const next = {};
  for (const k of SETTING_KEYS) {
    if (locked.has(k)) continue; // the container env decides these
    let v = body[k];
    if (SECRET_KEYS.includes(k) && (v === undefined || v === '') && !body[`${k}__clear`]) v = saved[k]; // blank = keep
    if (v === undefined || v === null) continue;
    next[k] = String(v).trim();
  }
  if (next.MAIL_DOMAIN) next.MAIL_DOMAIN = next.MAIL_DOMAIN.toLowerCase();
  if (next.WEB_MODE === 'tunnel') { next.BEHIND_PROXY = 'true'; if (body.TUNNEL_KIND !== 'builtin') delete next.CLOUDFLARE_TUNNEL_TOKEN; }
  else if (next.WEB_MODE === 'proxy') { next.BEHIND_PROXY = 'true'; delete next.CLOUDFLARE_TUNNEL_TOKEN; }
  else { delete next.BEHIND_PROXY; delete next.CLOUDFLARE_TUNNEL_TOKEN; delete next.TUNNEL_SERVICE_URL; if (!locked.has('WEB_URL')) delete next.WEB_URL; }
  if (next.CLOUDFLARE_TUNNEL_TOKEN) next.CLOUDFLARE_TUNNEL_TOKEN = next.CLOUDFLARE_TUNNEL_TOKEN.replace(/^.*--token\s+/, '').trim();

  // Validate what the server will actually run with (env-locked values included).
  const effective = { ...next, TUNNEL_KIND: body.TUNNEL_KIND };
  for (const k of locked) effective[k] = process.env[k];
  const errors = validate(effective);
  if (Object.keys(errors).length) return res.status(400).json({ error: 'Some settings need attention', fields: errors });

  writeSaved(next);
  fs.rmSync(resultFile, { force: true });
  fs.writeFileSync(flagFile, String(now()));
  log.info('setup: settings saved, restarting services', { by: req.user?.email || 'setup code' });
  res.json({ ok: true, restarting: true });
}));

// ---------- after setup ----------
async function tunnelReady() {
  try {
    const r = await fetch('http://127.0.0.1:20241/ready', { signal: AbortSignal.timeout(3000) });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, connections: j.readyConnections ?? null };
  } catch { return { ok: false, connections: 0 }; }
}

router.get('/checklist', wrap(async (req, res) => {
  if (config.setupMode) return res.json({ items: [] });
  const items = [];
  const add = (i) => items.push(i);
  const o = oidcStatus();
  let ssoOk = o.ready;
  if (!ssoOk) { try { await Issuer.discover(config.oidc.issuer); ssoOk = true; } catch { ssoOk = false; } }
  const admins = db.prepare('SELECT COUNT(*) n FROM users WHERE is_admin = 1 AND enabled = 1').get().n;
  add({ id: 'sso', title: 'Sign in with SSO', ok: ssoOk && admins > 0, detail: !ssoOk ? `Can't reach ${config.oidc.issuer}` : admins ? `${admins} admin${admins > 1 ? 's' : ''} signed in` : 'Sign in once - the first person (or your admin group) becomes admin', action: admins ? null : 'login' });

  if (config.webMode === 'tunnel') {
    if (config.tunnel.builtIn) {
      const t = await tunnelReady();
      add({ id: 'tunnel', title: 'Cloudflare Tunnel connected', ok: t.ok, detail: t.ok ? `${t.connections} connection${t.connections === 1 ? '' : 's'} to Cloudflare` : 'Not connected yet - check the tunnel token and the container log', action: 'tunnel' });
    }
    add({ id: 'tunnelRoutes', title: 'Tunnel public hostnames', ok: null, detail: `In the tunnel, route ${tunnelHostnames().join(', ')} to ${config.tunnel.serviceUrl}`, action: 'tunnelRoutes', hostnames: tunnelHostnames(), service: config.tunnel.serviceUrl, canAutomate: !!(config.cloudflare.token && config.tunnel.tunnelId) });
  }

  const recs = await checkRecords(config.primaryDomain).catch(() => []);
  const reqd = recs.filter((r) => r.required);
  const bad = reqd.filter((r) => !r.ok);
  add({ id: 'dns', title: 'DNS records', ok: reqd.length > 0 && !bad.length, detail: bad.length ? `Missing or wrong: ${bad.map((r) => `${r.type} ${r.name}`).join(', ')}` : `All ${reqd.length} required records found`, action: 'dns' });

  const cert = certInfo();
  if (config.tlsMode === 'selfsigned' || (cert?.selfSigned && config.tlsMode !== 'acme')) {
    add({ id: 'cert', title: 'Certificate for mail apps', ok: null, detail: 'Self-signed: mail apps will show warnings. Switch to Let\'s Encrypt in the server settings when you go live.', action: 'cert' });
  } else {
    const certOk = !!cert && !cert.selfSigned;
    add({ id: 'cert', title: 'Certificate for mail apps', ok: certOk, detail: certOk ? `${cert.issuer || 'certificate'} for ${cert.names.join(', ')}` : config.tlsMode === 'manual' ? 'Put fullchain.pem and privkey.pem in data/certs/' : acmeState().lastError || 'Waiting for Let\'s Encrypt (needs the DNS A record first)', action: 'cert' });
  }

  const ip = ddnsState().ip;
  if (config.relay.host) add({ id: 'send', title: 'Sending mail', ok: true, detail: `Through relay ${config.relay.host}`, action: 'deliverability' });
  else {
    const [p25, ptr] = await Promise.all([testPort25Outbound(), ip ? reverseDns(ip) : []]);
    const ptrOk = ptr.some((p) => p.toLowerCase() === config.hostname);
    add({ id: 'send', title: 'Sending mail', ok: p25.ok && ptrOk ? true : p25.ok ? null : false, detail: !p25.ok ? 'Outbound port 25 is blocked: set up a relay in the wizard' : ptrOk ? 'Direct sending with matching reverse DNS' : `Reverse DNS for ${ip} is ${ptr[0] || 'missing'} - expect spam-folder problems without a relay`, action: 'deliverability' });
  }
  add({ id: 'test', title: 'Send a test email', ok: kvGet('setupTestSent') ? true : null, detail: 'Send one to a Gmail/Outlook address or mail-tester.com and check it lands in the inbox', action: 'deliverability' });
  res.json({ items, finished: !!kvGet('setupFinished') });
}));

router.post('/tunnel/routes', wrap(async (req, res) => {
  if (!req.user) return res.status(403).json({ error: 'Sign in as an admin first' });
  res.json(await cfConfigureTunnel());
}));

router.post('/finish', (req, res) => { kvSet('setupFinished', now()); res.json({ ok: true }); });
