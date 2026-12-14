// Let's Encrypt certificates for the web UI, IMAP and SMTP (one cert, several names).
import fs from 'node:fs';
import acme from 'acme-client';
import { config } from './config.js';
import { kvGet, kvSet, now } from './db.js';
import { cfSetAcmeTxt, resolvesToUs } from './dns.js';
import { log } from './log.js';

const dir = `${config.dataDir}/certs`;
export const certFiles = { cert: `${dir}/fullchain.pem`, key: `${dir}/privkey.pem` };
export const httpChallenges = new Map();
let listeners = [];
export const onCertChange = (fn) => listeners.push(fn);

export function certInfo() {
  try {
    const info = acme.crypto.readCertificateInfo(fs.readFileSync(certFiles.cert));
    return {
      names: [info.domains.commonName, ...(info.domains.altNames || [])].filter((v, i, a) => v && a.indexOf(v) === i),
      issuer: info.issuer?.commonName || '', notAfter: info.notAfter?.getTime?.() || null,
      selfSigned: fs.existsSync(`${dir}/.selfsigned`),
    };
  } catch { return null; }
}

async function wantedNames() {
  const names = [config.hostname, ...config.acmeExtraNames];
  try { const u = new URL(config.webUrl); if (!names.includes(u.hostname)) names.push(u.hostname); } catch { /* ignore */ }
  for (const d of config.domains) for (const sub of ['mta-sts', 'autoconfig', 'autodiscover']) names.push(`${sub}.${d}`);
  const ok = [];
  for (const n of [...new Set(names)]) {
    // Only ask for names that actually point here, otherwise the whole order fails.
    if (n === config.hostname || await resolvesToUs(n)) ok.push(n);
  }
  return ok;
}

let running = false;
export async function ensureCertificate({ force = false } = {}) {
  if (config.tlsMode !== 'acme' || running) return null;
  const state = kvGet('acme', { lastAttempt: 0, lastError: null, failures: 0 });
  const info = certInfo();
  const names = await wantedNames();
  const missing = !info || info.selfSigned || names.some((n) => !info.names.includes(n));
  const expiring = info?.notAfter && info.notAfter - now() < 30 * 86400e3;
  if (!force && !missing && !expiring) return info;
  const backoff = Math.min(6 * 3600e3, 10 * 60e3 * 2 ** Math.max(state.failures - 1, 0));
  if (!force && state.failures && now() - state.lastAttempt < backoff) return info;

  running = true;
  state.lastAttempt = now();
  try {
    log.info('requesting certificate', { names, challenge: config.acmeChallenge, staging: config.acmeStaging });
    let accountKey = kvGet('acmeAccountKey');
    if (!accountKey) { accountKey = (await acme.crypto.createPrivateKey()).toString(); kvSet('acmeAccountKey', accountKey); }
    const client = new acme.Client({
      directoryUrl: config.acmeStaging ? acme.directory.letsencrypt.staging : acme.directory.letsencrypt.production,
      accountKey,
    });
    const [key, csr] = await acme.crypto.createCsr({ commonName: names[0], altNames: names });
    const dns = config.acmeChallenge === 'cloudflare';
    const cert = await client.auto({
      csr, email: config.acmeEmail || undefined, termsOfServiceAgreed: true,
      challengePriority: dns ? ['dns-01'] : ['http-01'],
      // Home routers often can't reach their own public IP (no NAT loopback), so let Let's Encrypt do the checking.
      skipChallengeVerification: true,
      challengeCreateFn: async (authz, challenge, keyAuthorization) => {
        if (challenge.type === 'http-01') httpChallenges.set(challenge.token, keyAuthorization);
        else { await cfSetAcmeTxt(authz.identifier.value, keyAuthorization); await new Promise((r) => setTimeout(r, 20000)); }
      },
      challengeRemoveFn: async (authz, challenge, keyAuthorization) => {
        if (challenge.type === 'http-01') httpChallenges.delete(challenge.token);
        else await cfSetAcmeTxt(authz.identifier.value, keyAuthorization, true).catch(() => {});
      },
    });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${certFiles.key}.new`, key, { mode: 0o600 });
    fs.writeFileSync(`${certFiles.cert}.new`, cert);
    fs.renameSync(`${certFiles.key}.new`, certFiles.key);
    fs.renameSync(`${certFiles.cert}.new`, certFiles.cert);
    fs.rmSync(`${dir}/.selfsigned`, { force: true });
    Object.assign(state, { failures: 0, lastError: null, lastSuccess: now() });
    kvSet('acme', state);
    log.info('certificate installed', { names });
    for (const fn of listeners) fn();
    return certInfo();
  } catch (e) {
    state.failures = (state.failures || 0) + 1;
    state.lastError = e.message;
    kvSet('acme', state);
    log.error('certificate request failed', { err: e.message });
    return info;
  } finally { running = false; }
}

export const acmeState = () => kvGet('acme', { lastAttempt: 0, lastError: null, failures: 0 });
