import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  Mail, Globe, Cloud, Lock, Router, KeyRound, Send, ClipboardCheck, ArrowLeft, ArrowRight, Check, Copy, Loader2,
  CheckCircle2, XCircle, AlertTriangle, Info, ChevronDown, ChevronRight, Server, Network, Rocket, ShieldCheck,
} from 'lucide-react';
import { api, setSetupCode, hasSetupCode } from '../api.js';

// ---------------------------------------------------------------------------------------------
// Step-by-step setup. Works before anyone can sign in (with the setup code from the container
// log) and later for admins who want to change the server settings.
// ---------------------------------------------------------------------------------------------

const STEPS = [
  { id: 'welcome', title: 'Welcome', icon: Rocket },
  { id: 'domain', title: 'Your domain', icon: Mail },
  { id: 'web', title: 'Webmail access', icon: Globe },
  { id: 'dns', title: 'DNS & your IP', icon: Cloud },
  { id: 'cert', title: 'Certificates', icon: Lock },
  { id: 'ports', title: 'Ports & router', icon: Router },
  { id: 'sso', title: 'Sign-in (SSO)', icon: KeyRound },
  { id: 'send', title: 'Sending mail', icon: Send },
  { id: 'review', title: 'Review & apply', icon: ClipboardCheck },
];

// Which step owns each setting (to jump to the first problem after a failed save).
const FIELD_STEP = {
  MAIL_DOMAIN: 'domain', MAIL_HOSTNAME: 'domain', EXTRA_DOMAINS: 'domain', DEFAULT_QUOTA_MB: 'domain', MAX_MESSAGE_SIZE_MB: 'domain',
  WEB_MODE: 'web', WEB_URL: 'web', CLOUDFLARE_TUNNEL_TOKEN: 'web', TUNNEL_SERVICE_URL: 'web',
  CLOUDFLARE_API_TOKEN: 'dns', DDNS_PROVIDER: 'dns', DDNS_UPDATE_URL: 'dns', PUBLIC_IP: 'dns',
  TLS_MODE: 'cert', ACME_EMAIL: 'cert', ACME_CHALLENGE: 'cert',
  PUBLIC_IMAPS_PORT: 'ports', PUBLIC_SUBMISSIONS_PORT: 'ports', PUBLIC_SUBMISSION_PORT: 'ports', PUBLIC_HTTPS_PORT: 'ports',
  OIDC_ISSUER: 'sso', OIDC_CLIENT_ID: 'sso', OIDC_CLIENT_SECRET: 'sso',
  RELAY_HOST: 'send', RELAY_PORT: 'send', RELAY_USER: 'send', RELAY_PASSWORD: 'send',
};

const DEFAULTS = {
  WEB_MODE: 'direct', TLS_MODE: 'acme', ACME_CHALLENGE: 'http', DDNS_PROVIDER: 'none', CLOUDFLARE_MANAGE_RECORDS: 'true',
  MAILBOX_NAMING: 'username', OIDC_SCOPES: 'openid profile email groups', DMARC_POLICY: 'quarantine', MTA_STS_MODE: 'testing',
  DEFAULT_QUOTA_MB: '10240', MAX_MESSAGE_SIZE_MB: '50', RELAY_PORT: '587',
};

const RELAYS = [
  { id: 'smtp2go', name: 'SMTP2GO', host: 'mail.smtp2go.com', port: '587', spf: 'spf.smtp2go.com', note: 'Free: 1,000 emails/month' },
  { id: 'brevo', name: 'Brevo', host: 'smtp-relay.brevo.com', port: '587', spf: 'spf.brevo.com', note: 'Free: 300 emails/day' },
  { id: 'ses', name: 'Amazon SES', host: 'email-smtp.us-east-1.amazonaws.com', port: '587', spf: 'amazonses.com', note: 'Pay per use, very cheap - change the region in the hostname' },
  { id: 'mailgun', name: 'Mailgun', host: 'smtp.mailgun.org', port: '587', spf: 'mailgun.org', note: 'Trial, then paid' },
  { id: 'other', name: 'Other', host: '', port: '587', spf: '', note: '' },
];

const SSO_HELP = {
  authentik: { name: 'Authentik', issuer: 'https://auth.example.com/application/o/mailflow/', steps: [
    'Applications → Applications → Create with provider.',
    'Choose "OAuth2/OpenID Provider". Client type: Confidential.',
    'Paste the Redirect URI below into "Redirect URIs/Origins" (strict).',
    'Copy the Client ID and Client Secret into the fields below.',
    'The issuer is shown on the provider page as "OpenID Configuration Issuer".',
  ] },
  keycloak: { name: 'Keycloak', issuer: 'https://keycloak.example.com/realms/myrealm', steps: [
    'Clients → Create client → OpenID Connect, Client ID "mailflow".',
    'Turn on "Client authentication". Standard flow on.',
    'Valid redirect URIs: the Redirect URI below. Valid post logout redirect URIs: the sign-out address below.',
    'Credentials tab → copy the Client Secret.',
    'For groups: Client scopes → mailflow-dedicated → Add mapper → "Group Membership", token claim name "groups", full group path off.',
  ] },
  authelia: { name: 'Authelia', issuer: 'https://auth.example.com', steps: [
    'Add a client under identity_providers.oidc.clients with client_id "mailflow" and a hashed client_secret.',
    'redirect_uris: the Redirect URI below. scopes: openid, profile, email, groups.',
    'authorization_policy: two_factor (or one_factor). Restart Authelia.',
    'The issuer is your Authelia URL.',
  ] },
  other: { name: 'Other', issuer: 'https://sso.example.com', steps: [
    'Create an OpenID Connect (OAuth2) "web" or "confidential" application.',
    'Set the Redirect URI below, and allow the scopes openid, profile, email (and groups if available).',
    'Copy the client ID/secret. The issuer is the URL that serves /.well-known/openid-configuration.',
  ] },
};

const Ctx = createContext(null);
const useW = () => useContext(Ctx);
const on = (v) => /^(1|true|yes|on)$/i.test(String(v || ''));

// ---------------------------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------------------------
function F({ k, label, hint, placeholder, type = 'text', children, wide }) {
  const { v, set, locked, errors, secretsSet } = useW();
  const isLocked = locked.includes(k);
  const secret = type === 'password';
  return (
    <label className={`field wz-field ${wide ? 'wide' : ''}`}>
      <span>{label} {isLocked && <span className="badge" title="Set by an environment variable / .env file. Change it there.">set in .env</span>}</span>
      {children || (
        <input className={`input ${errors[k] ? 'bad' : ''}`} type={secret ? 'password' : type} value={v[k] || ''} disabled={isLocked}
          autoComplete={secret ? 'new-password' : 'off'} spellCheck={false}
          placeholder={secret && secretsSet[k] ? '•••••••• saved - leave empty to keep' : placeholder}
          onChange={(e) => set(k, e.target.value)} />
      )}
      {errors[k] ? <em className="wz-err">{errors[k]}</em> : hint ? <em className="wz-hint">{hint}</em> : null}
    </label>
  );
}

function Sel({ k, options }) {
  const { v, set, locked } = useW();
  return (
    <select className="input" value={v[k] || ''} disabled={locked.includes(k)} onChange={(e) => set(k, e.target.value)}>
      {options.map(([val, text]) => <option key={val} value={val}>{text}</option>)}
    </select>
  );
}

function Choice({ value, onChange, options, disabled }) {
  return (
    <div className="wz-choices">
      {options.map((o) => {
        const Icon = o.icon;
        const off = disabled || o.disabled;
        return (
          <button type="button" key={o.id} className={`wz-choice ${value === o.id ? 'on' : ''}`} disabled={off} onClick={() => onChange(o.id)}>
            <div className="wz-choice-top">{Icon && <Icon size={18} />}<strong>{o.title}</strong>{o.badge && <span className="badge blue">{o.badge}</span>}<span className="wz-radio" /></div>
            {o.desc && <div className="wz-choice-desc">{o.desc}</div>}
          </button>
        );
      })}
    </div>
  );
}

function CopyBox({ text, label }) {
  const [done, setDone] = useState(false);
  const copy = () => {
    const finish = () => { setDone(true); setTimeout(() => setDone(false), 1500); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(finish, finish);
    else {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
      try { document.execCommand('copy'); } catch { /* ignore */ } t.remove(); finish();
    }
  };
  return (
    <div className="wz-copy">
      {label && <div className="wz-copy-label">{label}</div>}
      <div className="wz-copy-row"><pre>{text}</pre><button type="button" className="btn sm" onClick={copy}>{done ? <Check size={14} /> : <Copy size={14} />}{done ? 'Copied' : 'Copy'}</button></div>
    </div>
  );
}

function Note({ kind = 'info', children }) {
  const Icon = kind === 'warn' ? AlertTriangle : kind === 'ok' ? CheckCircle2 : Info;
  return <div className={`wz-note ${kind}`}><Icon size={18} /><div>{children}</div></div>;
}

function More({ title, children, open: initial = false }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="wz-more">
      <button type="button" className="wz-more-btn" onClick={() => setOpen(!open)}>{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}{title}</button>
      {open && <div className="wz-more-body">{children}</div>}
    </div>
  );
}

/** Button that runs an async check and shows the result next to it. */
function Test({ label, run, render }) {
  const [state, setState] = useState(null);
  const go = async () => {
    setState({ busy: true });
    try { setState({ result: await run() }); } catch (e) { setState({ result: { ok: false, error: e.message } }); }
  };
  const r = state?.result;
  return (
    <div className="wz-test">
      <button type="button" className="btn sm" onClick={go} disabled={state?.busy}>{state?.busy ? <Loader2 size={14} className="spin" /> : <ShieldCheck size={14} />}{label}</button>
      {r && (render ? render(r) : <span className={`wz-result ${r.ok ? 'ok' : 'bad'}`}>{r.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}{r.ok ? (r.detail || 'Works') : (r.error || r.detail || 'Failed')}</span>)}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------
function Welcome({ needCode, onUnlocked, reconfigure }) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const unlock = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { await api.post('/api/setup/unlock', { code }); setSetupCode(code.trim()); onUnlocked(); } catch (ex) { setErr(ex.message); }
    setBusy(false);
  };
  return <>
    <h1>{reconfigure ? 'Server settings' : 'Let\'s set up your mail server'}</h1>
    <p className="wz-lead">{reconfigure
      ? 'Walk through the steps to change how the server is set up. Nothing changes until you apply on the last step.'
      : 'This takes about 10 minutes. Each step explains what it is for, and you can come back and change anything later from the admin panel.'}</p>
    {!reconfigure && <div className="card">
      <h3>What you'll need</h3>
      <ul className="wz-list">
        <li><Mail size={16} /> A domain name you own (for example <b>example.com</b>) and access to its DNS settings</li>
        <li><KeyRound size={16} /> Admin access to your single sign-on (Authentik, Keycloak, Authelia...) to create an app</li>
        <li><Router size={16} /> Access to your router or firewall to forward a few ports</li>
        <li><Cloud size={16} /> Optional: a Cloudflare account, which lets Mailflow do the DNS work for you</li>
      </ul>
    </div>}
    {needCode && (
      <form className="card" onSubmit={unlock}>
        <h3>Enter the setup code</h3>
        <p className="muted" style={{ marginTop: 0 }}>It's printed in the container log. Run <code>docker compose logs mailflow</code> (or open the container's log in TrueNAS / Portainer / Unraid) and look for <b>Setup code</b>.</p>
        <div className="row" style={{ maxWidth: 420 }}>
          <input className="input mono" autoFocus placeholder="XXXX-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <button className="btn primary" disabled={busy || code.replace(/[^A-Z0-9]/gi, '').length < 12}>{busy ? <Loader2 size={16} className="spin" /> : <ArrowRight size={16} />}Continue</button>
        </div>
        {err && <p className="wz-err" style={{ marginBottom: 0 }}>{err}</p>}
      </form>
    )}
  </>;
}

function DomainStep() {
  const { v } = useW();
  const host = v.MAIL_HOSTNAME || (v.MAIL_DOMAIN ? `mail.${v.MAIL_DOMAIN}` : 'mail.example.com');
  return <>
    <h1>Your domain</h1>
    <p className="wz-lead">The domain that goes after the @ in everyone's address, and the name of this server.</p>
    <div className="card">
      <div className="form-grid">
        <F k="MAIL_DOMAIN" label="Email domain" placeholder="example.com" hint="Addresses will look like name@this-domain" />
        <F k="MAIL_HOSTNAME" label="Mail server hostname" placeholder={v.MAIL_DOMAIN ? `mail.${v.MAIL_DOMAIN}` : 'mail.example.com'}
          hint="The address mail apps and other mail servers connect to. Leave empty for the suggestion." />
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>Mail for <b>you@{v.MAIL_DOMAIN || 'example.com'}</b> will be delivered to <b>{host}</b>.</p>
    </div>
    <More title="More domains and mailbox limits">
      <div className="form-grid">
        <F k="EXTRA_DOMAINS" label="Extra domains (optional)" placeholder="example.org, example.net" hint="Other domains this server should accept mail for" />
        <F k="DEFAULT_QUOTA_MB" label="Mailbox size limit (MB)" placeholder="10240" hint="0 = unlimited. Can be changed per user." />
        <F k="MAX_MESSAGE_SIZE_MB" label="Largest message (MB)" placeholder="50" hint="Attachments included" />
      </div>
      {v.MAIL_DOMAIN && <p className="muted small">Tip: you can't change <code>MAIL_DOMAIN</code> casually later - existing mailboxes keep their old address.</p>}
    </More>
  </>;
}

function WebStep() {
  const { v, set, setMany, ui, setUi, ports, locked } = useW();
  const domain = v.MAIL_DOMAIN || 'example.com';
  const mailHost = v.MAIL_HOSTNAME || `mail.${domain}`;
  const suggested = `https://webmail.${domain}`;
  const mode = v.WEB_MODE || 'direct';
  const pick = (m) => {
    const patch = { WEB_MODE: m };
    if (m !== 'direct' && !v.WEB_URL) patch.WEB_URL = suggested;
    if (m === 'tunnel' && v.TLS_MODE === 'acme' && v.ACME_CHALLENGE !== 'cloudflare') patch.ACME_CHALLENGE = 'cloudflare';
    setMany(patch);
  };
  const [tunnel, setTunnel] = useState(null);
  const checkToken = async () => {
    const r = await api.post('/api/setup/test/tunnel-token', { token: v.CLOUDFLARE_TUNNEL_TOKEN });
    setTunnel(r);
    if (r.ok && r.token && r.token !== v.CLOUDFLARE_TUNNEL_TOKEN) set('CLOUDFLARE_TUNNEL_TOKEN', r.token);
    return r.ok ? { ok: true, detail: `Tunnel ${r.tunnelId.slice(0, 8)}… found` } : r;
  };
  const webUrl = v.WEB_URL || suggested;
  let webHost = ''; try { webHost = new URL(webUrl).hostname; } catch { /* typing */ }
  const service = ui.tunnelKind === 'builtin' ? `http://localhost:${ports.proxy}` : `http://mailflow:${ports.proxy}`;
  const tunnelNames = [webHost, `mta-sts.${domain}`, `autoconfig.${domain}`, `autodiscover.${domain}`].filter(Boolean);
  return <>
    <h1>How will people open webmail?</h1>
    <p className="wz-lead">This is only about the web pages (webmail and admin). Mail itself always travels on its own ports - you'll set those up in a later step.</p>
    <Choice value={mode} onChange={pick} options={[
      { id: 'direct', icon: Server, title: 'Directly', desc: `This container serves HTTPS itself on port ${ports.https}, with a free Let's Encrypt certificate. Simplest if ports 80/443 are free.` },
      { id: 'tunnel', icon: Cloud, title: 'Cloudflare Tunnel', badge: 'no web ports to open', desc: 'Webmail goes through Cloudflare - nothing to forward for the web, and your IP stays hidden for it.' },
      { id: 'proxy', icon: Network, title: 'My own reverse proxy', desc: 'Traefik, Nginx Proxy Manager, Caddy, SWAG... already uses 80/443 on this host.' },
    ]} disabled={locked.includes('WEB_MODE')} />

    {mode === 'direct' && <div className="card">
      <p style={{ marginTop: 0 }}>Webmail will be at <b>https://{mailHost}{v.PUBLIC_HTTPS_PORT && v.PUBLIC_HTTPS_PORT !== '443' ? `:${v.PUBLIC_HTTPS_PORT}` : ''}</b>.</p>
      <Note>If another container already uses port 80 or 443 on this host, pick <b>Cloudflare Tunnel</b> or <b>My own reverse proxy</b> instead, or change the ports in the Ports step.</Note>
    </div>}

    {mode === 'tunnel' && <>
      <div className="card">
        <h3>Webmail address</h3>
        <div className="form-grid">
          <F k="WEB_URL" label="Webmail address (through the tunnel)" placeholder={suggested}
            hint={`Must be different from ${mailHost}: mail apps and other mail servers need that name to point straight at your IP, which a tunnel can't do.`} />
        </div>
      </div>
      <div className="card">
        <h3>Which cloudflared?</h3>
        <Choice value={ui.tunnelKind} onChange={(k) => setUi({ tunnelKind: k })} options={[
          { id: 'builtin', title: 'Built into Mailflow', badge: 'easiest', desc: 'Paste the tunnel token and Mailflow runs the tunnel itself.' },
          { id: 'own', title: 'My own cloudflared container', desc: `You already run cloudflared. Point it at Mailflow's port ${ports.proxy}.` },
        ]} />
        {ui.tunnelKind === 'builtin' && <>
          <ol className="wz-steps-list">
            <li>In Cloudflare go to <b>Zero Trust → Networks → Tunnels → Create a tunnel</b> (type: Cloudflared), give it a name.</li>
            <li>On the "Install connector" page, copy the command for any system - the long text after <code>--token</code> is the token. Paste it (or the whole command) here.</li>
          </ol>
          <div className="form-grid">
            <F k="CLOUDFLARE_TUNNEL_TOKEN" label="Tunnel token" type="password" placeholder="eyJhIjoi…" wide />
          </div>
          <Test label="Check token" run={checkToken} />
        </>}
      </div>
      <div className="card">
        <h3>Public hostnames for the tunnel</h3>
        <p className="muted" style={{ marginTop: 0 }}>In the tunnel's <b>Public Hostname</b> tab, add each of these with service type <b>HTTP</b> and URL <code>{service.replace(/^http:\/\//, '')}</code>.
          {ui.tunnelKind === 'builtin' && ' Or skip this: if your Cloudflare API token (next step) has the "Cloudflare Tunnel: Edit" permission, Mailflow adds them for you.'}</p>
        <table className="tbl"><thead><tr><th>Hostname</th><th>Service</th><th>What it's for</th></tr></thead><tbody>
          {tunnelNames.map((h, i) => <tr key={h}><td className="mono">{h}</td><td className="mono">{service}</td><td>{['Webmail + admin', 'Security policy for other mail servers (MTA-STS)', 'Automatic setup for Thunderbird & co.', 'Automatic setup for Outlook'][i]}</td></tr>)}
        </tbody></table>
        {ui.tunnelKind === 'own' && <Note>Publish port {ports.proxy} in docker-compose (or put cloudflared on the same Docker network and use <code>http://mailflow:{ports.proxy}</code>).</Note>}
      </div>
      <Note kind="warn">A tunnel only carries the web pages. Receiving and sending mail (ports 25, 465, 587, 993) still needs port forwarding on your router - Cloudflare's free tunnel can't carry mail.</Note>
    </>}

    {mode === 'proxy' && <div className="card">
      <div className="form-grid">
        <F k="WEB_URL" label="Webmail address" placeholder={`https://${mailHost}`} hint="The https:// address your proxy serves webmail on" />
      </div>
      <p>Point your proxy at <code>http://mailflow:{ports.proxy}</code> (same Docker network) or <code>http://&lt;this server's IP&gt;:{ports.proxy}</code>, and publish port {ports.proxy} in docker-compose.</p>
      <Note>Your proxy terminates HTTPS for the web pages. Mail apps still need a certificate on this container - the Certificates step takes care of that.</Note>
    </div>}
  </>;
}

function DnsStep() {
  const { v, set, setMany, ui, setUi, publicIp } = useW();
  const host = v.MAIL_HOSTNAME || `mail.${v.MAIL_DOMAIN || 'example.com'}`;
  const tunnel = v.WEB_MODE === 'tunnel';
  const cfOn = ui.dnsProvider === 'cloudflare';
  return <>
    <h1>DNS and your public IP</h1>
    <p className="wz-lead">Other mail servers find yours through DNS records. If your domain's DNS is on Cloudflare, Mailflow can create and update every record for you, including when your home IP changes.</p>
    <div className="card">
      <div className="row" style={{ gap: 18, flexWrap: 'wrap' }}>
        <div><div className="muted small">Your public IP right now</div><div style={{ fontSize: 20, fontWeight: 600 }}>{publicIp || 'not detected'}</div></div>
        <Test label={`Check ${host}`} run={async () => {
          const r = await api.post('/api/setup/test/dns', { hostname: host });
          return r.ok ? { ok: true, detail: `${host} points to ${r.publicIp}` } : { ok: false, error: r.found.length ? `${host} points to ${r.found.join(', ')}, not ${r.publicIp || 'your IP'}` : `${host} has no A record yet${cfOn ? ' - Mailflow will create it' : ''}` };
        }} />
      </div>
    </div>
    <h3 className="wz-h3">Where is your domain's DNS hosted?</h3>
    <Choice value={ui.dnsProvider} onChange={(p) => { setUi({ dnsProvider: p }); if (p !== 'cloudflare' && v.DDNS_PROVIDER === 'cloudflare') set('DDNS_PROVIDER', 'none'); if (p === 'cloudflare' && v.DDNS_PROVIDER === 'none') set('DDNS_PROVIDER', 'cloudflare'); }} options={[
      { id: 'cloudflare', icon: Cloud, title: 'Cloudflare', badge: 'automatic', desc: 'Mailflow creates the records, keeps your IP updated and gets certificates without opening port 80.' },
      { id: 'other', icon: Globe, title: 'Somewhere else', desc: 'You\'ll copy the records into your DNS provider yourself (the admin panel lists them with live checks).' },
    ]} />
    {tunnel && !cfOn && <Note kind="warn">You chose a Cloudflare Tunnel, so your DNS is on Cloudflare - pick Cloudflare above.</Note>}

    {cfOn && <div className="card">
      <h3>Cloudflare API token</h3>
      <ol className="wz-steps-list">
        <li>Cloudflare dashboard → <b>My Profile → API Tokens → Create Token</b> → "Edit zone DNS" template.</li>
        <li>Zone Resources: <b>Include → Specific zone → {v.MAIL_DOMAIN || 'your domain'}</b>.</li>
        {tunnel && ui.tunnelKind === 'builtin' && <li>Optional, so Mailflow can add the tunnel's hostnames: <b>Add more → Account → Cloudflare Tunnel → Edit</b>.</li>}
      </ol>
      <div className="form-grid"><F k="CLOUDFLARE_API_TOKEN" label="API token" type="password" wide /></div>
      <Test label="Test token" run={() => api.post('/api/setup/test/cloudflare', { token: v.CLOUDFLARE_API_TOKEN, domain: v.MAIL_DOMAIN, tunnelToken: v.CLOUDFLARE_TUNNEL_TOKEN, checkTunnel: tunnel && ui.tunnelKind === 'builtin' })}
        render={(r) => <div className="wz-checks">{(r.checks || [{ name: r.error, ok: false }]).map((c) => <div key={c.name} className={`wz-result ${c.ok ? 'ok' : 'bad'}`}>{c.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}{c.name}{c.detail && c.detail !== 'yes' ? ` - ${c.detail}` : ''}</div>)}</div>} />
      <div className="wz-checkrow">
        <label className="check"><input type="checkbox" checked={on(v.CLOUDFLARE_MANAGE_RECORDS)} onChange={(e) => set('CLOUDFLARE_MANAGE_RECORDS', e.target.checked ? 'true' : 'false')} />Create and update the mail records (MX, SPF, DKIM, DMARC, MTA-STS{tunnel ? ', tunnel hostnames' : ''}) automatically</label>
        <label className="check"><input type="checkbox" checked={v.DDNS_PROVIDER === 'cloudflare'} onChange={(e) => set('DDNS_PROVIDER', e.target.checked ? 'cloudflare' : 'none')} />Keep <b>{host}</b> pointed at my public IP (dynamic DNS)</label>
      </div>
    </div>}

    {!cfOn && <div className="card">
      <h3>Does your public IP change?</h3>
      <Choice value={v.DDNS_PROVIDER === 'url' ? 'url' : ui.ipKind} onChange={(k) => { setUi({ ipKind: k }); setMany({ DDNS_PROVIDER: k === 'url' ? 'url' : 'none' }); }} options={[
        { id: 'static', title: 'It\'s static', desc: 'A VPS, business line or static IP from your ISP.' },
        { id: 'url', title: 'It changes - update a DDNS service', desc: 'No-IP, DuckDNS, Dynu, FreeDNS... Mailflow calls their update URL when your IP changes.' },
        { id: 'external', title: 'It changes - something else updates it', desc: 'Your router or another container already does dynamic DNS.' },
      ]} />
      {v.DDNS_PROVIDER === 'url' && <div className="form-grid" style={{ marginTop: 14 }}>
        <F k="DDNS_UPDATE_URL" label="Update URL" wide placeholder="https://dynupdate.no-ip.com/nic/update?hostname=mail.example.com&myip={ip}"
          hint="Write {ip} where the new IP goes. Examples - DuckDNS: https://www.duckdns.org/update?domains=NAME&token=TOKEN&ip={ip}  ·  No-IP: https://USER:PASS@dynupdate.no-ip.com/nic/update?hostname=HOST&myip={ip}" />
      </div>}
      {ui.ipKind === 'static' && v.DDNS_PROVIDER !== 'url' && <div className="form-grid" style={{ marginTop: 14 }}><F k="PUBLIC_IP" label="Public IP (optional)" placeholder={publicIp || '203.0.113.10'} hint="Leave empty to detect it automatically" /></div>}
      <Note>After setup, <b>Admin → DNS records</b> shows each record to add at your DNS provider, with a live green/red check.</Note>
    </div>}

    <More title="Advanced: DMARC, MTA-STS, IPv6">
      <div className="form-grid">
        <F k="DMARC_POLICY" label="DMARC policy" hint="What receivers should do with mail that fails checks"><Sel k="DMARC_POLICY" options={[['none', 'none - only report'], ['quarantine', 'quarantine - spam folder (recommended)'], ['reject', 'reject - bounce it']]} /></F>
        <F k="MTA_STS_MODE" label="MTA-STS mode" hint="Switch to enforce once everything works"><Sel k="MTA_STS_MODE" options={[['testing', 'testing'], ['enforce', 'enforce'], ['none', 'none']]} /></F>
        <F k="ENABLE_IPV6" label="IPv6"><Sel k="ENABLE_IPV6" options={[['', 'off'], ['true', 'listen on IPv6 too']]} /></F>
      </div>
    </More>
  </>;
}

function CertStep() {
  const { v, setMany, ui } = useW();
  const tunnel = v.WEB_MODE === 'tunnel';
  const cf = ui.dnsProvider === 'cloudflare';
  const host = v.MAIL_HOSTNAME || `mail.${v.MAIL_DOMAIN || 'example.com'}`;
  const choice = v.TLS_MODE === 'acme' ? `acme-${v.ACME_CHALLENGE === 'cloudflare' ? 'dns' : 'http'}` : v.TLS_MODE;
  const pick = (c) => {
    if (c === 'acme-dns') setMany({ TLS_MODE: 'acme', ACME_CHALLENGE: 'cloudflare' });
    else if (c === 'acme-http') setMany({ TLS_MODE: 'acme', ACME_CHALLENGE: 'http' });
    else setMany({ TLS_MODE: c });
  };
  return <>
    <h1>Certificates</h1>
    <p className="wz-lead">Mail apps and other mail servers connect to <b>{host}</b> over TLS, so it needs a trusted certificate. {tunnel ? 'Cloudflare already handles the certificate for webmail; this one is for mail.' : 'The same certificate is used for webmail.'}</p>
    <Choice value={choice} onChange={pick} options={[
      { id: 'acme-dns', icon: Cloud, title: 'Let\'s Encrypt using Cloudflare DNS', badge: cf ? 'recommended' : null, disabled: !cf, desc: cf ? 'No port 80 needed. Renews automatically.' : 'Needs your DNS on Cloudflare (previous step).' },
      { id: 'acme-http', icon: Globe, title: 'Let\'s Encrypt using port 80', badge: !cf && !tunnel ? 'recommended' : null, desc: 'Internet port 80 must reach this container. Renews automatically.' },
      { id: 'manual', icon: Lock, title: 'My own certificate', desc: 'Put fullchain.pem and privkey.pem in data/certs/ (for example from your reverse proxy). Mailflow reloads them when they change.' },
      { id: 'selfsigned', icon: AlertTriangle, title: 'Self-signed (testing only)', desc: 'Mail apps will show warnings and other servers may refuse TLS.' },
    ]} />
    {choice === 'acme-http' && tunnel && <Note kind="warn">With a tunnel you usually don't forward port 80. Use the Cloudflare DNS option unless you really forward internet port 80 to this container.</Note>}
    {v.TLS_MODE === 'acme' && <div className="card">
      <div className="form-grid">
        <F k="ACME_EMAIL" label="Email for Let's Encrypt" placeholder="you@gmail.com" hint="Only used for expiry warnings. Use an address that doesn't depend on this server." />
        <F k="ACME_STAGING" label="Test mode"><Sel k="ACME_STAGING" options={[['', 'off - real certificates'], ['true', 'on - untrusted test certificates (while experimenting)']]} /></F>
      </div>
    </div>}
  </>;
}

function PortsStep() {
  const { v, set, ports, ui, setUi } = useW();
  const mode = v.WEB_MODE || 'direct';
  const httpChallenge = v.TLS_MODE === 'acme' && v.ACME_CHALLENGE !== 'cloudflare';
  const ip = ui.lanIp || '<server IP>';
  const rows = [
    { name: 'Receive mail from other servers', internet: '25', host: ports.smtp, fixed: true, need: true },
    { name: 'Mail apps: sending (SSL/TLS)', internet: v.PUBLIC_SUBMISSIONS_PORT || String(ports.submissions), host: ports.submissions, k: 'PUBLIC_SUBMISSIONS_PORT', need: true },
    { name: 'Mail apps: sending (STARTTLS)', internet: v.PUBLIC_SUBMISSION_PORT || String(ports.submission), host: ports.submission, k: 'PUBLIC_SUBMISSION_PORT', need: true },
    { name: 'Mail apps: reading (IMAP)', internet: v.PUBLIC_IMAPS_PORT || String(ports.imaps), host: ports.imaps, k: 'PUBLIC_IMAPS_PORT', need: true },
    { name: 'Webmail (HTTPS)', internet: v.PUBLIC_HTTPS_PORT || String(ports.https), host: ports.https, k: 'PUBLIC_HTTPS_PORT', need: mode === 'direct' },
    { name: 'Let\'s Encrypt check + http→https', internet: '80', host: ports.http, fixed: true, need: httpChallenge || mode === 'direct', optional: !httpChallenge },
  ].filter((r) => r.need);
  const [want, setWant] = useState({});
  const envLines = [['SMTP_PORT', 'smtp', 25], ['SUBMISSIONS_PORT', 'submissions', 465], ['SUBMISSION_PORT', 'submission', 587], ['IMAPS_PORT', 'imaps', 993], ['HTTP_PORT', 'http', 80], ['HTTPS_PORT', 'https', 443], ['PROXY_HTTP_PORT', 'proxy', 8080]]
    .map(([k, id, def]) => [k, want[id] || ports[id], def]);
  return <>
    <h1>Ports and your router</h1>
    <p className="wz-lead">Forward these ports on your router or firewall to this server. Use TCP for all of them.</p>
    <div className="card">
      <div className="row wrap" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <h3 style={{ margin: 0 }}>Port forwarding</h3>
        <label className="row small muted">This server's LAN IP <input className="input" style={{ width: 150, height: 30 }} placeholder="192.168.1.20" value={ui.lanIp} onChange={(e) => setUi({ lanIp: e.target.value })} /></label>
      </div>
      <table className="tbl wz-ports"><thead><tr><th>What</th><th>Internet port</th><th /><th>Forward to</th></tr></thead><tbody>
        {rows.map((r) => <tr key={r.name}>
          <td>{r.name}{r.optional && <span className="muted small"> (optional)</span>}</td>
          <td>{r.fixed ? <b>{r.internet}</b> : <input className="input" style={{ width: 90, height: 30 }} value={v[r.k] || ''} placeholder={String(r.host)} onChange={(e) => set(r.k, e.target.value.replace(/\D/g, ''))} />}</td>
          <td><ArrowRight size={14} /></td>
          <td className="mono">{ip}:{r.host}</td>
        </tr>)}
      </tbody></table>
      <p className="muted small">The internet port for receiving mail must be <b>25</b> - other mail servers never use anything else. The others can be any free port on your router; mail apps are told the right number automatically.</p>
      {mode === 'tunnel' && <Note kind="ok">Webmail goes through the Cloudflare Tunnel, so no web ports need forwarding{httpChallenge ? ' except 80 for Let\'s Encrypt' : ''}.</Note>}
      {mode === 'proxy' && <Note>Your reverse proxy already handles the web ports. It should forward to this container's port <b>{ports.proxy}</b>.</Note>}
    </div>
    <More title="Ports already taken by other containers on this host?">
      <p style={{ marginTop: 0 }}>The ports this container listens on come from the docker-compose / <code>.env</code> file, because Docker decides them when the container is created. Type the ports you want and copy the result into <code>.env</code> next to <code>docker-compose.yml</code>, then run <code>docker compose up -d</code>.</p>
      <div className="wz-portgrid">
        {[['smtp', 'Receive mail', 25], ['submissions', 'Sending SSL/TLS', 465], ['submission', 'Sending STARTTLS', 587], ['imaps', 'IMAP', 993], ['http', 'HTTP', 80], ['https', 'HTTPS', 443], ['proxy', 'Tunnel / proxy', 8080]].map(([id, label]) => (
          <label key={id} className="field"><span>{label}</span><input className="input" value={want[id] ?? ports[id]} onChange={(e) => setWant({ ...want, [id]: e.target.value.replace(/\D/g, '') })} /></label>
        ))}
      </div>
      <CopyBox label=".env" text={envLines.map(([k, p, def]) => `${String(p) === String(def) ? '#' : ''}${k}=${p}`).join('\n')} />
      <p className="muted small">TrueNAS / Portainer / Unraid: set the same number on <b>both sides</b> of the port mapping and add the variable to the container's environment. Your router then forwards e.g. internet 25 → this server's port {want.smtp || ports.smtp}. Other mail servers still reach you on 25.</p>
    </More>
  </>;
}

function SsoStep() {
  const { v, ui, setUi } = useW();
  const domain = v.MAIL_DOMAIN || 'example.com';
  const host = v.MAIL_HOSTNAME || `mail.${domain}`;
  const base = (v.WEB_MODE && v.WEB_MODE !== 'direct' && v.WEB_URL ? v.WEB_URL : `https://${host}${v.WEB_MODE === 'direct' && v.PUBLIC_HTTPS_PORT && v.PUBLIC_HTTPS_PORT !== '443' ? `:${v.PUBLIC_HTTPS_PORT}` : ''}`).replace(/\/$/, '');
  const help = SSO_HELP[ui.ssoProvider];
  return <>
    <h1>Sign-in with your SSO</h1>
    <p className="wz-lead">Everyone signs in to webmail with your single sign-on, and gets a mailbox the first time they do. Create an app (OpenID Connect client) in your identity provider:</p>
    <div className="card">
      <CopyBox label="Redirect URI" text={`${base}/auth/callback`} />
      <CopyBox label="Sign-out redirect URI (optional)" text={`${base}/`} />
      <div className="wz-tabs">
        {Object.entries(SSO_HELP).map(([id, h]) => <button key={id} type="button" className={ui.ssoProvider === id ? 'on' : ''} onClick={() => setUi({ ssoProvider: id })}>{h.name}</button>)}
      </div>
      <ol className="wz-steps-list">{help.steps.map((s) => <li key={s}>{s}</li>)}</ol>
    </div>
    <div className="card">
      <div className="form-grid">
        <F k="OIDC_ISSUER" label="Issuer URL" placeholder={help.issuer} />
        <F k="OIDC_CLIENT_ID" label="Client ID" placeholder="mailflow" />
        <F k="OIDC_CLIENT_SECRET" label="Client secret" type="password" />
      </div>
      <Test label="Test connection" run={async () => {
        const r = await api.post('/api/setup/test/oidc', { issuer: v.OIDC_ISSUER });
        return r.ok ? { ok: true, detail: `Found ${r.issuer}${r.scopes.length && !r.scopes.includes('groups') ? ' (no "groups" scope advertised - group options may not work)' : ''}` } : r;
      }} />
    </div>
    <div className="card">
      <h3>Who gets a mailbox, and who is admin?</h3>
      <div className="form-grid">
        <F k="OIDC_ADMIN_GROUP" label="Admin group (optional)" placeholder="mail-admins" hint="Members can open the admin panel" />
        <F k="ADMIN_USERS" label="Admin usernames (optional)" placeholder="jayden" hint="Comma separated. If both are empty, the first person to sign in becomes admin." />
        <F k="OIDC_ALLOWED_GROUP" label="Allowed group (optional)" placeholder="mail-users" hint="Empty = everyone in your SSO gets a mailbox" />
        <F k="MAILBOX_NAMING" label="Mailbox addresses" hint={`username: SSO user "sam" gets sam@${domain}. email: use the SSO email if it's already on ${domain}.`}>
          <Sel k="MAILBOX_NAMING" options={[['username', `username@${domain}`], ['email', 'the SSO email address']]} />
        </F>
      </div>
      <More title="Advanced: scopes, claims and LDAP directory sync">
        <div className="form-grid">
          <F k="OIDC_SCOPES" label="Scopes" placeholder="openid profile email groups" />
          <F k="OIDC_USERNAME_CLAIM" label="Username claim" placeholder="preferred_username" />
        </div>
        <p className="muted small">LDAP sync creates mailboxes for everyone in your directory before they first sign in (so mail to them isn't rejected). Works with Authentik's LDAP outpost, lldap, FreeIPA, Active Directory.</p>
        <div className="form-grid">
          <F k="LDAP_URL" label="LDAP URL" placeholder="ldap://lldap:3890" />
          <F k="LDAP_BASE_DN" label="Users base DN" placeholder="ou=people,dc=example,dc=com" />
          <F k="LDAP_BIND_DN" label="Bind DN" placeholder="uid=admin,ou=people,dc=example,dc=com" />
          <F k="LDAP_BIND_PASSWORD" label="Bind password" type="password" />
          <F k="LDAP_USER_FILTER" label="User filter" placeholder="(objectClass=person)" />
        </div>
      </More>
    </div>
  </>;
}

function SendStep() {
  const { v, setMany, ui, setUi } = useW();
  const preset = RELAYS.find((r) => r.id === ui.relayPreset) || RELAYS[RELAYS.length - 1];
  const usePreset = (id) => {
    const p = RELAYS.find((r) => r.id === id);
    setUi({ relayPreset: id });
    if (p.host) setMany({ RELAY_HOST: p.host, RELAY_PORT: p.port, RELAY_SPF_INCLUDE: p.spf });
  };
  // The highlighted provider's server is filled in from the start, not just after a click.
  useEffect(() => {
    if (ui.sendMode === 'relay' && !v.RELAY_HOST && preset.host) setMany({ RELAY_HOST: preset.host, RELAY_PORT: preset.port, RELAY_SPF_INCLUDE: preset.spf });
  }, [ui.sendMode]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>
    <h1>Sending mail</h1>
    <p className="wz-lead">To land in inboxes (not spam) at Gmail, Outlook and Yahoo, the server sending your mail needs a good reputation. Home internet IPs almost never have one, however well the server is set up.</p>
    <Choice value={ui.sendMode} onChange={(m) => { setUi({ sendMode: m }); if (m === 'direct') setMany({ RELAY_HOST: '', RELAY_USER: '', RELAY_SPF_INCLUDE: '' }); }} options={[
      { id: 'relay', icon: Send, title: 'Through a relay service', badge: 'recommended at home', desc: 'Mail leaves through a provider with a clean IP. You still receive directly, and mail is still signed with your own domain.' },
      { id: 'direct', icon: Server, title: 'Directly from this server', desc: 'Fine on a VPS or business line with a static IP and reverse DNS (PTR) set to your mail hostname.' },
    ]} />
    {ui.sendMode === 'direct' && <div className="card">
      <p style={{ marginTop: 0 }}>Many ISPs block outgoing port 25 on home connections. Check yours:</p>
      <Test label="Test outgoing port 25" run={async () => { const r = await api.post('/api/setup/test/port25'); return r.ok ? { ok: true, detail: 'Port 25 is open - Gmail answered' } : { ok: false, error: `${r.detail}. Use a relay.` }; }} />
      <Note>Also ask your ISP to set the <b>reverse DNS (PTR)</b> of your IP to <b>{v.MAIL_HOSTNAME || `mail.${v.MAIL_DOMAIN || 'example.com'}`}</b>. Without it, big providers will put your mail in spam.</Note>
    </div>}
    {ui.sendMode === 'relay' && <div className="card">
      <div className="wz-tabs">{RELAYS.map((r) => <button key={r.id} type="button" className={ui.relayPreset === r.id ? 'on' : ''} onClick={() => usePreset(r.id)}>{r.name}</button>)}</div>
      {preset.note && <p className="muted small">{preset.note}. Sign up, verify your domain in their dashboard, and create SMTP credentials.</p>}
      <div className="form-grid">
        <F k="RELAY_HOST" label="Relay server" placeholder="mail.smtp2go.com" />
        <F k="RELAY_PORT" label="Port" placeholder="587" hint="587 (STARTTLS) or 465 (SSL)" />
        <F k="RELAY_USER" label="Username" />
        <F k="RELAY_PASSWORD" label="Password" type="password" />
        <F k="RELAY_SPF_INCLUDE" label="SPF include" placeholder="spf.smtp2go.com" hint="From the relay's docs. Added to your SPF record." />
      </div>
      <Test label="Test login" run={async () => { const r = await api.post('/api/setup/test/relay', { host: v.RELAY_HOST, port: v.RELAY_PORT, user: v.RELAY_USER, password: v.RELAY_PASSWORD }); return r.ok ? { ok: true, detail: 'Logged in to the relay' } : r; }} />
    </div>}
  </>;
}

function Review({ goto }) {
  const { v, ui, locked } = useW();
  const domain = v.MAIL_DOMAIN || '—';
  const host = v.MAIL_HOSTNAME || `mail.${domain}`;
  const tls = v.TLS_MODE === 'acme' ? `Let's Encrypt (${v.ACME_CHALLENGE === 'cloudflare' ? 'Cloudflare DNS' : 'port 80'})${on(v.ACME_STAGING) ? ', test mode' : ''}` : { manual: 'Your own certificate', selfsigned: 'Self-signed (testing)' }[v.TLS_MODE];
  const groups = [
    ['domain', 'Domain', [['Email domain', domain], ['Mail hostname', host], ['Extra domains', v.EXTRA_DOMAINS || 'none']]],
    ['web', 'Webmail', [['Access', { direct: 'Directly (HTTPS on this container)', tunnel: `Cloudflare Tunnel (${ui.tunnelKind === 'builtin' ? 'built in' : 'own cloudflared'})`, proxy: 'Your reverse proxy' }[v.WEB_MODE || 'direct']], ['Address', v.WEB_MODE && v.WEB_MODE !== 'direct' ? v.WEB_URL : `https://${host}`]]],
    ['dns', 'DNS', [['DNS provider', ui.dnsProvider === 'cloudflare' ? `Cloudflare${on(v.CLOUDFLARE_MANAGE_RECORDS) ? ', records managed automatically' : ''}` : 'Manual'], ['Dynamic DNS', { none: 'off', cloudflare: 'Cloudflare', url: 'update URL' }[v.DDNS_PROVIDER || 'none']]]],
    ['cert', 'Certificate', [['Type', tls]]],
    ['sso', 'Sign-in', [['Issuer', v.OIDC_ISSUER || '—'], ['Client ID', v.OIDC_CLIENT_ID || '—'], ['Admins', [v.OIDC_ADMIN_GROUP && `group ${v.OIDC_ADMIN_GROUP}`, v.ADMIN_USERS].filter(Boolean).join(', ') || 'first person to sign in']]],
    ['send', 'Sending', [['Outgoing mail', v.RELAY_HOST ? `via ${v.RELAY_HOST}:${v.RELAY_PORT || 587}` : 'directly']]],
  ];
  return <>
    <h1>Review and apply</h1>
    <p className="wz-lead">Check everything below. Applying saves the settings to <code>data/config/settings.json</code> and restarts the mail services (about 20 seconds).</p>
    {groups.map(([step, title, rows]) => (
      <div className="card wz-review" key={step}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h3>{title}</h3><button type="button" className="btn sm ghost" onClick={() => goto(step)}>Edit</button></div>
        <dl className="kv">{rows.map(([k, val]) => <React.Fragment key={k}><dt>{k}</dt><dd>{val}</dd></React.Fragment>)}</dl>
      </div>
    ))}
    {locked.length > 0 && <Note>These are set in your <code>.env</code> / container environment and can only be changed there: {locked.join(', ')}.</Note>}
  </>;
}

function Applying({ state, webUrl, reconfigure }) {
  if (state.phase === 'error') return <>
    <h1>The settings could not be applied</h1>
    <p className="wz-lead">The server is still running with the previous settings.</p>
    <pre className="wz-log">{state.detail}</pre>
  </>;
  if (state.phase !== 'done') return <div className="wz-center">
    <Loader2 size={40} className="spin" />
    <h2>Applying settings and restarting…</h2>
    <p className="muted">{state.detail || 'This takes about 20 seconds.'}</p>
  </div>;
  return <>
    <div className="wz-center"><CheckCircle2 size={48} color="var(--ok)" /><h1 style={{ marginBottom: 4 }}>Your mail server is configured</h1></div>
    <div className="card">
      <h3>What happens now</h3>
      <ul className="wz-list">
        <li><Cloud size={16} /> If Mailflow manages your Cloudflare DNS, the records and tunnel routes are created within a minute.</li>
        <li><Lock size={16} /> The certificate is requested automatically once {state.host} points at your IP (usually 1-2 minutes).</li>
        <li><KeyRound size={16} /> Sign in with SSO. {reconfigure ? '' : 'The first admin then sees a go-live checklist (DNS, certificate, test email).'}</li>
      </ul>
      <a className="btn primary" style={{ textDecoration: 'none' }} href={`${webUrl}/`}>Open webmail at {webUrl.replace(/^https?:\/\//, '')} <ArrowRight size={16} /></a>
      <p className="muted small">If that address doesn't open yet (DNS still updating), wait a minute and try again.</p>
    </div>
  </>;
}

// ---------------------------------------------------------------------------------------------
// Wizard shell
// ---------------------------------------------------------------------------------------------
export default function SetupWizard({ reconfigure = false, onExit }) {
  const [cfg, setCfg] = useState(null);
  const [v, setV] = useState({});
  const [ui, setUiState] = useState({ tunnelKind: 'builtin', dnsProvider: 'other', ipKind: 'static', sendMode: 'relay', relayPreset: 'smtp2go', ssoProvider: 'authentik', lanIp: /^\d+\.\d+\.\d+\.\d+$/.test(window.location.hostname) ? window.location.hostname : '' });
  const [step, setStep] = useState(0);
  const [needCode, setNeedCode] = useState(!reconfigure && !hasSetupCode());
  const [errors, setErrors] = useState({});
  const [msg, setMsg] = useState('');
  const [apply, setApply] = useState(null);

  const load = useCallback(async () => {
    try {
      const c = await api.get('/api/setup/config');
      setCfg(c);
      const vals = { ...DEFAULTS };
      for (const [k, val] of Object.entries(c.values)) if (val) vals[k] = val;
      if (c.secretsSet.CLOUDFLARE_API_TOKEN && !c.values.ACME_CHALLENGE) vals.ACME_CHALLENGE = 'cloudflare';
      setV(vals);
      setUiState((u) => ({
        ...u,
        tunnelKind: c.secretsSet.CLOUDFLARE_TUNNEL_TOKEN || !c.values.WEB_MODE ? 'builtin' : vals.WEB_MODE === 'tunnel' ? 'own' : 'builtin',
        dnsProvider: c.secretsSet.CLOUDFLARE_API_TOKEN || vals.DDNS_PROVIDER === 'cloudflare' || vals.WEB_MODE === 'tunnel' ? 'cloudflare' : 'other',
        ipKind: vals.PUBLIC_IP ? 'static' : vals.DDNS_PROVIDER === 'url' ? 'url' : c.setupMode ? 'static' : 'external',
        sendMode: vals.RELAY_HOST || c.setupMode ? 'relay' : 'direct',
        relayPreset: (RELAYS.find((r) => r.host && r.host === vals.RELAY_HOST) || (vals.RELAY_HOST ? RELAYS[RELAYS.length - 1] : RELAYS[0])).id,
      }));
      setNeedCode(false);
    } catch (e) {
      if (e.data?.needCode) { setSetupCode(''); setNeedCode(true); } else setMsg(e.message);
    }
  }, []);
  useEffect(() => { if (!needCode) load(); }, [needCode, load]);

  const set = useCallback((k, val) => { setV((o) => ({ ...o, [k]: val })); setErrors((e) => ({ ...e, [k]: undefined })); }, []);
  const setMany = useCallback((patch) => setV((o) => ({ ...o, ...patch })), []);
  const setUi = useCallback((patch) => setUiState((u) => ({ ...u, ...patch })), []);
  const ctx = useMemo(() => ({ v, set, setMany, ui, setUi, errors, locked: cfg?.locked || [], secretsSet: cfg?.secretsSet || {}, ports: cfg?.ports || {}, publicIp: cfg?.publicIp }), [v, set, setMany, ui, setUi, errors, cfg]);

  // Minimal checks before moving on (the server validates everything again on apply).
  const stepProblems = (id) => {
    const e = {};
    if (id === 'domain' && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v.MAIL_DOMAIN || '')) e.MAIL_DOMAIN = 'Enter a domain like example.com';
    if (id === 'web' && v.WEB_MODE !== 'direct') {
      if (!/^https:\/\/[^/]+\/?$/.test(v.WEB_URL || '')) e.WEB_URL = 'Enter an address like https://webmail.example.com';
      if (v.WEB_MODE === 'tunnel' && ui.tunnelKind === 'builtin' && !v.CLOUDFLARE_TUNNEL_TOKEN && !cfg?.secretsSet.CLOUDFLARE_TUNNEL_TOKEN) e.CLOUDFLARE_TUNNEL_TOKEN = 'Paste the tunnel token';
    }
    if (id === 'dns' && ui.dnsProvider === 'cloudflare' && !v.CLOUDFLARE_API_TOKEN && !cfg?.secretsSet.CLOUDFLARE_API_TOKEN && !ctx.locked.includes('CLOUDFLARE_API_TOKEN')) e.CLOUDFLARE_API_TOKEN = 'Paste an API token, or choose "Somewhere else"';
    if (id === 'cert' && v.TLS_MODE === 'acme' && !/@/.test(v.ACME_EMAIL || '')) e.ACME_EMAIL = 'Enter an email address';
    if (id === 'sso') {
      if (!/^https?:\/\//.test(v.OIDC_ISSUER || '')) e.OIDC_ISSUER = 'Enter the issuer URL';
      if (!v.OIDC_CLIENT_ID) e.OIDC_CLIENT_ID = 'Enter the client ID';
    }
    if (id === 'send' && ui.sendMode === 'relay' && !v.RELAY_HOST) e.RELAY_HOST = 'Enter the relay server, or choose "Directly"';
    for (const k of Object.keys(e)) if (ctx.locked.includes(k)) delete e[k];
    return e;
  };
  const goto = (id) => setStep(STEPS.findIndex((s) => s.id === id));
  const next = () => {
    const e = stepProblems(STEPS[step].id);
    setErrors(e);
    if (Object.keys(e).length) return;
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
    document.querySelector('.wz-main')?.scrollTo(0, 0);
  };
  const back = () => { setStep((s) => Math.max(s - 1, 0)); document.querySelector('.wz-main')?.scrollTo(0, 0); };

  const webUrl = (v.WEB_MODE && v.WEB_MODE !== 'direct' && v.WEB_URL ? v.WEB_URL : `https://${v.MAIL_HOSTNAME || `mail.${v.MAIL_DOMAIN}`}${v.WEB_MODE === 'direct' && v.PUBLIC_HTTPS_PORT && v.PUBLIC_HTTPS_PORT !== '443' ? `:${v.PUBLIC_HTTPS_PORT}` : ''}`).replace(/\/$/, '');

  const doApply = async () => {
    setMsg('');
    const values = { ...v, TUNNEL_KIND: ui.tunnelKind };
    if (ui.dnsProvider !== 'cloudflare') { values.CLOUDFLARE_MANAGE_RECORDS = ''; if (values.ACME_CHALLENGE === 'cloudflare') values.ACME_CHALLENGE = 'http'; }
    if (ui.sendMode === 'direct') Object.assign(values, { RELAY_HOST: '', RELAY_USER: '', RELAY_PASSWORD: '', RELAY_PASSWORD__clear: true, RELAY_SPF_INCLUDE: '' });
    if (ui.dnsProvider === 'other' && ui.ipKind !== 'static') values.PUBLIC_IP = '';
    if (!values.MAIL_HOSTNAME) values.MAIL_HOSTNAME = `mail.${values.MAIL_DOMAIN}`;
    let before;
    try {
      before = (await api.get('/api/setup/status')).startedAt;
      await api.post('/api/setup/apply', { values });
    } catch (e) {
      if (e.data?.fields) {
        setErrors(e.data.fields);
        const first = Object.keys(e.data.fields)[0];
        if (FIELD_STEP[first]) goto(FIELD_STEP[first]);
      }
      setMsg(e.message);
      return;
    }
    setApply({ phase: 'waiting', host: values.MAIL_HOSTNAME });
    const started = Date.now();
    const poll = async () => {
      try {
        const s = await api.get('/api/setup/status');
        if (s.lastApply?.startsWith('error')) return setApply({ phase: 'error', detail: s.lastApply.replace(/^error\n?/, '') });
        if (s.startedAt !== before && !s.applying) return setApply({ phase: 'done', host: values.MAIL_HOSTNAME });
        setApply((a) => ({ ...a, detail: s.applying ? 'Writing the configuration…' : 'Restarting the mail services…' }));
      } catch { setApply((a) => ({ ...a, detail: 'Restarting the mail services…' })); }
      if (Date.now() - started > 120000) return setApply({ phase: 'error', detail: 'The server did not come back within 2 minutes. Check the container log.' });
      setTimeout(poll, 2000);
    };
    setTimeout(poll, 2500);
  };

  const id = STEPS[step].id;
  const body = !cfg && !needCode ? <div className="wz-center"><Loader2 size={32} className="spin" />{msg && <p className="wz-err">{msg}</p>}</div>
    : apply ? <Applying state={apply} webUrl={webUrl} reconfigure={reconfigure} />
      : id === 'welcome' ? <Welcome needCode={needCode} reconfigure={reconfigure} onUnlocked={() => setNeedCode(false)} />
        : id === 'domain' ? <DomainStep /> : id === 'web' ? <WebStep /> : id === 'dns' ? <DnsStep /> : id === 'cert' ? <CertStep />
          : id === 'ports' ? <PortsStep /> : id === 'sso' ? <SsoStep /> : id === 'send' ? <SendStep /> : <Review goto={goto} />;

  return (
    <Ctx.Provider value={ctx}>
      <div className="wz">
        <aside className="wz-rail">
          <div className="wz-brand"><img src="/favicon.svg" alt="" /><span>Mailflow setup</span></div>
          <ol>
            {STEPS.map((s, i) => {
              const Icon = s.icon;
              const reachable = !needCode && cfg && !apply && i <= step + (reconfigure ? STEPS.length : 0);
              return (
                <li key={s.id} className={`${i === step ? 'on' : ''} ${i < step ? 'done' : ''}`}>
                  <button type="button" disabled={!reachable} onClick={() => setStep(i)}>
                    <span className="wz-num">{i < step ? <Check size={14} /> : <Icon size={14} />}</span>{s.title}
                  </button>
                </li>
              );
            })}
          </ol>
          {reconfigure && <button type="button" className="btn ghost sm" style={{ marginTop: 'auto' }} onClick={onExit}><ArrowLeft size={14} /> Back to admin</button>}
        </aside>
        <main className="wz-main">
          <div className="wz-progress"><div style={{ width: `${((apply ? STEPS.length : step) / (STEPS.length - 1)) * 100}%` }} /></div>
          <div className="wz-body">
            {body}
            {msg && cfg && !apply && <div className="wz-note bad"><XCircle size={18} /><div>{msg}</div></div>}
          </div>
          {!apply && cfg && !needCode && (
            <footer className="wz-foot">
              <button type="button" className="btn" onClick={back} disabled={step === 0}><ArrowLeft size={16} /> Back</button>
              <span className="muted small">Step {step + 1} of {STEPS.length}</span>
              {id === 'review'
                ? <button type="button" className="btn primary" onClick={doApply}><Rocket size={16} /> Apply settings</button>
                : <button type="button" className="btn primary" onClick={next}>{step === 0 ? 'Start' : 'Next'} <ArrowRight size={16} /></button>}
            </footer>
          )}
          {apply?.phase === 'error' && <footer className="wz-foot"><button type="button" className="btn" onClick={() => setApply(null)}><ArrowLeft size={16} /> Back to the settings</button></footer>}
        </main>
      </div>
    </Ctx.Provider>
  );
}
