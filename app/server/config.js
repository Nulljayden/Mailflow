// Central configuration, read once from environment variables.
import fs from 'node:fs';

const env = process.env;
const bool = (v, d = false) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const int = (v, d) => (v === undefined || v === '' ? d : parseInt(v, 10));
const list = (v) => (v || '').split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);

const primaryDomain = (env.MAIL_DOMAIN || '').toLowerCase();
const hostname = (env.MAIL_HOSTNAME || (primaryDomain ? `mail.${primaryDomain}` : '')).toLowerCase();
const domains = [primaryDomain, ...list(env.EXTRA_DOMAINS)].filter((d, i, a) => d && a.indexOf(d) === i);

const dataDir = env.DATA_DIR || '/data';

function readSecret(name) {
  try { return fs.readFileSync(`${dataDir}/secrets/${name}`, 'utf8').trim(); } catch { return ''; }
}

export const config = {
  dataDir,
  primaryDomain,
  domains,
  hostname,
  webUrl: (env.WEB_URL || `https://${hostname}`).replace(/\/$/, ''),
  dev: bool(env.MAILFLOW_DEV),

  // Web listeners
  httpPort: int(env.HTTP_PORT, 80),
  httpsPort: int(env.HTTPS_PORT, 443),
  behindProxy: bool(env.BEHIND_PROXY),
  proxyPort: int(env.PROXY_HTTP_PORT, 8080),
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
  imapPort: 143,
  smtpHost: '127.0.0.1',
  smtpPort: 10025,
  rspamdUrl: 'http://127.0.0.1:11334',
  masterUser: 'mailflow-master',
  masterPassword: readSecret('master.pw'),
  sessionSecret: readSecret('session.key'),
};

export function isOurDomain(d) {
  return config.domains.includes(String(d || '').toLowerCase());
}

export function validateConfig() {
  const problems = [];
  if (!config.primaryDomain) problems.push('MAIL_DOMAIN is not set');
  if (!config.oidc.issuer || !config.oidc.clientId) problems.push('OIDC_ISSUER / OIDC_CLIENT_ID are not set - nobody will be able to log in');
  if (config.tlsMode === 'acme' && !config.acmeEmail) problems.push('ACME_EMAIL is not set (Let\'s Encrypt account email)');
  if (config.acmeChallenge === 'cloudflare' && !config.cloudflare.token) problems.push('ACME_CHALLENGE=cloudflare needs CLOUDFLARE_API_TOKEN');
  if (config.ddns.provider === 'cloudflare' && !config.cloudflare.token) problems.push('DDNS_PROVIDER=cloudflare needs CLOUDFLARE_API_TOKEN');
  return problems;
}
