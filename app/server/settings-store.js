// Settings saved by the setup wizard (/data/config/settings.json).
// Precedence: a non-empty container environment variable always wins ("locked" in the UI),
// otherwise the wizard's saved value, otherwise the built-in default.
import fs from 'node:fs';

export const SETTING_KEYS = [
  'MAIL_DOMAIN', 'MAIL_HOSTNAME', 'EXTRA_DOMAINS',
  'WEB_MODE', 'WEB_URL', 'BEHIND_PROXY', 'CLOUDFLARE_TUNNEL_TOKEN', 'TUNNEL_SERVICE_URL',
  'PUBLIC_IMAPS_PORT', 'PUBLIC_SUBMISSIONS_PORT', 'PUBLIC_SUBMISSION_PORT', 'PUBLIC_HTTPS_PORT',
  'TLS_MODE', 'ACME_EMAIL', 'ACME_CHALLENGE', 'ACME_STAGING',
  'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_MANAGE_RECORDS',
  'DDNS_PROVIDER', 'DDNS_UPDATE_URL', 'PUBLIC_IP', 'DDNS_IPV6', 'ENABLE_IPV6',
  'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_SCOPES', 'OIDC_ADMIN_GROUP', 'OIDC_ALLOWED_GROUP',
  'OIDC_USERNAME_CLAIM', 'ADMIN_USERS', 'MAILBOX_NAMING',
  'DEFAULT_QUOTA_MB', 'MAX_MESSAGE_SIZE_MB',
  'LDAP_URL', 'LDAP_BIND_DN', 'LDAP_BIND_PASSWORD', 'LDAP_BASE_DN', 'LDAP_USER_FILTER',
  'RELAY_HOST', 'RELAY_PORT', 'RELAY_USER', 'RELAY_PASSWORD', 'RELAY_SPF_INCLUDE',
  'DMARC_POLICY', 'DMARC_RUA', 'MTA_STS_MODE',
];
export const SECRET_KEYS = ['CLOUDFLARE_TUNNEL_TOKEN', 'CLOUDFLARE_API_TOKEN', 'OIDC_CLIENT_SECRET', 'LDAP_BIND_PASSWORD', 'RELAY_PASSWORD'];

const dataDir = process.env.DATA_DIR || '/data';
export const settingsFile = `${dataDir}/config/settings.json`;

export function readSaved() {
  try {
    const j = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    const out = {};
    for (const k of SETTING_KEYS) if (typeof j[k] === 'string' && j[k] !== '') out[k] = j[k];
    return out;
  } catch { return {}; }
}

/** Keys set by the container itself (docker-compose / .env). The wizard cannot override these. */
export const lockedKeys = (env = process.env) => SETTING_KEYS.filter((k) => env[k] !== undefined && env[k] !== '');

/** Environment merged with saved settings (env wins). */
export function mergedEnv(env = process.env) {
  const saved = readSaved();
  const out = { ...env };
  for (const k of SETTING_KEYS) if ((env[k] === undefined || env[k] === '') && saved[k] !== undefined) out[k] = saved[k];
  return out;
}

export function writeSaved(values) {
  const clean = {};
  for (const k of SETTING_KEYS) {
    const v = values[k];
    if (v === undefined || v === null || v === '') continue;
    clean[k] = String(v).replace(/[\r\n\0]/g, '').trim();
  }
  fs.mkdirSync(`${dataDir}/config`, { recursive: true });
  fs.writeFileSync(`${settingsFile}.new`, JSON.stringify(clean, null, 2), { mode: 0o600 });
  fs.renameSync(`${settingsFile}.new`, settingsFile);
  return clean;
}
