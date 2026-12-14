// Expected DNS records, live checks, public-IP detection, DDNS and Cloudflare automation.
import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';
import { Resolver } from 'node:dns/promises';
import { config } from './config.js';
import { kvGet, kvSet, now } from './db.js';
import { log } from './log.js';

const resolver = new Resolver({ timeout: 4000, tries: 2 });
resolver.setServers((process.env.DNS_CHECK_SERVERS || '1.1.1.1,8.8.8.8').split(','));

// ---------- public IP + DDNS ----------
export async function detectPublicIp(v6 = false) {
  if (!v6 && config.ddns.staticIp) return config.ddns.staticIp;
  const url = v6 ? config.ddns.ipUrlV6 : config.ddns.ipUrlV4;
  for (const u of [url, v6 ? 'https://ipv6.icanhazip.com' : 'https://ipv4.icanhazip.com']) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
      const ip = (await r.text()).trim();
      if (net.isIP(ip) === (v6 ? 6 : 4)) return ip;
    } catch { /* try next */ }
  }
  return null;
}

export const ddnsState = () => kvGet('ddns', { ip: null, ip6: null, lastCheck: null, lastChange: null, lastError: null, lastUpdate: null });

export async function runDdns() {
  const st = ddnsState();
  st.lastCheck = now();
  try {
    const ip = await detectPublicIp(false);
    const ip6 = config.ddns.ipv6 ? await detectPublicIp(true) : null;
    if (!ip) throw new Error('Could not detect the public IP address');
    const changed = ip !== st.ip || (config.ddns.ipv6 && ip6 !== st.ip6);
    if (changed) log.info('public IP', { ip, ip6, previous: st.ip });
    if (config.ddns.provider === 'cloudflare') {
      // Compare with what DNS currently says so an out-of-band change is corrected too.
      await cfUpsert(config.hostname, 'A', ip);
      if (ip6) await cfUpsert(config.hostname, 'AAAA', ip6);
      st.lastUpdate = now();
    } else if (config.ddns.provider === 'url' && config.ddns.updateUrl && (changed || !st.lastUpdate)) {
      const u = config.ddns.updateUrl.replace(/\{ip\}/g, ip).replace(/\{ip6\}/g, ip6 || '');
      const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
      const body = (await r.text()).slice(0, 200);
      if (!r.ok || /^(ko|badauth|nohost|abuse|911|error)/i.test(body.trim())) throw new Error(`DDNS update URL answered ${r.status}: ${body}`);
      st.lastUpdate = now();
    }
    if (changed) st.lastChange = now();
    Object.assign(st, { ip, ip6, lastError: null });
  } catch (e) {
    st.lastError = e.message;
    log.warn('ddns', { err: e.message });
  }
  kvSet('ddns', st);
  return st;
}

// ---------- expected records ----------
export function dkimPublicKey(domain) {
  try {
    const pem = fs.readFileSync(`${config.dataDir}/dkim/${domain}.${config.dkimSelector}.pub`, 'utf8');
    return pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  } catch { return null; }
}

export function mtaStsPolicy() {
  return `version: STSv1\nmode: ${config.mtaStsMode}\nmx: ${config.hostname}\nmax_age: ${config.mtaStsMode === 'enforce' ? 1209600 : 86400}\n`;
}
const mtaStsId = () => crypto.createHash('sha1').update(mtaStsPolicy()).digest('hex').slice(0, 16);

export function spfValue() {
  const parts = ['v=spf1', 'mx'];
  if (config.relay.spfInclude) for (const inc of config.relay.spfInclude.split(/[,\s]+/).filter(Boolean)) parts.push(`include:${inc}`);
  parts.push('~all');
  return parts.join(' ');
}

export function webHostname() {
  try { return new URL(config.webUrl).hostname.toLowerCase(); } catch { return ''; }
}

/** Hostnames that must be routed through the Cloudflare Tunnel (web UI + web-based helpers). */
export function tunnelHostnames() {
  const names = [webHostname()];
  for (const d of config.domains) names.push(`mta-sts.${d}`, `autoconfig.${d}`, `autodiscover.${d}`);
  return [...new Set(names.filter(Boolean))];
}

export function expectedRecords(domain) {
  const ip = ddnsState().ip;
  const h = config.hostname;
  const recs = [];
  const add = (r) => recs.push({ ttl: 3600, required: false, ...r });
  if (domain === config.primaryDomain || h.endsWith(`.${domain}`)) {
    add({ type: 'A', name: h, value: ip || '<your public IP>', purpose: 'Points your mail hostname at this server (kept up to date by DDNS)', required: true, ddns: true });
    if (config.ddns.ipv6 && ddnsState().ip6) add({ type: 'AAAA', name: h, value: ddnsState().ip6, purpose: 'IPv6 for the mail hostname', ddns: true });
  }
  add({ type: 'MX', name: domain, value: h, priority: 10, purpose: 'Tells the world to deliver mail for this domain here', required: true });
  add({ type: 'TXT', name: domain, value: spfValue(), purpose: 'SPF: which servers may send mail as this domain', required: true, match: 'v=spf1' });
  const dk = dkimPublicKey(domain);
  add({ type: 'TXT', name: `${config.dkimSelector}._domainkey.${domain}`, value: dk ? `v=DKIM1; k=rsa; p=${dk}` : '<key not generated yet - restart the container>', purpose: 'DKIM: public key that proves mail was signed by this server', required: true, match: 'v=DKIM1' });
  add({ type: 'TXT', name: `_dmarc.${domain}`, value: `v=DMARC1; p=${config.dmarcPolicy}; adkim=s; aspf=r; pct=100; rua=mailto:${config.dmarcRua || `dmarc-reports@${domain}`}`, purpose: 'DMARC: tells receivers to trust only SPF/DKIM-aligned mail', required: true, match: 'v=DMARC1' });
  add({ type: 'TXT', name: `_mta-sts.${domain}`, value: `v=STSv1; id=${mtaStsId()}`, purpose: 'MTA-STS: other servers must use TLS to reach you', match: 'v=STSv1' });
  // mta-sts / autoconfig / autodiscover are web pages: with a Cloudflare Tunnel they go through the tunnel.
  const webHost = webHostname();
  const viaTunnel = config.webMode === 'tunnel';
  const tunnelTarget = config.tunnel.tunnelId ? `${config.tunnel.tunnelId}.cfargotunnel.com` : '<your-tunnel-id>.cfargotunnel.com';
  const webRec = (name, purpose) => (viaTunnel
    ? { type: 'CNAME', name, value: tunnelTarget, proxied: true, tunnel: true, purpose: `${purpose} (through your Cloudflare Tunnel)` }
    : { type: 'CNAME', name, value: h, purpose });
  if (webHost && webHost !== h && (webHost === domain || webHost.endsWith(`.${domain}`))) {
    if (viaTunnel) add({ ...webRec(webHost, 'Webmail address'), required: true });
    else if (config.webMode === 'proxy') add({ type: 'CNAME', name: webHost, value: h, purpose: 'Webmail address (point it at your reverse proxy if that runs elsewhere)' });
  }
  add({ type: 'TXT', name: `_mta-sts.${domain}`, value: `v=STSv1; id=${mtaStsId()}`, purpose: 'MTA-STS: other servers must use TLS to reach you', match: 'v=STSv1' });
  add(webRec(`mta-sts.${domain}`, 'Hosts the MTA-STS policy file'));
  add({ type: 'TXT', name: `_smtp._tls.${domain}`, value: `v=TLSRPTv1; rua=mailto:tls-reports@${domain}`, purpose: 'TLS reporting', match: 'v=TLSRPTv1' });
  add(webRec(`autoconfig.${domain}`, 'Auto-setup for Thunderbird and other mail apps'));
  add(webRec(`autodiscover.${domain}`, 'Auto-setup for Outlook'));
  add({ type: 'SRV', name: `_imaps._tcp.${domain}`, value: `0 1 ${config.publicPorts.imaps} ${h}`, purpose: 'Mail app discovery (IMAP)' });
  add({ type: 'SRV', name: `_submissions._tcp.${domain}`, value: `0 1 ${config.publicPorts.submissions} ${h}`, purpose: 'Mail app discovery (sending)' });
  return recs.map((r) => ({ ...r, name: r.name === h && h === domain ? domain : r.name }));
}

// ---------- live checks ----------
const norm = (s) => String(s || '').toLowerCase().replace(/\.$/, '').replace(/\s+/g, ' ').trim();

export async function lookup(type, name) {
  try {
    switch (type) {
      case 'A': return await resolver.resolve4(name);
      case 'AAAA': return await resolver.resolve6(name);
      case 'MX': return (await resolver.resolveMx(name)).map((m) => `${m.priority} ${m.exchange}`);
      case 'TXT': return (await resolver.resolveTxt(name)).map((c) => c.join(''));
      case 'CNAME': {
        try { return await resolver.resolveCname(name); } catch { /* maybe an A record */ }
        const a = await resolver.resolve4(name);
        return a.length ? [`A:${a.join(',')}`] : [];
      }
      case 'SRV': return (await resolver.resolveSrv(name)).map((s) => `${s.priority} ${s.weight} ${s.port} ${s.name}`);
      default: return [];
    }
  } catch { return []; }
}

export async function checkRecords(domain) {
  const recs = expectedRecords(domain);
  const hostIps = await lookup('A', config.hostname);
  return Promise.all(recs.map(async (r) => {
    const found = await lookup(r.type, r.name);
    let ok = false;
    if (r.type === 'MX') ok = found.some((f) => norm(f.split(' ')[1]) === norm(r.value));
    else if (r.type === 'TXT' && r.match === 'v=DKIM1') ok = found.some((f) => f.replace(/\s/g, '').includes(String(r.value.split('p=')[1] || '').replace(/\s/g, '')));
    else if (r.type === 'TXT' && r.match === 'v=spf1') ok = found.some((f) => /^v=spf1/i.test(f) && (/\bmx\b|a:|ip4:/.test(f)) && (!config.relay.spfInclude || config.relay.spfInclude.split(/[,\s]+/).every((i) => f.includes(i))));
    else if (r.type === 'TXT' && r.match) ok = found.some((f) => f.startsWith(r.match.split(';')[0]));
    else if (r.type === 'CNAME' && r.tunnel) ok = found.length > 0; // proxied names answer with Cloudflare's IPs
    else if (r.type === 'CNAME') ok = found.some((f) => norm(f) === norm(r.value) || (f.startsWith('A:') && f.slice(2).split(',').some((ip) => hostIps.includes(ip))));
    else if (r.type === 'SRV') ok = found.some((f) => norm(f) === norm(r.value));
    else ok = found.some((f) => norm(f) === norm(r.value));
    return { ...r, found, ok };
  }));
}

export async function reverseDns(ip) {
  try { return await resolver.reverse(ip); } catch { return []; }
}

export async function blacklistCheck(ip) {
  if (!ip || net.isIP(ip) !== 4) return [];
  const rev = ip.split('.').reverse().join('.');
  const lists = ['zen.spamhaus.org', 'bl.spamcop.net', 'b.barracudacentral.org', 'dnsbl.sorbs.net'];
  return Promise.all(lists.map(async (l) => {
    try {
      const a = await resolver.resolve4(`${rev}.${l}`);
      // 127.255.255.x means the query itself was refused (public resolvers are blocked by Spamhaus).
      if (a.some((x) => x.startsWith('127.255.255.'))) return { list: l, listed: null, note: 'list refused the lookup from a public resolver' };
      const pbl = l.startsWith('zen') && a.some((x) => ['127.0.0.10', '127.0.0.11'].includes(x));
      return { list: l, listed: true, codes: a, pbl };
    } catch { return { list: l, listed: false }; }
  }));
}

export function testPort25Outbound() {
  return new Promise((resolve) => {
    const s = net.connect({ host: 'gmail-smtp-in.l.google.com', port: 25, timeout: 7000 });
    const done = (ok, why) => { s.destroy(); resolve({ ok, detail: why }); };
    s.once('data', (d) => done(String(d).startsWith('220'), String(d).trim().slice(0, 80)));
    s.once('timeout', () => done(false, 'timed out - your ISP probably blocks outbound port 25'));
    s.once('error', (e) => done(false, e.message));
  });
}

// ---------- Cloudflare ----------
const CF = process.env.CLOUDFLARE_API_URL || 'https://api.cloudflare.com/client/v4';
export async function cf(method, path, body, token = config.cloudflare.token) {
  const r = await fetch(`${CF}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.success) throw new Error(`Cloudflare: ${(j.errors || []).map((e) => e.message).join('; ') || r.status}`);
  return j.result;
}
const zoneCache = new Map();
async function zoneFor(name) {
  const parts = name.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join('.');
    if (zoneCache.has(candidate)) return zoneCache.get(candidate);
    const res = await cf('GET', `/zones?name=${encodeURIComponent(candidate)}`);
    if (res.length) { zoneCache.set(candidate, res[0].id); return res[0].id; }
  }
  throw new Error(`No Cloudflare zone found for ${name} (does the API token have access?)`);
}

export async function cfUpsert(name, type, content, extra = {}) {
  const zone = await zoneFor(name);
  const existing = await cf('GET', `/zones/${zone}/dns_records?type=${type}&name=${encodeURIComponent(name)}`);
  const proxied = !!extra.proxied;
  let body = { type, name, ttl: proxied ? 1 : extra.ttl || (type === 'A' || type === 'AAAA' ? 300 : 3600), proxied };
  if (type === 'MX') body = { ...body, content, priority: extra.priority ?? 10 };
  else if (type === 'SRV') {
    const [priority, weight, port, target] = content.split(' ');
    body = { ...body, data: { priority: +priority, weight: +weight, port: +port, target } };
  } else body = { ...body, content };
  let match = existing;
  if (type === 'TXT' && extra.match) match = existing.filter((r) => String(r.content).replace(/^"|"$/g, '').startsWith(extra.match));
  if (type === 'MX') match = existing.filter((r) => norm(r.content) === norm(content));
  if (type === 'SRV') match = existing.filter((r) => +r.data?.port === +content.split(' ')[2]);
  const target = match[0];
  if (target) {
    const same = type === 'SRV' ? norm(`${target.data.priority} ${target.data.weight} ${target.data.port} ${target.data.target}`) === norm(content)
      : norm(String(target.content).replace(/^"|"$/g, '')) === norm(content) && !!target.proxied === proxied;
    if (same) return 'unchanged';
    await cf('PUT', `/zones/${zone}/dns_records/${target.id}`, body);
    return 'updated';
  }
  if (type === 'CNAME') {
    const clash = await cf('GET', `/zones/${zone}/dns_records?name=${encodeURIComponent(name)}`);
    if (clash.length) return 'skipped (another record already uses this name)';
  }
  await cf('POST', `/zones/${zone}/dns_records`, body);
  return 'created';
}

export async function cfApplyAll() {
  const results = [];
  for (const d of config.domains) {
    for (const r of expectedRecords(d)) {
      if (r.value.startsWith('<') || r.value.includes('<your')) { results.push({ ...r, result: 'skipped (value not known yet)' }); continue; }
      try { results.push({ ...r, result: await cfUpsert(r.name, r.type, r.value, { priority: r.priority, match: r.match, proxied: r.proxied }) }); }
      catch (e) { results.push({ ...r, result: `error: ${e.message}` }); }
    }
  }
  return results;
}

/**
 * Adds our hostnames to a remotely-managed Cloudflare Tunnel (keeps every other route the tunnel already has).
 * Needs an API token with "Account - Cloudflare Tunnel - Edit" on top of the DNS permission.
 */
export async function cfConfigureTunnel({ accountId = config.tunnel.accountId, tunnelId = config.tunnel.tunnelId, service = config.tunnel.serviceUrl, hostnames = tunnelHostnames(), token } = {}) {
  if (!accountId || !tunnelId) throw new Error('The tunnel token is missing or not valid');
  const path = `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`;
  const current = await cf('GET', path, undefined, token).catch((e) => {
    if (/not found|10000|authentication/i.test(e.message)) throw new Error(`${e.message} - the API token needs the "Cloudflare Tunnel: Edit" permission`);
    throw e;
  });
  const cfg = current?.config || {};
  const ours = new Set(hostnames.map((h) => h.toLowerCase()));
  const existing = (cfg.ingress || []).filter((r) => r.hostname && !ours.has(String(r.hostname).toLowerCase()));
  const catchAll = (cfg.ingress || []).find((r) => !r.hostname) || { service: 'http_status:404' };
  const ingress = [...existing, ...hostnames.map((hostname) => ({ hostname, service, originRequest: {} })), catchAll];
  await cf('PUT', path, { config: { ...cfg, ingress } }, token);
  const dns = [];
  for (const h of hostnames) {
    try { dns.push({ name: h, result: await cfUpsert(h, 'CNAME', `${tunnelId}.cfargotunnel.com`, { proxied: true }) }); }
    catch (e) { dns.push({ name: h, result: `error: ${e.message}` }); }
  }
  return { routes: hostnames.map((h) => ({ hostname: h, service })), kept: existing.length, dns };
}

export async function cfSetAcmeTxt(name, value, remove = false) {
  const zone = await zoneFor(name);
  const rname = `_acme-challenge.${name}`;
  if (remove) {
    const recs = await cf('GET', `/zones/${zone}/dns_records?type=TXT&name=${encodeURIComponent(rname)}`);
    for (const r of recs) if (String(r.content).replace(/"/g, '') === value) await cf('DELETE', `/zones/${zone}/dns_records/${r.id}`);
    return;
  }
  await cf('POST', `/zones/${zone}/dns_records`, { type: 'TXT', name: rname, content: value, ttl: 120 });
}

export async function resolvesToUs(name) {
  const ip = ddnsState().ip;
  const [a, hostA] = await Promise.all([lookup('A', name), lookup('A', config.hostname)]);
  if (!a.length) return false;
  return ip ? a.includes(ip) : a.some((x) => hostA.includes(x));
}
