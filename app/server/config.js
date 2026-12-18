// Central configuration, read once from environment variables.
import fs from 'node:fs';
import { mergedEnv, lockedKeys } from './settings-store.js';

// Container env vars win; otherwise values saved by the setup wizard (/data/config/settings.json).
const env = mergedEnv(process.env);
const bool = (v, d = false) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const int = (v, d) => (v === undefined || v === '' ? d : parseInt(v, 10));
const list = (v) => (v || '').split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);

const primaryDomain = (env.MAIL_DOMAIN || '').toLowerCase();
const hostname = (env.MAIL_HOSTNAME || (primaryDomain ? `mail.${primaryDomain}` : '')).toLowerCase();
const domains = [primaryDomain, ...list(env.EXTRA_DOMAINS)].filter((d, i, a) => d && a.indexOf(d) === i);

const dataDir = env.DATA_DIR || '/data';

// How people reach the web UI: this container serves HTTPS itself, a Cloudflare Tunnel, or another reverse proxy.
const webMode = ['tunnel', 'proxy'].includes((env.WEB_MODE || '').toLowerCase()) ? env.WEB_MODE.toLowerCase()
  : bool(env.BEHIND_PROXY) ? 'proxy' : 'direct';

// Ports the container listens on (change them when other containers on the host already use them).
const ports = {
  smtp: int(env.SMTP_PORT, 25),
  submissions: int(env.SUBMISSIONS_PORT, 465),
  submission: int(env.SUBMISSION_PORT, 587),
  imaps: int(env.IMAPS_PORT, 993),
  imap: int(env.IMAP_PORT, 143),
  sieve: int(env.SIEVE_PORT, 4190),
  http: int(env.HTTP_PORT, 80),
  https: int(env.HTTPS_PORT, 443),
  proxy: int(env.PROXY_HTTP_PORT, 8080),
};
// Ports mail apps and browsers use from the internet (your router may forward e.g. 993 -> 10993).
const publicPorts = {
  imaps: int(env.PUBLIC_IMAPS_PORT, ports.imaps),
  submissions: int(env.PUBLIC_SUBMISSIONS_PORT, ports.submissions),
  submission: int(env.PUBLIC_SUBMISSION_PORT, ports.submission),
  https: int(env.PUBLIC_HTTPS_PORT, ports.https),
};

function tunnelInfo(token) {
  // A tunnel token is base64 JSON: { a: accountTag, t: tunnelId, s: secret }
  try { const j = JSON.parse(Buffer.from(token, 'base64').toString()); return j.a && j.t ? { accountId: j.a, tunnelId: j.t } : null; } catch { return null; }
}

function readSecret(name) {
  try { return fs.readFileSync(`${dataDir}/secrets/${name}`, 'utf8').trim(); } catch { return ''; }
}

export const config = {
  dataDir,
  primaryDomain,
  domains,
  hostname,
  webUrl: (env.WEB_URL || `https://${hostname}${webMode === 'direct' && publicPorts.https !== 443 ? `:${publicPorts.https}` : ''}`).replace(/\/$/, ''),
  webMode,
  tunnel: {
    builtIn: webMode === 'tunnel' && !!env.CLOUDFLARE_TUNNEL_TOKEN,
    ...(tunnelInfo(env.CLOUDFLARE_TUNNEL_TOKEN || '') || {}),
    serviceUrl: env.TUNNEL_SERVICE_URL || '',
  },
  ports,
  publicPorts,
  lockedKeys: lockedKeys(process.env),
  dev: bool(env.MAILFLOW_DEV),

  // Web listeners
  httpPort: ports.http,
  httpsPort: ports.https,
  behindProxy: webMode !== 'direct',
  proxyPort: ports.proxy,
  internalPort: 8081,
  runAsUser: env.RUN_AS_USER || 'vmail',

  // TLS / ACME
  tlsMode: (env.TLS_MODE || 'acme').toLowerCase(), // acme | manual | selfsigned
  acmeEmail: env.ACME_EMAIL || '',
  acmeChallenge: (env.ACME_CHALLENGE || 'http').toLowerCase(), // http | cloudflare
  acmeStaging: bool(env.ACME_STAGING),
  acmeExtraNames: list(env.ACME_EXTRA_NAMES),

  // SSO (OIDC)
  oidc: {
    issuer: env.OIDC_ISSUER || '',
    clientId: env.OIDC_CLIENT_ID || '',
    clientSecret: env.OIDC_CLIENT_SECRET || '',
    scopes: env.OIDC_SCOPES || 'openid profile email groups',
    adminGroup: env.OIDC_ADMIN_GROUP || '',
    allowedGroup: env.OIDC_ALLOWED_GROUP || '',
    // Opt-in: pause app passwords when the identity provider rejects the account's refresh token.
    checkAccounts: env.OIDC_CHECK_ACCOUNTS === 'true',
    groupsClaim: env.OIDC_GROUPS_CLAIM || 'groups',
    usernameClaim: env.OIDC_USERNAME_CLAIM || 'preferred_username',
  },
  adminUsers: list(env.ADMIN_USERS),
  mailboxNaming: (env.MAILBOX_NAMING || 'username').toLowerCase(), // username | email
  defaultQuotaMb: int(env.DEFAULT_QUOTA_MB, 10240),
  maxMessageMb: int(env.MAX_MESSAGE_SIZE_MB, 50),

  // Optional LDAP directory sync (lets mail arrive for users who never logged in)
  ldap: {
    url: env.LDAP_URL || '',
    bindDn: env.LDAP_BIND_DN || '',
    bindPassword: env.LDAP_BIND_PASSWORD || '',
    baseDn: env.LDAP_BASE_DN || '',
    filter: env.LDAP_USER_FILTER || '(objectClass=person)',
    attrUsername: env.LDAP_ATTR_USERNAME || 'uid',
    attrName: env.LDAP_ATTR_NAME || 'cn',
    attrEmail: env.LDAP_ATTR_EMAIL || 'mail',
    attrPhoto: env.LDAP_ATTR_PHOTO || '',
    interval: int(env.LDAP_SYNC_INTERVAL, 900),
    tlsInsecure: bool(env.LDAP_TLS_INSECURE),
  },

  // Outbound relay (smarthost) - strongly recommended on residential IPs
  relay: {
    host: env.RELAY_HOST || '',
    port: int(env.RELAY_PORT, 587),
    user: env.RELAY_USER || '',
    spfInclude: env.RELAY_SPF_INCLUDE || '',
  },

  // DDNS + DNS automation
  ddns: {
    provider: (env.DDNS_PROVIDER || 'none').toLowerCase(), // none | cloudflare | url
    updateUrl: env.DDNS_UPDATE_URL || '',
    interval: int(env.DDNS_INTERVAL, 300),
    ipv6: bool(env.DDNS_IPV6),
    ipUrlV4: env.PUBLIC_IP_URL || 'https://api.ipify.org',
    ipUrlV6: env.PUBLIC_IP6_URL || 'https://api6.ipify.org',
    staticIp: env.PUBLIC_IP || '',
  },
  cloudflare: {
    token: env.CLOUDFLARE_API_TOKEN || '',
    manageRecords: bool(env.CLOUDFLARE_MANAGE_RECORDS, true),
  },
  dmarcPolicy: env.DMARC_POLICY || 'quarantine',
  dmarcRua: env.DMARC_RUA || '',
  mtaStsMode: env.MTA_STS_MODE || 'testing',
  dkimSelector: env.DKIM_SELECTOR || 'mail',

  // Internal plumbing
  imapHost: '127.0.0.1',
  imapPort: ports.imap,
  smtpHost: '127.0.0.1',
  smtpPort: 10025,
  rspamdUrl: 'http://127.0.0.1:11334',
  masterUser: 'mailflow-master',
  masterPassword: readSecret('master.pw'),
  sessionSecret: readSecret('session.key'),
};

// Nothing usable until there is a domain and an SSO client: the web UI then shows the setup wizard.
config.setupMode = !config.primaryDomain || !config.oidc.issuer || !config.oidc.clientId;
config.tunnel.serviceUrl ||= `http://localhost:${config.proxyPort}`;

export function isOurDomain(d) {
  return config.domains.includes(String(d || '').toLowerCase());
}

export function validateConfig() {
  const problems = [];
  if (!config.primaryDomain) problems.push('MAIL_DOMAIN is not set');
  if (!config.oidc.issuer || !config.oidc.clientId) problems.push('OIDC_ISSUER / OIDC_CLIENT_ID are not set - nobody will be able to log in');
  if (config.tlsMode === 'acme' && !config.acmeEmail) problems.push('ACME_EMAIL is not set (Let\'s Encrypt account email)');
  if (config.acmeChallenge === 'cloudflare' && !config.cloudflare.token) problems.push('ACME_CHALLENGE=cloudflare needs CLOUDFLARE_API_TOKEN');
  if (config.webMode === 'tunnel' && !env.WEB_URL) problems.push('Cloudflare Tunnel mode needs the webmail address (WEB_URL)');
  if (config.webMode === 'tunnel' && config.tlsMode === 'acme' && config.acmeChallenge === 'http') problems.push('With a Cloudflare Tunnel, Let\'s Encrypt should use the Cloudflare DNS challenge (port 80 usually isn\'t forwarded)');
  if (config.ddns.provider === 'cloudflare' && !config.cloudflare.token) problems.push('DDNS_PROVIDER=cloudflare needs CLOUDFLARE_API_TOKEN');
  if (config.oidc.issuer && !config.oidc.allowedGroup) problems.push('OIDC_ALLOWED_GROUP is not set - everyone in your identity provider can create a mailbox and send mail as your domain');
  return problems;
}
