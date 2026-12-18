// Mailflow web server: webmail + admin UI, SSO, auth bridge for Dovecot, autoconfig, MTA-STS, ACME and background jobs.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import { config, validateConfig } from './config.js';
import { log } from './log.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '../web/dist');

// --- bind privileged ports as root, then drop to the mail user before touching data ---
function listenAll(apps) {
  const servers = {};
  const loadCert = () => {
    try { return { cert: fs.readFileSync(`${config.dataDir}/certs/fullchain.pem`), key: fs.readFileSync(`${config.dataDir}/certs/privkey.pem`) }; }
    catch (e) { log.error('cannot load TLS certificate', { err: e.message }); return null; }
  };
  const listen = (server, port, label, host) => {
    server.on('error', (e) => log.error(`cannot listen on port ${port} (${label}): ${e.code === 'EADDRINUSE' ? 'another program or container already uses this port - pick another one' : e.message}`));
    return server.listen(port, host, () => log.info(`${label} on :${port}`));
  };
  if (config.behindProxy) {
    servers.proxy = listen(http.createServer(apps.main), config.proxyPort, config.webMode === 'tunnel' ? 'web UI (for the Cloudflare Tunnel)' : 'web UI (behind reverse proxy)');
  } else {
    servers.https = listen(https.createServer({ ...loadCert(), minVersion: 'TLSv1.2' }, apps.main), config.httpsPort, 'web UI (https)');
    servers.reloadCert = () => {
      const c = loadCert();
      if (c) { servers.https.setSecureContext({ ...c, minVersion: 'TLSv1.2' }); log.info('web certificate reloaded'); }
    };
  }
  // Port 80: Let's Encrypt HTTP challenge, redirect to https, and the setup wizard before anything is configured.
  const needHttp = !config.behindProxy || config.setupMode || (config.tlsMode === 'acme' && config.acmeChallenge === 'http');
  if (needHttp && config.httpPort !== config.proxyPort) servers.http = listen(http.createServer(apps.plain), config.httpPort, 'http (ACME / redirect / setup)');
  servers.internal = http.createServer(apps.internal).listen(config.internalPort, '127.0.0.1');
  return servers;
}

function dropPrivileges() {
  if (process.getuid?.() !== 0) return;
  try {
    process.initgroups(config.runAsUser, config.runAsUser);
    process.setgid(config.runAsUser);
    process.setuid(config.runAsUser);
    log.info(`running as ${config.runAsUser}`);
  } catch (e) { log.error('could not drop privileges', { err: e.message }); process.exit(1); }
}

async function main() {
  // Import data-touching modules lazily so the DB file is created as the mail user, not root.
  const appsPlaceholder = { main: (q, s) => apps.main(q, s), plain: (q, s) => apps.plain(q, s), internal: (q, s) => apps.internal(q, s) };
  const apps = { main: (q, s) => { s.statusCode = 503; s.end('starting'); }, plain: (q, s) => { s.statusCode = 503; s.end(); }, internal: (q, s) => { s.statusCode = 503; s.end(); } };
  const servers = listenAll(appsPlaceholder);
  await new Promise((r) => setTimeout(r, 200));
  dropPrivileges();

  const { db } = await import('./db.js');
  const auth = await import('./auth.js');
  const directory = await import('./directory.js');
  const mail = await import('./routes/mail.js');
  const compose = await import('./routes/compose.js');
  const settings = await import('./routes/settings.js');
  const admin = await import('./routes/admin.js');
  const setup = await import('./routes/setup.js');
  const dns = await import('./dns.js');
  const acme = await import('./acme.js');

  for (const p of validateConfig()) log.warn(`config: ${p}`);
  directory.regenerateMaps();
  void db;

  // ---------- public helpers shared by both listeners ----------
  const publicRoutes = express.Router();
  publicRoutes.get('/.well-known/acme-challenge/:token', (req, res) => {
    const v = acme.httpChallenges.get(req.params.token);
    if (!v) return res.status(404).end();
    res.type('text/plain').send(v);
  });
  publicRoutes.get('/.well-known/mta-sts.txt', (req, res) => res.type('text/plain').send(dns.mtaStsPolicy()));
  const autoconfig = (req, res) => {
    const email = String(req.query.emailaddress || '').toLowerCase();
    const domain = email.split('@')[1] || config.primaryDomain;
    const h = config.hostname;
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1"><emailProvider id="${domain}"><domain>${domain}</domain>
<displayName>${domain} mail</displayName><displayShortName>${domain}</displayShortName>
<incomingServer type="imap"><hostname>${h}</hostname><port>${config.publicPorts.imaps}</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication></incomingServer>
<outgoingServer type="smtp"><hostname>${h}</hostname><port>${config.publicPorts.submissions}</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication></outgoingServer>
<outgoingServer type="smtp"><hostname>${h}</hostname><port>${config.publicPorts.submission}</port><socketType>STARTTLS</socketType><username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication></outgoingServer>
<documentation url="${config.webUrl}/#/settings/apps"><descr lang="en">Create an app password in webmail Settings - Mail apps</descr></documentation>
</emailProvider></clientConfig>`);
  };
  publicRoutes.get(['/mail/config-v1.1.xml', '/.well-known/autoconfig/mail/config-v1.1.xml'], autoconfig);
  publicRoutes.all(['/autodiscover/autodiscover.xml', '/Autodiscover/Autodiscover.xml'], express.text({ type: '*/*', limit: '64kb' }), (req, res) => {
    const email = (String(req.body || '').match(/<EMailAddress>([^<]+)<\/EMailAddress>/i) || [])[1] || '';
    const x = (s) => String(s).replace(/[<>&]/g, '');
    res.type('application/xml').send(`<?xml version="1.0" encoding="utf-8"?>
<Autodiscover xmlns="http://schemas.microsoft.com/exchange/autodiscover/responseschema/2006"><Response xmlns="http://schemas.microsoft.com/exchange/autodiscover/outlook/responseschema/2006a"><Account><AccountType>email</AccountType><Action>settings</Action>
<Protocol><Type>IMAP</Type><Server>${config.hostname}</Server><Port>${config.publicPorts.imaps}</Port><LoginName>${x(email)}</LoginName><SPA>off</SPA><SSL>on</SSL><AuthRequired>on</AuthRequired></Protocol>
<Protocol><Type>SMTP</Type><Server>${config.hostname}</Server><Port>${config.publicPorts.submissions}</Port><LoginName>${x(email)}</LoginName><SPA>off</SPA><SSL>on</SSL><AuthRequired>on</AuthRequired></Protocol>
</Account></Response></Autodiscover>`);
  });
  publicRoutes.get('/healthz', (req, res) => res.json({ ok: true }));

  // ---------- main app ----------
  const app = express();
  app.disable('x-powered-by');
  if (config.behindProxy) app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src * data: blob:; media-src * data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'SAMEORIGIN',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (config.webUrl.startsWith('https://')) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.use(publicRoutes);
  app.use(cookieParser());
  app.get('/auth/login', auth.loginRedirect);
  app.get('/auth/callback', auth.loginCallback);
  app.post('/auth/logout', auth.logout);
  app.use('/api/setup', express.json({ limit: '256kb' }), setup.router);

  const api = express.Router();
  api.use(express.json({ limit: `${config.maxMessageMb + 5}mb` }));
  api.use(auth.requireUser);
  api.use(mail.router);
  api.use(compose.router);
  api.use(settings.router);
  api.use('/admin', auth.requireAdmin, admin.router);
  api.use((req, res) => res.status(404).json({ error: 'Not found' }));
  api.use((err, req, res, _next) => {
    const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : err.responseText || err.serverResponseCode ? 400 : 500);
    if (status >= 500) log.error('api error', { path: req.path, err: err.message, stack: config.dev ? err.stack : undefined });
    res.status(status).json({ error: err.responseText || err.message || 'Something went wrong' });
  });
  app.use('/api', api);

  app.use(express.static(webRoot, { index: false, maxAge: '1h', setHeaders: (res, p) => {
    if (/\/assets\//.test(p)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    else if (/(sw\.js|manifest\.webmanifest)$/.test(p)) res.set('Cache-Control', 'no-cache');
    if (p.endsWith('.webmanifest')) res.type('application/manifest+json');
  } }));
  app.get('*', (req, res) => {
    const index = path.join(webRoot, 'index.html');
    if (!fs.existsSync(index)) return res.status(500).send('Web UI has not been built');
    res.set('Cache-Control', 'no-cache').sendFile(index);
  });

  // ---------- plain http: ACME + autoconfig, everything else -> https ----------
  const plain = express();
  plain.disable('x-powered-by');
  plain.use(publicRoutes);
  plain.use((req, res) => {
    // Before setup (or behind a proxy) serve the app over plain http so the wizard is reachable on the LAN.
    if (config.behindProxy || config.setupMode) return app(req, res);
    // The wizard page that just applied settings over http keeps polling this until the restart is done.
    if (req.method === 'GET' && req.path === '/api/setup/status') return app(req, res);
    const host = (req.headers.host || config.hostname).replace(/:\d+$/, '');
    res.redirect(301, `https://${host}${config.publicPorts.https === 443 ? '' : `:${config.publicPorts.https}`}${req.originalUrl}`);
  });

  // ---------- internal: Dovecot asks us whether an app password is valid ----------
  const internal = express();
  internal.use(express.urlencoded({ extended: false }));
  internal.all('/introspect', (req, res) => {
    const token = req.body?.token || req.query.token || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const email = directory.checkAppPassword(token);
    if (!email) return res.json({ active: false });
    res.json({ active: true, username: email });
  });

  apps.main = app; apps.plain = plain; apps.internal = internal;
  acme.onCertChange(() => servers.reloadCert?.());

  if (config.setupMode) {
    log.warn('Mailflow is not set up yet: open the web UI and follow the setup wizard (the setup code is in the container log)');
    return;
  }

  // ---------- background jobs ----------
  const every = (ms, fn, name) => {
    const run = async () => { try { await fn(); } catch (e) { log.warn(`${name} failed`, { err: e.message }); } };
    setTimeout(run, 3000);
    return setInterval(run, ms);
  };
  every(2000, compose.processOutbox, 'outbox');
  every(30000, mail.wakeSnoozed, 'snooze');
  const push = await import('./push.js');
  every(15000, push.checkNewMail, 'new-mail notifications');
  every(15 * 60e3, auth.checkSsoAccounts, 'sso account check');
  every(3600e3, () => { auth.sweepSessions(); compose.sweepUploads(); db.prepare('DELETE FROM snippets WHERE rowid IN (SELECT rowid FROM snippets ORDER BY rowid LIMIT MAX(0, (SELECT COUNT(*) FROM snippets) - 200000))').run(); }, 'cleanup');
  if (config.ddns.provider !== 'none' || config.tlsMode === 'acme') every(config.ddns.interval * 1000, dns.runDdns, 'ddns');
  else setTimeout(() => dns.runDdns().catch(() => {}), 5000);
  if (config.ldap.url) every(config.ldap.interval * 1000, async () => { const r = await directory.syncLdap(); if (r) (await import('./db.js')).kvSet('ldapSync', r); }, 'ldap sync');
  if (config.tlsMode === 'acme') {
    setTimeout(() => acme.ensureCertificate().catch(() => {}), 15000);
    setInterval(() => acme.ensureCertificate().catch(() => {}), 10 * 60e3);
  }
  if (config.cloudflare.token && config.cloudflare.manageRecords) {
    setTimeout(async () => {
      if (config.tunnel.builtIn && config.tunnel.tunnelId) {
        try { const t = await dns.cfConfigureTunnel(); log.info('cloudflare tunnel routes', { hostnames: t.routes.map((r) => r.hostname), service: t.routes[0]?.service }); }
        catch (e) { log.warn('could not add hostnames to the Cloudflare Tunnel (add them by hand in Zero Trust)', { err: e.message }); }
      }
      try { if (!dns.ddnsState().ip) await dns.runDdns(); const r = await dns.cfApplyAll(); log.info('cloudflare records', { changed: r.filter((x) => !/unchanged/.test(x.result)).map((x) => `${x.type} ${x.name}: ${x.result}`) }); }
      catch (e) { log.warn('cloudflare record sync failed', { err: e.message }); }
    }, 8000);
  }
  log.info(`Mailflow ready for ${config.domains.join(', ')} at ${config.webUrl}`);
}

main().catch((e) => { log.error('fatal', { err: e.stack || e.message }); process.exit(1); });
