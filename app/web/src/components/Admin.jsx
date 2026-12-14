import React, { useCallback, useEffect, useState } from 'react';
import { LayoutDashboard, Users, AtSign, Globe, Send, Inbox, RefreshCw, Plus, Trash2, Pencil, CheckCircle2, XCircle, AlertTriangle, Cloud, Lock, Wand2, CircleDashed, Settings2 } from 'lucide-react';
import { api } from '../api.js';
import { useApp, Dialog, Switch, Copyable, Spinner } from './ui.jsx';
import { formatSize } from '../util.js';

const TABS = [['overview', 'Overview', LayoutDashboard], ['setup', 'Setup', Wand2], ['users', 'Users', Users], ['aliases', 'Aliases & groups', AtSign], ['dns', 'DNS records', Globe], ['deliverability', 'Deliverability', Send], ['queue', 'Mail queue', Inbox]];

export default function Admin({ tab }) {
  const { navigate } = useApp();
  return (
    <div className="page">
      <nav className="page-nav">
        <h2>Admin</h2>
        {TABS.map(([id, label, Icon]) => <a key={id} href={`#/admin/${id}`} className={tab === id ? 'active' : ''} onClick={(e) => { e.preventDefault(); navigate({ view: 'admin', tab: id }); }}><Icon size={16} />{label}</a>)}
      </nav>
      <div className="page-body">
        {tab === 'overview' && <Overview />}
        {tab === 'setup' && <SetupTab />}
        {tab === 'users' && <UsersTab />}
        {tab === 'aliases' && <Aliases />}
        {tab === 'dns' && <Dns />}
        {tab === 'deliverability' && <Deliverability />}
        {tab === 'queue' && <Queue />}
      </div>
    </div>
  );
}

function useLoad(url) {
  const { toast } = useApp();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { setBusy(true); try { setData(await api.get(url)); } catch (e) { toast(e.message, { kind: 'error' }); } setBusy(false); }, [url, toast]);
  useEffect(() => { load(); }, [load]);
  return [data, load, busy];
}

const Dot = ({ ok }) => <span className={`status-dot ${ok === true ? 'ok' : ok === false ? 'bad' : 'unk'}`} />;
const ago = (t) => (t ? new Date(t).toLocaleString() : 'never');

function Overview() {
  const [d, load, busy] = useLoad('/api/admin/overview');
  const { toast, navigate } = useApp();
  if (!d) return <Spinner />;
  const cert = d.tls.cert;
  const days = cert?.notAfter ? Math.round((cert.notAfter - Date.now()) / 86400e3) : null;
  const runDdns = async () => { try { await api.post('/api/admin/ddns/run'); load(); toast('Checked public IP'); } catch (e) { toast(e.message, { kind: 'error' }); } };
  const renew = async () => { toast('Requesting certificate - this can take a minute…'); try { await api.post('/api/admin/cert/renew'); load(); } catch (e) { toast(e.message, { kind: 'error' }); } };
  return <>
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <div><h2>Overview</h2><p className="lead">{d.hostname} · {d.domains.join(', ')}</p></div>
      <button className="btn" onClick={load} disabled={busy}><RefreshCw size={16} /> Refresh</button>
    </div>
    {d.problems.length > 0 && <div className="card" style={{ borderColor: 'var(--warn)' }}>{d.problems.map((p) => <div key={p} className="row"><AlertTriangle size={16} color="var(--warn)" /> {p}</div>)}</div>}
    <div className="stat-grid">
      <div className="stat"><div className="l">Mailboxes</div><div className="v">{d.users.active ?? 0}<span className="muted small"> / {d.users.n}</span></div></div>
      <div className="stat"><div className="l">Mail queue</div><div className="v">{d.queue.count ?? '?'}</div><div className="muted small">{d.queue.deferred ? `${d.queue.deferred} deferred` : 'nothing stuck'}</div></div>
      <div className="stat"><div className="l">Public IP</div><div className="v" style={{ fontSize: 17 }}>{d.ddns.ip || 'unknown'}</div><div className="muted small">DDNS: {d.ddns.provider}</div></div>
      <div className="stat"><div className="l">Certificate</div><div className="v" style={{ fontSize: 17 }}>{cert?.selfSigned ? 'Self-signed' : days !== null ? `${days} days left` : 'none'}</div><div className="muted small">{d.tls.mode}</div></div>
    </div>
    <div className="card">
      <h3>Services</h3>
      <div className="form-grid">{Object.entries(d.services).map(([k, v]) => <div key={k} className="row"><Dot ok={v} /> {k}</div>)}</div>
    </div>
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}><h3>Dynamic DNS & public IP</h3><button className="btn sm" onClick={runDdns}>Check now</button></div>
      <dl className="kv">
        <dt>Provider</dt><dd>{d.ddns.provider === 'none' ? 'none (IP is only monitored)' : d.ddns.provider}</dd>
        <dt>Current IP</dt><dd>{d.ddns.ip || '—'}{d.ddns.ip6 ? ` / ${d.ddns.ip6}` : ''}</dd>
        <dt>Last check</dt><dd>{ago(d.ddns.lastCheck)}</dd>
        <dt>Last IP change</dt><dd>{ago(d.ddns.lastChange)}</dd>
        {d.ddns.lastError && <><dt>Error</dt><dd style={{ color: 'var(--danger)' }}>{d.ddns.lastError}</dd></>}
      </dl>
    </div>
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}><h3>TLS certificate</h3>{d.tls.mode === 'acme' && <button className="btn sm" onClick={renew}><Lock size={14} /> Renew now</button>}</div>
      <dl className="kv">
        <dt>Mode</dt><dd>{d.tls.mode}{d.tls.mode === 'acme' ? ` (Let's Encrypt, ${d.tls.challenge} challenge)` : ''}</dd>
        <dt>Names</dt><dd>{cert?.names?.join(', ') || '—'}</dd>
        <dt>Issuer</dt><dd>{cert?.issuer || '—'}</dd>
        <dt>Expires</dt><dd>{cert?.notAfter ? new Date(cert.notAfter).toLocaleDateString() : '—'}</dd>
        {d.tls.acme?.lastError && <><dt>Last error</dt><dd style={{ color: 'var(--danger)' }}>{d.tls.acme.lastError}</dd></>}
      </dl>
    </div>
    <div className="card">
      <h3>Sign-in & directory</h3>
      <dl className="kv">
        <dt>SSO issuer</dt><dd className="row"><Dot ok={d.sso.ready ? true : d.sso.error ? false : undefined} /> {d.sso.issuer || 'not configured'}</dd>
        {d.sso.error && <><dt>SSO error</dt><dd style={{ color: 'var(--danger)' }}>{d.sso.error}</dd></>}
        <dt>Admin group</dt><dd>{d.sso.adminGroup || '—'}</dd>
        <dt>Allowed group</dt><dd>{d.sso.allowedGroup || 'everyone in the SSO'}</dd>
        <dt>LDAP sync</dt><dd>{d.ldap ? `${d.ldap.url} - last: ${d.ldap.last ? `${ago(d.ldap.last.at)} (${d.ldap.last.found} found)` : 'never'}` : 'off (mailboxes are created on first login)'}</dd>
        <dt>Outbound relay</dt><dd>{d.relay ? `${d.relay.host}:${d.relay.port}` : <span>none - sending directly <a href="#/admin/deliverability" onClick={(e) => { e.preventDefault(); navigate({ view: 'admin', tab: 'deliverability' }); }}>(check deliverability)</a></span>}</dd>
      </dl>
    </div>
  </>;
}

function SetupTab() {
  const [d, load, busy] = useLoad('/api/setup/checklist');
  const { toast, navigate } = useApp();
  const [routes, setRoutes] = useState(null);
  const go = (tab) => navigate({ view: 'admin', tab });
  const addRoutes = async () => {
    try { setRoutes(await api.post('/api/setup/tunnel/routes')); toast('Tunnel hostnames added'); load(); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const finish = async () => { await api.post('/api/setup/finish'); toast('Nice - your mail server is live'); load(); };
  const actionFor = (i) => {
    if (i.action === 'dns') return <button className="btn sm" onClick={() => go('dns')}>DNS records</button>;
    if (i.action === 'deliverability') return <button className="btn sm" onClick={() => go('deliverability')}>{i.id === 'test' ? 'Send test' : 'Details'}</button>;
    if (i.action === 'cert') return <button className="btn sm" onClick={() => go('overview')}>Certificate</button>;
    if (i.action === 'tunnelRoutes' && i.canAutomate) return <button className="btn sm" onClick={addRoutes}>Add automatically</button>;
    return null;
  };
  const Icon = ({ ok }) => (ok === true ? <CheckCircle2 size={22} color="var(--ok)" /> : ok === false ? <XCircle size={22} color="var(--danger)" /> : <CircleDashed size={22} color="var(--faint)" />);
  return <>
    <div className="row wrap" style={{ justifyContent: 'space-between' }}>
      <div><h2>Setup</h2><p className="lead" style={{ marginBottom: 14 }}>A go-live checklist for your server. Green means done; grey means worth a look.</p></div>
      <div className="row">
        <button className="btn" onClick={load} disabled={busy}><RefreshCw size={16} /> Re-check</button>
        <a className="btn" href="#/setup" style={{ textDecoration: 'none', color: 'inherit' }}><Settings2 size={16} /> Change server settings</a>
      </div>
    </div>
    {!d ? <Spinner /> : <div className="card">
      {d.items.map((i) => (
        <div key={i.id} className="checklist-item">
          <span className="ci-icon"><Icon ok={i.ok} /></span>
          <div className="ci-body">
            <div className="ci-title">{i.title}</div>
            <div className="ci-detail">{i.detail}</div>
            {i.id === 'tunnelRoutes' && <table className="tbl" style={{ marginTop: 8 }}><tbody>{i.hostnames.map((h) => <tr key={h}><td className="mono">{h}</td><td className="mono">{i.service}</td></tr>)}</tbody></table>}
            {i.id === 'tunnelRoutes' && routes && <div className="muted small" style={{ marginTop: 6 }}>Routes saved ({routes.kept} existing route{routes.kept === 1 ? '' : 's'} kept). DNS: {routes.dns.map((x) => `${x.name} ${x.result}`).join(', ')}</div>}
          </div>
          {actionFor(i)}
        </div>
      ))}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
        {d.finished ? <span className="muted small">Marked as finished. Everything stays available here.</span> : <button className="btn primary" onClick={finish}>Mark setup as finished</button>}
      </div>
    </div>}
  </>;
}

function UsersTab() {
  const [d, load] = useLoad('/api/admin/users');
  const { toast, confirm, me } = useApp();
  const [edit, setEdit] = useState(null);
  const [q, setQ] = useState('');
  const save = async () => {
    try {
      if (edit.id) await api.patch(`/api/admin/users/${edit.id}`, { name: edit.name, isAdmin: edit.isAdmin, enabled: edit.enabled, quotaMb: edit.quotaMb });
      else await api.post('/api/admin/users', edit);
      setEdit(null); load(); toast('Saved');
    } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const remove = async (u) => {
    if (!await confirm(`Remove ${u.email}? Their mail stays on disk unless you also choose to delete it.`, { danger: true, confirmText: 'Remove user' })) return;
    const purge = await confirm(`Also permanently delete all of ${u.email}'s mail?`, { danger: true, confirmText: 'Delete mail too', title: 'Delete mail?' });
    try { await api.del(`/api/admin/users/${u.id}${purge ? '?purge=1' : ''}`); load(); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const syncLdap = async () => { try { const r = await api.post('/api/admin/ldap-sync'); toast(r.error || `LDAP: ${r.found} found, ${r.created} new, ${r.disabled} disabled`); load(); } catch (e) { toast(e.message, { kind: 'error' }); } };
  const rows = (d?.items || []).filter((u) => `${u.email} ${u.name}`.toLowerCase().includes(q.toLowerCase()));
  return <>
    <div className="row wrap" style={{ justifyContent: 'space-between' }}>
      <div><h2>Users</h2><p className="lead" style={{ marginBottom: 14 }}>Mailboxes are created automatically when someone signs in with SSO. Add one here to receive mail before they first sign in.</p></div>
      <div className="row"><button className="btn" onClick={syncLdap}><RefreshCw size={16} /> Sync LDAP</button>
        <button className="btn primary" onClick={() => setEdit({ username: '', name: '', domain: me.server.domains[0], isAdmin: false, quotaMb: '' })}><Plus size={16} /> Add mailbox</button></div>
    </div>
    <input className="input" style={{ maxWidth: 320, marginBottom: 14 }} placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} />
    {!d ? <Spinner /> : (
      <table className="tbl"><thead><tr><th>Mailbox</th><th>Source</th><th>Quota</th><th>App passwords</th><th>Last sign-in</th><th /></tr></thead><tbody>
        {rows.map((u) => (
          <tr key={u.id} style={{ opacity: u.enabled ? 1 : 0.55 }}>
            <td><div style={{ fontWeight: 600 }}>{u.name} {u.isAdmin && <span className="badge blue">Admin</span>} {!u.enabled && <span className="badge red">Disabled</span>}</div><div className="muted small">{u.email}</div></td>
            <td>{u.source}</td><td>{u.quotaMb ? formatSize(u.quotaMb * 1048576) : 'unlimited'}</td><td>{u.appPasswords}</td><td>{u.lastLogin ? new Date(u.lastLogin).toLocaleDateString() : '—'}</td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <button className="icon-btn sm" onClick={() => setEdit({ ...u })} title="Edit"><Pencil size={15} /></button>
              {u.id !== me.user.id && <button className="icon-btn sm" onClick={() => remove(u)} title="Remove"><Trash2 size={15} /></button>}
            </td>
          </tr>
        ))}
      </tbody></table>
    )}
    {edit && (
      <Dialog title={edit.id ? `Edit ${edit.email}` : 'Add mailbox'} onClose={() => setEdit(null)} actions={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
        <div className="col" style={{ gap: 12 }}>
          {!edit.id && <div className="row">
            <label className="field grow"><span>Username (must match their SSO username)</span><input className="input" value={edit.username} onChange={(e) => setEdit({ ...edit, username: e.target.value })} /></label>
            <label className="field"><span>Domain</span><select className="select" value={edit.domain} onChange={(e) => setEdit({ ...edit, domain: e.target.value })}>{me.server.domains.map((x) => <option key={x}>{x}</option>)}</select></label>
          </div>}
          <label className="field"><span>Display name</span><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
          <label className="field"><span>Quota in MB (empty = server default, 0 = unlimited)</span><input className="input" type="number" min="0" value={edit.quotaMb ?? ''} onChange={(e) => setEdit({ ...edit, quotaMb: e.target.value })} /></label>
          <div className="row" style={{ justifyContent: 'space-between' }}><span>Administrator</span><Switch checked={edit.isAdmin} onChange={(v) => setEdit({ ...edit, isAdmin: v })} /></div>
          {edit.id && <div className="row" style={{ justifyContent: 'space-between' }}><span>Enabled (can sign in and receive mail)</span><Switch checked={edit.enabled} onChange={(v) => setEdit({ ...edit, enabled: v })} /></div>}
        </div>
      </Dialog>
    )}
  </>;
}

function Aliases() {
  const [d, load] = useLoad('/api/admin/aliases');
  const { toast, me } = useApp();
  const [edit, setEdit] = useState(null);
  const save = async () => {
    try { await api.post('/api/admin/aliases', { ...edit, targets: edit.targetsText }); setEdit(null); load(); toast('Saved'); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const remove = async (a) => { await api.del(`/api/admin/aliases/${a.id}`); load(); };
  return <>
    <div className="row wrap" style={{ justifyContent: 'space-between' }}>
      <div><h2>Aliases & groups</h2><p className="lead" style={{ marginBottom: 14 }}>Extra addresses that deliver to one or more people (e.g. <b>info@</b>, <b>team@</b>). Members can also send as the alias. Use <b>*@domain</b> for a catch-all.</p></div>
      <button className="btn primary" onClick={() => setEdit({ address: `@${me.server.domains[0]}`, targetsText: '', description: '' })}><Plus size={16} /> New alias</button>
    </div>
    <p className="muted small">postmaster@, abuse@, dmarc-reports@ and tls-reports@ automatically go to administrators unless you create them here.</p>
    {!d ? <Spinner /> : !d.items.length ? <div className="card empty">No aliases yet.</div> : (
      <table className="tbl"><thead><tr><th>Address</th><th>Delivers to</th><th>Description</th><th /></tr></thead><tbody>
        {d.items.map((a) => <tr key={a.id}><td><b>{a.address.startsWith('@') ? `*${a.address}` : a.address}</b></td><td>{a.targets.join(', ')}</td><td className="muted">{a.description}</td>
          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
            <button className="icon-btn sm" onClick={() => setEdit({ ...a, address: a.address.startsWith('@') ? `*${a.address}` : a.address, targetsText: a.targets.join(', ') })}><Pencil size={15} /></button>
            <button className="icon-btn sm" onClick={() => remove(a)}><Trash2 size={15} /></button></td></tr>)}
      </tbody></table>
    )}
    {edit && (
      <Dialog title={edit.id ? 'Edit alias' : 'New alias'} onClose={() => setEdit(null)} actions={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
        <div className="col" style={{ gap: 12 }}>
          <label className="field"><span>Address</span><input className="input" value={edit.address} onChange={(e) => setEdit({ ...edit, address: e.target.value })} placeholder={`team@${me.server.domains[0]}`} /></label>
          <label className="field"><span>Deliver to (comma separated - local users or outside addresses)</span><textarea className="textarea" value={edit.targetsText} onChange={(e) => setEdit({ ...edit, targetsText: e.target.value })} placeholder={`alice@${me.server.domains[0]}, bob@${me.server.domains[0]}`} /></label>
          <label className="field"><span>Display name / description (shown in the directory)</span><input className="input" value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
        </div>
      </Dialog>
    )}
  </>;
}

function Dns() {
  const [d, load, busy] = useLoad('/api/admin/dns');
  const { toast } = useApp();
  const [cf, setCf] = useState(null);
  const applyCf = async () => {
    setCf('running');
    try { const r = await api.post('/api/admin/dns/cloudflare'); setCf(r.results); load(); } catch (e) { toast(e.message, { kind: 'error' }); setCf(null); }
  };
  return <>
    <div className="row wrap" style={{ justifyContent: 'space-between' }}>
      <div><h2>DNS records</h2><p className="lead" style={{ marginBottom: 14 }}>Create these at your DNS provider. Green means the live record matches. Required records are needed for mail to be delivered and trusted.</p></div>
      <div className="row">
        {d?.cloudflare && <button className="btn primary" onClick={applyCf} disabled={cf === 'running'}><Cloud size={16} /> {cf === 'running' ? 'Applying…' : 'Apply all to Cloudflare'}</button>}
        <button className="btn" onClick={load} disabled={busy}><RefreshCw size={16} /> Re-check</button>
      </div>
    </div>
    {Array.isArray(cf) && <div className="card"><h3>Cloudflare results</h3>{cf.map((r, i) => <div key={i} className="small"><b>{r.type}</b> {r.name}: {r.result}</div>)}</div>}
    {!d ? <Spinner /> : d.domains.map((dom) => (
      <div key={dom.domain} className="card" style={{ overflowX: 'auto' }}>
        <h3>{dom.domain}</h3>
        <table className="tbl"><thead><tr><th /><th>Type</th><th>Name</th><th>Value</th><th>Purpose</th></tr></thead><tbody>
          {dom.records.map((r, i) => (
            <tr key={i}>
              <td>{r.ok === undefined ? null : r.ok ? <CheckCircle2 size={16} color="var(--ok)" /> : r.required ? <XCircle size={16} color="var(--danger)" /> : <AlertTriangle size={16} color="var(--warn)" />}</td>
              <td><b>{r.type}</b>{r.priority !== undefined && <div className="muted small">prio {r.priority}</div>}</td>
              <td className="mono"><Copyable text={r.name} /></td>
              <td className="mono" style={{ maxWidth: 380 }}><Copyable text={r.value} />{r.ok === false && r.found?.length > 0 && <div className="muted small" style={{ marginTop: 4 }}>found: {r.found.join(' | ').slice(0, 200)}</div>}</td>
              <td className="muted small">{r.purpose}{r.required && <span className="badge" style={{ marginLeft: 6 }}>required</span>}</td>
            </tr>
          ))}
        </tbody></table>
      </div>
    ))}
    <div className="card small muted">
      <b>Reverse DNS (PTR):</b> also ask your ISP or VPS provider to set the PTR record of your public IP to your mail hostname. This one can't be set at your DNS provider. If you use a relay (recommended on home internet), PTR doesn't matter for outgoing mail.
    </div>
  </>;
}

function Deliverability() {
  const [d, load, busy] = useLoad('/api/admin/deliverability');
  const { toast, me } = useApp();
  const [to, setTo] = useState('');
  const test = async () => { try { await api.post('/api/admin/test-email', { to }); toast(`Test sent to ${to}`); } catch (e) { toast(e.message, { kind: 'error' }); } };
  return <>
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <div><h2>Deliverability</h2><p className="lead" style={{ marginBottom: 14 }}>Will your mail reach Gmail and Outlook inboxes?</p></div>
      <button className="btn" onClick={load} disabled={busy}><RefreshCw size={16} /> Re-check</button>
    </div>
    {!d ? <Spinner /> : <>
      {d.advice.length > 0 && <div className="card" style={{ borderColor: 'var(--warn)' }}><h3><AlertTriangle size={16} color="var(--warn)" /> Recommendations</h3>{d.advice.map((a) => <p key={a} style={{ margin: '6px 0' }}>{a}</p>)}</div>}
      <div className="card">
        <dl className="kv">
          <dt>Outbound path</dt><dd>{d.relay ? <span className="row"><Dot ok /> via relay {d.relay}</span> : <span className="row"><Dot ok={d.port25?.ok} /> direct from {d.ip} - port 25 {d.port25?.ok ? 'open' : 'blocked'}{d.port25?.detail ? ` (${d.port25.detail})` : ''}</span>}</dd>
          <dt>Reverse DNS</dt><dd className="row"><Dot ok={d.relay ? undefined : d.ptrOk} /> {d.ptr.join(', ') || 'none'}{!d.ptrOk && !d.relay && <span className="muted"> - should be {me.server.hostname}</span>}</dd>
          {d.blacklists.map((b) => <React.Fragment key={b.list}><dt>{b.list}</dt><dd className="row"><Dot ok={b.listed === null ? undefined : !b.listed} /> {b.listed === null ? b.note : b.listed ? `listed${b.pbl ? ' (residential/dynamic IP range)' : ''}` : 'not listed'}</dd></React.Fragment>)}
        </dl>
      </div>
      <div className="card">
        <h3>Send a test</h3>
        <p className="muted small" style={{ marginTop: 0 }}>Tip: get a one-time address from <b>mail-tester.com</b> and send to it for a full score, or send to your own Gmail/Outlook and check it lands in the inbox.</p>
        <div className="row"><input className="input" style={{ maxWidth: 360 }} placeholder="test-xxxx@srv1.mail-tester.com" value={to} onChange={(e) => setTo(e.target.value)} /><button className="btn primary" onClick={test} disabled={!to}>Send test</button></div>
      </div>
    </>}
  </>;
}

function Queue() {
  const [d, load, busy] = useLoad('/api/admin/queue');
  const { toast } = useApp();
  const flush = async () => { await api.post('/api/admin/queue/flush'); toast('Retrying all queued mail'); setTimeout(load, 2000); };
  const items = Array.isArray(d?.items) ? d.items : [];
  return <>
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <div><h2>Mail queue</h2><p className="lead" style={{ marginBottom: 14 }}>Outgoing mail that hasn't been delivered yet. Postfix retries automatically for up to 5 days.</p></div>
      <div className="row"><button className="btn" onClick={flush}>Retry now</button><button className="btn" onClick={load} disabled={busy}><RefreshCw size={16} /> Refresh</button></div>
    </div>
    {!d ? <Spinner /> : d.items?.error ? <div className="card">{d.items.error}</div> : !items.length ? <div className="card empty">The queue is empty.</div> : (
      <table className="tbl"><thead><tr><th>Queued</th><th>From</th><th>To</th><th>Size</th><th>Status</th></tr></thead><tbody>
        {items.map((q) => <tr key={q.id}><td>{new Date(q.arrival).toLocaleString()}</td><td>{q.sender}</td><td>{q.recipients.map((r) => r.address).join(', ')}</td><td>{formatSize(q.size)}</td>
          <td className="small">{q.queue}{q.recipients.map((r) => r.reason).filter(Boolean).map((r) => <div key={r} className="muted">{r}</div>)}</td></tr>)}
      </tbody></table>
    )}
  </>;
}
