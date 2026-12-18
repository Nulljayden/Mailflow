import React, { useEffect, useRef, useState } from 'react';
import { Settings as Gear, PenLine, Plane, Forward, Filter, Smartphone, Plus, Trash2, Copy, Apple, KeyRound, Save, Bell, BellOff, Send } from 'lucide-react';
import { api } from '../api.js';
import { useApp, Switch, Dialog, Copyable, Spinner } from './ui.jsx';
import { EditorToolbar } from './Composer.jsx';
import * as push from '../push.js';

const TABS = [
  ['general', 'General', Gear], ['signature', 'Signature', PenLine], ['vacation', 'Out of office', Plane],
  ['forwarding', 'Forwarding', Forward], ['filters', 'Filters & rules', Filter], ['apps', 'Mail apps & devices', Smartphone],
];

export default function Settings({ tab }) {
  const { navigate } = useApp();
  return (
    <div className="page">
      <nav className="page-nav">
        <h2>Settings</h2>
        {TABS.map(([id, label, Icon]) => (
          <a key={id} href={`#/settings/${id}`} className={tab === id ? 'active' : ''} onClick={(e) => { e.preventDefault(); navigate({ view: 'settings', tab: id }); }}><Icon size={16} />{label}</a>
        ))}
      </nav>
      <div className="page-body">
        {tab === 'general' && <General />}
        {tab === 'signature' && <Signature />}
        {tab === 'vacation' && <Vacation />}
        {tab === 'forwarding' && <Forwarding />}
        {tab === 'filters' && <Filters />}
        {tab === 'apps' && <Apps />}
      </div>
    </div>
  );
}

function useSave() {
  const { saveSettings, toast } = useApp();
  return async (patch, msg = 'Settings saved') => {
    try { await saveSettings(patch); toast(msg); return true; } catch (e) { toast(e.message, { kind: 'error' }); return false; }
  };
}

function Row({ title, desc, children }) {
  return <div className="setting-row"><div><div>{title}</div>{desc && <div className="desc">{desc}</div>}</div><div className="ctl">{children}</div></div>;
}

function General() {
  const { settings, me } = useApp();
  const save = useSave();
  const [name, setName] = useState(settings.displayName);
  const set = (k) => (v) => save({ [k]: v });
  const sel = (k, opts) => (
    <select className="select" style={{ width: 200 }} value={settings[k]} onChange={(e) => set(k)(typeof settings[k] === 'number' ? Number(e.target.value) : e.target.value)}>
      {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
  return <>
    <h2>General</h2>
    <p className="lead">How your mailbox looks and behaves.</p>
    <div className="card">
      <Row title="Your name" desc="Shown to people you email.">
        <div className="row"><input className="input" style={{ width: 220 }} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn" disabled={name === settings.displayName} onClick={() => save({ displayName: name })}>Save</button></div>
      </Row>
      {me.sendAs.length > 1 && <Row title="Default address to send from">{sel('defaultFrom', [['', me.user.email], ...me.sendAs.filter((a) => a !== me.user.email).map((a) => [a, a])])}</Row>}
      <Row title="Theme">{sel('theme', [['system', 'Match my device'], ['light', 'Light'], ['dark', 'Dark']])}</Row>
      <Row title="Density">{sel('density', [['comfortable', 'Comfortable'], ['compact', 'Compact']])}</Row>
      <Row title="Reading pane" desc="Show messages next to the list, or open them full width.">{sel('readingPane', [['right', 'Right of the list'], ['off', 'No split']])}</Row>
      <Row title="Conversation view" desc="Show earlier replies from the same thread together."><Switch checked={settings.conversationView} onChange={set('conversationView')} /></Row>
      <Row title="Messages per page">{sel('pageSize', [[25, '25'], [50, '50'], [100, '100']])}</Row>
    </div>
    <div className="card">
      <Row title="Undo send" desc="How long you have to change your mind after clicking Send.">{sel('undoSendSeconds', [[0, 'Off'], [5, '5 seconds'], [10, '10 seconds'], [20, '20 seconds'], [30, '30 seconds']])}</Row>
      <Row title="External images" desc="Images in emails can tell senders when you opened them.">{sel('remoteImages', [['ask', 'Ask before showing'], ['contacts', 'Show from my contacts'], ['always', 'Always show']])}</Row>
      <Row title="Keyboard shortcuts" desc="Press ? anywhere to see them."><Switch checked={settings.shortcuts} onChange={set('shortcuts')} /></Row>
    </div>
    <Notifications />
  </>;
}

async function sha16(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

function Notifications() {
  const { settings, toast, confirm } = useApp();
  const save = useSave();
  const [state, setState] = useState('loading'); // loading | on | off | denied | unsupported | insecure | homescreen
  const [devices, setDevices] = useState([]);
  const [mine, setMine] = useState(null);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    const sub = await push.currentSubscription();
    setMine(sub ? await sha16(sub.endpoint) : null);
    if (!window.isSecureContext) setState('insecure');
    else if (push.needsHomeScreen()) setState('homescreen');
    else if (!push.pushSupported()) setState('unsupported');
    else if (push.permission() === 'denied') setState('denied');
    else setState(sub && push.permission() === 'granted' ? 'on' : 'off');
    api.get('/api/push/devices').then((r) => setDevices(r.items)).catch(() => {});
  };
  useEffect(() => { refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const announce = (on) => window.dispatchEvent(new CustomEvent('mailflow:push', { detail: on }));
  const turnOn = async () => {
    setBusy(true);
    try { await push.enablePush(); localStorage.removeItem('mf.push'); announce(true); toast('Notifications are on for this device'); }
    catch (e) { toast(e.message === 'denied' ? `Blocked by the browser. ${push.unblockHelp()}` : e.message === 'dismissed' ? 'No permission given' : `Couldn't turn on notifications: ${e.message}`, { kind: 'error', timeout: 9000 }); }
    setBusy(false); refresh();
  };
  const turnOff = async () => { setBusy(true); await push.disablePush(); localStorage.setItem('mf.push', 'off'); announce(false); toast('Notifications are off for this device'); setBusy(false); refresh(); };
  const test = async () => { try { await push.testPush(); toast('Test sent - it should pop up in a few seconds'); } catch (e) { toast(e.message, { kind: 'error' }); } };
  const remove = async (d) => {
    if (!await confirm(`Stop notifications on "${d.device || 'this device'}"?`, { confirmText: 'Stop' })) return;
    await api.post('/api/push/unsubscribe', { id: d.id });
    if (d.endpointHash === mine) await push.disablePush();
    refresh();
  };
  const status = {
    loading: 'Checking…',
    on: 'On for this device. New mail pops up even when Mail is closed.',
    off: 'Off for this device.',
    denied: `Blocked in this browser. ${push.unblockHelp()}`,
    unsupported: 'This browser can\'t show notifications for websites.',
    insecure: 'Notifications need the secure https:// address of this server.',
    homescreen: 'On iPhone and iPad: tap Share → Add to Home Screen, then open Mail from your Home Screen and come back here.',
  }[state];
  return (
    <div className="card">
      <h3 className="row" style={{ gap: 8 }}><Bell size={18} /> New mail notifications</h3>
      <Row title="This device" desc={status}>
        {state === 'on' && <div className="row"><button className="btn sm" onClick={test}><Send size={14} /> Send test</button><button className="btn sm" onClick={turnOff} disabled={busy}><BellOff size={14} /> Turn off</button></div>}
        {state === 'off' && <button className="btn primary sm" onClick={turnOn} disabled={busy}><Bell size={14} /> Turn on</button>}
      </Row>
      <Row title="Show sender and subject" desc="Turn off to only see “New mail” on your lock screen.">
        <Switch checked={settings.notifyPreview !== false} onChange={(v) => save({ notifyPreview: v })} />
      </Row>
      {devices.length > 0 && <div style={{ paddingTop: 8 }}>
        <div className="muted small" style={{ marginBottom: 6 }}>Devices getting notifications</div>
        <table className="tbl"><tbody>{devices.map((d) => (
          <tr key={d.id}>
            <td>{d.device || 'Unknown device'} {d.endpointHash === mine && <span className="badge blue">this device</span>}</td>
            <td className="muted">since {new Date(d.createdAt).toLocaleDateString()}</td>
            <td style={{ textAlign: 'right' }}><button className="icon-btn sm" title="Stop notifications on this device" onClick={() => remove(d)}><Trash2 size={15} /></button></td>
          </tr>
        ))}</tbody></table>
      </div>}
    </div>
  );
}

function Signature() {
  const { settings } = useApp();
  const save = useSave();
  const ref = useRef(null);
  const [onReplies, setOnReplies] = useState(settings.signatureOnReplies);
  useEffect(() => { if (ref.current) ref.current.innerHTML = settings.signature || ''; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <>
    <h2>Signature</h2>
    <p className="lead">Added to the end of messages you write.</p>
    <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
      <div ref={ref} className="editor" contentEditable suppressContentEditableWarning style={{ minHeight: 160 }} data-placeholder="e.g. your name, role and phone number" />
      <EditorToolbar editorRef={ref} />
    </div>
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <label className="check"><input type="checkbox" checked={onReplies} onChange={(e) => setOnReplies(e.target.checked)} /> Add signature to replies and forwards</label>
      <button className="btn primary" onClick={() => save({ signature: ref.current.innerHTML.replace(/^(<br>|\s)+$/, ''), signatureOnReplies: onReplies }, 'Signature saved')}><Save size={16} /> Save signature</button>
    </div>
  </>;
}

function Vacation() {
  const { settings } = useApp();
  const save = useSave();
  const [v, setV] = useState(settings.vacation);
  const upd = (k) => (e) => setV({ ...v, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e });
  return <>
    <h2>Out of office</h2>
    <p className="lead">Automatically reply to people who email you while you're away. Each sender gets at most one reply per period.</p>
    <div className="card">
      <Row title="Automatic replies" desc={v.enabled ? 'On' : 'Off'}><Switch checked={v.enabled} onChange={upd('enabled')} /></Row>
      <div className="form-grid" style={{ marginTop: 14 }}>
        <label className="field"><span>First day (optional)</span><input className="input" type="date" value={v.start} onChange={upd('start')} /></label>
        <label className="field"><span>Last day (optional)</span><input className="input" type="date" value={v.end} onChange={upd('end')} /></label>
        <label className="field"><span>Reply to the same person every</span>
          <select className="select" value={v.days} onChange={upd('days')}>{[1, 3, 7, 14].map((d) => <option key={d} value={d}>{d} day{d > 1 ? 's' : ''}</option>)}</select></label>
      </div>
      <label className="field" style={{ marginTop: 14 }}><span>Subject</span><input className="input" value={v.subject} onChange={upd('subject')} /></label>
      <label className="field" style={{ marginTop: 14 }}><span>Message</span><textarea className="textarea" rows={7} value={v.body} onChange={upd('body')} placeholder="Hi, I'm away until … and will reply when I'm back." /></label>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}><button className="btn primary" onClick={() => save({ vacation: v }, v.enabled ? 'Automatic replies are on' : 'Automatic replies saved')}>Save</button></div>
    </div>
  </>;
}

function Forwarding() {
  const { settings } = useApp();
  const save = useSave();
  const [f, setF] = useState(settings.forwarding);
  return <>
    <h2>Forwarding</h2>
    <p className="lead">Send a copy of every incoming message to another address.</p>
    <div className="card">
      <Row title="Forward my mail" desc={f.enabled ? `On - to ${f.address}` : 'Off'}><Switch checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} /></Row>
      <label className="field" style={{ marginTop: 14 }}><span>Forward to</span><input className="input" type="email" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} placeholder="someone@example.com" /></label>
      <label className="check" style={{ marginTop: 14 }}><input type="checkbox" checked={f.keepCopy} onChange={(e) => setF({ ...f, keepCopy: e.target.checked })} /> Keep a copy in this mailbox</label>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}><button className="btn primary" onClick={() => save({ forwarding: f }, 'Forwarding saved')}>Save</button></div>
    </div>
  </>;
}

const FIELDS = [['from', 'From'], ['to', 'To or Cc'], ['subject', 'Subject'], ['any', 'Anywhere (incl. body)'], ['list', 'Mailing list'], ['size', 'Size (KB)'], ['attachment', 'Has attachment']];
const OPS = [['contains', 'contains'], ['not_contains', 'does not contain'], ['is', 'is exactly'], ['matches', 'matches (* wildcards)']];

function Filters() {
  const { settings, boxes } = useApp();
  const save = useSave();
  const [list, setList] = useState(settings.filters || []);
  const [edit, setEdit] = useState(null);
  const persist = async (next) => { if (await save({ filters: next }, 'Filters saved')) setList(next); };
  const blank = () => ({ id: crypto.randomUUID(), name: '', enabled: true, match: 'all', conditions: [{ field: 'from', op: 'contains', value: '' }], actions: { moveTo: '', markRead: false, star: false, delete: false, forwardTo: '' } });
  const describe = (f) => `${f.conditions.map((c) => `${FIELDS.find((x) => x[0] === c.field)?.[1]} ${c.field === 'attachment' ? '' : c.field === 'size' ? `${c.op === 'smaller' ? '<' : '>'} ${c.value} KB` : `${OPS.find((x) => x[0] === c.op)?.[1] || ''} "${c.value}"`}`).join(f.match === 'any' ? ' or ' : ' and ')} → ${[f.actions.delete && 'delete', f.actions.moveTo && `move to ${f.actions.moveTo}`, f.actions.markRead && 'mark read', f.actions.star && 'star', f.actions.forwardTo && `forward to ${f.actions.forwardTo}`].filter(Boolean).join(', ')}`;
  return <>
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <div><h2>Filters & rules</h2><p className="lead" style={{ marginBottom: 14 }}>Sort incoming mail automatically. Rules run on the server, so they work with your phone too.</p></div>
      <button className="btn primary" onClick={() => setEdit(blank())}><Plus size={16} /> New filter</button>
    </div>
    {!list.length && <div className="card empty">No filters yet.</div>}
    {list.map((f) => (
      <div key={f.id} className="card row" style={{ gap: 14 }}>
        <Switch checked={f.enabled} onChange={(v) => persist(list.map((x) => (x.id === f.id ? { ...x, enabled: v } : x)))} />
        <div className="grow"><div style={{ fontWeight: 600 }}>{f.name || 'Untitled filter'}</div><div className="muted small">{describe(f)}</div></div>
        <button className="btn sm" onClick={() => setEdit(structuredClone(f))}>Edit</button>
        <button className="icon-btn sm" onClick={() => persist(list.filter((x) => x.id !== f.id))}><Trash2 size={16} /></button>
      </div>
    ))}
    {edit && (
      <Dialog wide title={list.find((x) => x.id === edit.id) ? 'Edit filter' : 'New filter'} onClose={() => setEdit(null)} actions={<>
        <button className="btn" onClick={() => setEdit(null)}>Cancel</button>
        <button className="btn primary" onClick={() => { const exists = list.find((x) => x.id === edit.id); persist(exists ? list.map((x) => (x.id === edit.id ? edit : x)) : [...list, edit]); setEdit(null); }}>Save filter</button>
      </>}>
        <label className="field"><span>Name</span><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Newsletters" /></label>
        <div className="row" style={{ margin: '16px 0 8px' }}><b>When a message matches</b>
          <select className="select" style={{ width: 'auto' }} value={edit.match} onChange={(e) => setEdit({ ...edit, match: e.target.value })}><option value="all">all of</option><option value="any">any of</option></select> these:</div>
        {edit.conditions.map((c, i) => {
          const upd = (patch) => setEdit({ ...edit, conditions: edit.conditions.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
          return (
            <div key={i} className="row" style={{ marginBottom: 8 }}>
              <select className="select" style={{ width: 190 }} value={c.field} onChange={(e) => upd({ field: e.target.value, op: e.target.value === 'size' ? 'larger' : 'contains' })}>{FIELDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              {c.field === 'size' ? <select className="select" style={{ width: 150 }} value={c.op} onChange={(e) => upd({ op: e.target.value })}><option value="larger">larger than</option><option value="smaller">smaller than</option></select>
                : c.field !== 'attachment' && <select className="select" style={{ width: 190 }} value={c.op} onChange={(e) => upd({ op: e.target.value })}>{OPS.filter(([v]) => c.field !== 'any' || ['contains', 'not_contains'].includes(v)).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
              {c.field !== 'attachment' && <input className="input" value={c.value} onChange={(e) => upd({ value: e.target.value })} />}
              <button className="icon-btn sm" disabled={edit.conditions.length === 1} onClick={() => setEdit({ ...edit, conditions: edit.conditions.filter((_, j) => j !== i) })}><Trash2 size={15} /></button>
            </div>
          );
        })}
        <button className="btn sm" onClick={() => setEdit({ ...edit, conditions: [...edit.conditions, { field: 'subject', op: 'contains', value: '' }] })}><Plus size={14} /> Add condition</button>
        <div style={{ margin: '18px 0 8px' }}><b>Do this:</b></div>
        <div className="col">
          <div className="row"><label className="check" style={{ width: 170 }}><input type="checkbox" checked={!!edit.actions.moveTo} onChange={(e) => setEdit({ ...edit, actions: { ...edit.actions, moveTo: e.target.checked ? (boxes?.mailboxes.find((m) => !m.specialUse && m.path !== 'INBOX')?.path || 'Filtered') : '' } })} /> Move to folder</label>
            {!!edit.actions.moveTo && <input className="input" list="mf-folders" value={edit.actions.moveTo} onChange={(e) => setEdit({ ...edit, actions: { ...edit.actions, moveTo: e.target.value } })} />}
            <datalist id="mf-folders">{boxes?.mailboxes.map((m) => <option key={m.path} value={m.path} />)}</datalist></div>
          <label className="check"><input type="checkbox" checked={edit.actions.markRead} onChange={(e) => setEdit({ ...edit, actions: { ...edit.actions, markRead: e.target.checked } })} /> Mark as read</label>
          <label className="check"><input type="checkbox" checked={edit.actions.star} onChange={(e) => setEdit({ ...edit, actions: { ...edit.actions, star: e.target.checked } })} /> Star it</label>
          <div className="row"><label className="check" style={{ width: 170 }}><input type="checkbox" checked={!!(edit.actions._fw ?? edit.actions.forwardTo)} onChange={(e) => setEdit({ ...edit, actions: { ...edit.actions, forwardTo: '', _fw: e.target.checked } })} /> Forward a copy to</label>
            {!!(edit.actions._fw ?? edit.actions.forwardTo) && <input className="input" type="email" value={edit.actions.forwardTo} onChange={(e) => setEdit({ ...edit, actions: { ...edit.actions, forwardTo: e.target.value } })} placeholder="address@example.com" />}</div>
          <label className="check"><input type="checkbox" checked={edit.actions.delete} onChange={(e) => setEdit({ ...edit, actions: { ...edit.actions, delete: e.target.checked } })} /> Delete it (move to Trash)</label>
        </div>
      </Dialog>
    )}
  </>;
}

function Apps() {
  const { toast, confirm, prompt } = useApp();
  const [info, setInfo] = useState(null);
  const [list, setList] = useState([]);
  const [created, setCreated] = useState(null);
  const load = () => Promise.all([api.get('/api/connect-info').then(setInfo), api.get('/api/app-passwords').then((r) => setList(r.items))]).catch((e) => toast(e.message, { kind: 'error' }));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const create = async () => {
    const name = await prompt({ title: 'New app password', label: 'Name it so you recognise it later (e.g. "Pixel phone", "Work laptop")', initial: 'My phone', confirmText: 'Create' });
    if (name === null) return;
    try { const r = await api.post('/api/app-passwords', { name }); setCreated(r); load(); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const revoke = async (p) => {
    if (!await confirm(`Revoke "${p.name}"? Any app using it will stop syncing.`, { danger: true, confirmText: 'Revoke' })) return;
    await api.del(`/api/app-passwords/${p.id}`); load();
  };
  const appleProfile = async () => {
    const res = await api.raw('POST', '/api/apple-profile', {});
    const blob = await res.blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'mail.mobileconfig'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Profile downloaded - open it on your iPhone, iPad or Mac to install'); load();
  };
  if (!info) return <Spinner />;
  return <>
    <h2>Mail apps & devices</h2>
    <p className="lead">Use your phone's mail app, Outlook, Thunderbird or Apple Mail. Because you sign in here with SSO, each app gets its own <b>app password</b> instead of your SSO password.</p>
    <div className="card">
      <h3>1. Create an app password</h3>
      <div className="row wrap">
        <button className="btn primary" onClick={create}><KeyRound size={16} /> Create app password</button>
        <button className="btn" onClick={appleProfile}><Apple size={16} /> One-tap setup for iPhone / iPad / Mac</button>
      </div>
    </div>
    <div className="card">
      <h3>2. Enter these settings in your app</h3>
      <p className="muted small" style={{ marginTop: 0 }}>Most apps (Thunderbird, Outlook, iOS, Android) find these automatically after you type your email address.</p>
      <dl className="kv">
        <dt>Email / username</dt><dd><Copyable text={info.username} /></dd>
        <dt>Password</dt><dd>the app password from step 1</dd>
        <dt>Incoming (IMAP)</dt><dd><Copyable text={info.imap.host} /> · port {info.imap.port} · {info.imap.security}</dd>
        <dt>Outgoing (SMTP)</dt><dd><Copyable text={info.smtp.host} /> · port {info.smtp.port} · {info.smtp.security} <span className="muted">(or {info.smtp.altPort} with {info.smtp.altSecurity})</span></dd>
      </dl>
    </div>
    <div className="card">
      <h3>Your app passwords</h3>
      {!list.length ? <p className="muted">None yet.</p> : (
        <table className="tbl"><thead><tr><th>Name</th><th>Created</th><th>Last used</th><th /></tr></thead><tbody>
          {list.map((p) => <tr key={p.id}><td>{p.name}</td><td>{new Date(p.created_at).toLocaleDateString()}</td><td>{p.last_used ? new Date(p.last_used).toLocaleString() : 'Never'}</td>
            <td style={{ textAlign: 'right' }}><button className="btn sm danger" onClick={() => revoke(p)}>Revoke</button></td></tr>)}
        </tbody></table>
      )}
    </div>
    {created && (
      <Dialog title="Your new app password" onClose={() => setCreated(null)} actions={<button className="btn primary" onClick={() => setCreated(null)}>Done</button>}>
        <p>Enter this in your mail app as the password for <b>{created.username}</b>. You won't be able to see it again.</p>
        <div className="secret-box">{created.password}</div>
        <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}><button className="btn sm" onClick={() => { navigator.clipboard?.writeText(created.password); toast('Copied'); }}><Copy size={14} /> Copy</button></div>
        <p className="muted small">Spaces and dashes don't matter.</p>
      </Dialog>
    )}
  </>;
}

