import React, { useEffect, useState } from 'react';
import { Users, Building2, Plus, Pencil, Trash2, Mail, Upload, Download, Search } from 'lucide-react';
import { api } from '../api.js';
import { useApp, Avatar, Dialog, Spinner } from './ui.jsx';

export default function Contacts({ tab }) {
  const { navigate } = useApp();
  return (
    <div className="page">
      <nav className="page-nav">
        <h2>People</h2>
        <a href="#/contacts/contacts" className={tab === 'contacts' ? 'active' : ''} onClick={(e) => { e.preventDefault(); navigate({ view: 'contacts', tab: 'contacts' }); }}><Users size={16} /> My contacts</a>
        <a href="#/contacts/directory" className={tab === 'directory' ? 'active' : ''} onClick={(e) => { e.preventDefault(); navigate({ view: 'contacts', tab: 'directory' }); }}><Building2 size={16} /> Directory</a>
      </nav>
      <div className="page-body">{tab === 'directory' ? <Directory /> : <MyContacts />}</div>
    </div>
  );
}

function Filter({ q, setQ }) {
  return (
    <div className="search" style={{ maxWidth: 360, marginBottom: 16 }}>
      <Search size={16} className="s-icon" style={{ top: 10 }} />
      <input style={{ height: 36 }} placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} />
    </div>
  );
}

function Directory() {
  const { openCompose, toast } = useApp();
  const [items, setItems] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => { api.get('/api/directory').then((r) => setItems(r.items)).catch((e) => toast(e.message, { kind: 'error' })); }, [toast]);
  const shown = (items || []).filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(q.toLowerCase()));
  return <>
    <h2>Directory</h2>
    <p className="lead">Everyone with a mailbox on this server (from your single sign-on), plus shared group addresses.</p>
    <Filter q={q} setQ={setQ} />
    {!items ? <Spinner /> : (
      <table className="tbl"><tbody>
        {shown.map((p) => (
          <tr key={p.email}>
            <td style={{ width: 44 }}><Avatar small addr={{ name: p.name, address: p.email }} /></td>
            <td><div style={{ fontWeight: 600 }}>{p.name}</div><div className="muted small">{p.email}</div></td>
            <td>{p.kind !== 'user' && <span className="badge blue">{p.kind === 'group' ? 'Group' : 'Alias'}</span>}</td>
            <td style={{ textAlign: 'right' }}><button className="btn sm" onClick={() => openCompose({ to: [{ name: p.name, address: p.email }] })}><Mail size={14} /> Email</button></td>
          </tr>
        ))}
      </tbody></table>
    )}
  </>;
}

function MyContacts() {
  const { openCompose, toast, confirm } = useApp();
  const [items, setItems] = useState(null);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const [importing, setImporting] = useState(false);
  const load = () => api.get('/api/contacts').then((r) => setItems(r.items)).catch((e) => toast(e.message, { kind: 'error' }));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    try { await api.post('/api/contacts', edit); setEdit(null); load(); toast('Contact saved'); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const remove = async (c) => {
    if (!await confirm(`Delete ${c.name || c.email}?`, { danger: true, confirmText: 'Delete' })) return;
    await api.del(`/api/contacts/${c.id}`); load();
  };
  const doImport = async (file) => {
    setImporting(true);
    try { const r = await api.post('/api/contacts/import', { text: await file.text() }); toast(`Imported ${r.added} new contact${r.added === 1 ? '' : 's'}`); load(); } catch (e) { toast(e.message, { kind: 'error' }); }
    setImporting(false);
  };
  const shown = (items || []).filter((c) => `${c.name} ${c.email} ${c.company}`.toLowerCase().includes(q.toLowerCase()));
  return <>
    <div className="row wrap" style={{ justifyContent: 'space-between' }}>
      <div><h2>My contacts</h2><p className="lead" style={{ marginBottom: 14 }}>People outside this server that you write to. Everyone you email is also remembered for autocomplete.</p></div>
      <div className="row">
        <label className="btn"><Upload size={16} /> {importing ? 'Importing…' : 'Import'}<input type="file" accept=".vcf,.csv,text/vcard,text/csv" hidden onChange={(e) => { if (e.target.files[0]) doImport(e.target.files[0]); e.target.value = ''; }} /></label>
        <a className="btn" href="/api/contacts/export" style={{ textDecoration: 'none' }}><Download size={16} /> Export</a>
        <button className="btn primary" onClick={() => setEdit({ name: '', email: '', phone: '', company: '', notes: '' })}><Plus size={16} /> Add contact</button>
      </div>
    </div>
    <Filter q={q} setQ={setQ} />
    {!items ? <Spinner /> : !items.length ? <div className="card empty">No contacts yet. Import a .vcf or .csv file from Gmail/Outlook, or add one.</div> : (
      <table className="tbl"><tbody>
        {shown.map((c) => (
          <tr key={c.id}>
            <td style={{ width: 44 }}><Avatar small addr={{ name: c.name, address: c.email }} /></td>
            <td><div style={{ fontWeight: 600 }}>{c.name || c.email}</div><div className="muted small">{c.email}{c.company && ` · ${c.company}`}{c.phone && ` · ${c.phone}`}</div></td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <button className="icon-btn sm" title="Email" onClick={() => openCompose({ to: [{ name: c.name, address: c.email }] })}><Mail size={15} /></button>
              <button className="icon-btn sm" title="Edit" onClick={() => setEdit(c)}><Pencil size={15} /></button>
              <button className="icon-btn sm" title="Delete" onClick={() => remove(c)}><Trash2 size={15} /></button>
            </td>
          </tr>
        ))}
      </tbody></table>
    )}
    {edit && (
      <Dialog title={edit.id ? 'Edit contact' : 'New contact'} onClose={() => setEdit(null)} actions={<>
        <button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
        <div className="col" style={{ gap: 12 }}>
          {[['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['company', 'Company']].map(([k, l]) => (
            <label key={k} className="field"><span>{l}</span><input className="input" value={edit[k] || ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></label>
          ))}
          <label className="field"><span>Notes</span><textarea className="textarea" value={edit.notes || ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></label>
        </div>
      </Dialog>
    )}
  </>;
}
