import React, { useState } from 'react';
import { Inbox, Star, Clock, Send, File, Archive, AlertOctagon, Trash2, Folder, Plus, Pencil, MoreVertical, CalendarClock, ChevronDown, ChevronRight } from 'lucide-react';
import { useApp, Menu, MenuItem } from './ui.jsx';
import { api } from '../api.js';
import { formatSize, folderLabel } from '../util.js';

const SYSTEM_ORDER = ['INBOX', '$starred', '$snoozed', 'sent', '$scheduled', 'drafts', 'archive', 'junk', 'trash'];

export default function Sidebar({ open, onClose }) {
  const { boxes, route, navigate, openCompose, refreshBoxes, prompt, confirm, toast } = useApp();
  const [dropOn, setDropOn] = useState(null);
  const [showFolders, setShowFolders] = useState(true);
  const special = boxes?.special || {};
  const byPath = new Map((boxes?.mailboxes || []).map((m) => [m.path, m]));
  const current = route.view === 'mail' ? route.folder : null;

  const go = (folder) => { navigate({ view: 'mail', folder }); onClose(); };
  const items = SYSTEM_ORDER.map((k) => {
    if (k === '$starred') return { key: k, label: 'Starred', icon: Star };
    if (k === '$snoozed') return { key: k, label: 'Snoozed', icon: Clock, count: boxes?.snoozed || 0, muted: true };
    if (k === '$scheduled') return boxes?.scheduled ? { key: k, label: 'Scheduled', icon: CalendarClock, count: boxes.scheduled, muted: true } : null;
    const path = k === 'INBOX' ? 'INBOX' : special[k];
    const m = byPath.get(path);
    const icon = { INBOX: Inbox, sent: Send, drafts: File, archive: Archive, junk: AlertOctagon, trash: Trash2 }[k];
    const label = { INBOX: 'Inbox', sent: 'Sent', drafts: 'Drafts', archive: 'Archive', junk: 'Spam', trash: 'Trash' }[k];
    const count = k === 'drafts' ? m?.total : (k === 'INBOX' || k === 'junk') ? m?.unread : 0;
    return { key: path || k, label, icon, count, muted: k === 'drafts' };
  }).filter(Boolean);

  const systemPaths = new Set([...Object.values(special), 'Snoozed']);
  const custom = (boxes?.mailboxes || []).filter((m) => !systemPaths.has(m.path) && m.path !== 'INBOX');

  const onDrop = async (e, folder) => {
    e.preventDefault(); setDropOn(null);
    try {
      const items = JSON.parse(e.dataTransfer.getData('application/x-mailflow') || '[]');
      if (!items.length || folder.startsWith('$')) return;
      await api.post('/api/messages/move', { items, to: folder });
      toast(`Moved ${items.length} conversation${items.length > 1 ? 's' : ''}`);
      refreshBoxes();
      window.dispatchEvent(new CustomEvent('mailflow:reload'));
    } catch (err) { toast(err.message, { kind: 'error' }); }
  };
  const dnd = (folder) => ({
    onDragOver: (e) => { if (!folder.startsWith('$')) { e.preventDefault(); setDropOn(folder); } },
    onDragLeave: () => setDropOn(null),
    onDrop: (e) => onDrop(e, folder),
  });

  const newFolder = async (parent) => {
    const name = await prompt({ title: parent ? `New folder inside ${parent}` : 'New folder', label: 'Folder name', confirmText: 'Create' });
    if (!name?.trim()) return;
    try { await api.post('/api/mailboxes', { path: parent ? `${parent}/${name.trim()}` : name.trim() }); refreshBoxes(); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const rename = async (m) => {
    const name = await prompt({ title: 'Rename folder', label: 'New name', initial: m.path, confirmText: 'Rename' });
    if (!name?.trim() || name === m.path) return;
    try { await api.patch('/api/mailboxes', { path: m.path, newPath: name.trim() }); refreshBoxes(); if (current === m.path) go(name.trim()); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const remove = async (m) => {
    if (!await confirm(`Delete the folder "${m.path}" and all ${m.total} messages in it? This can't be undone.`, { danger: true, confirmText: 'Delete folder' })) return;
    try { await api.del(`/api/mailboxes?path=${encodeURIComponent(m.path)}`); refreshBoxes(); if (current === m.path) go('INBOX'); } catch (e) { toast(e.message, { kind: 'error' }); }
  };

  const quota = boxes?.quota;
  const pct = quota?.limit ? Math.min(100, Math.round((quota.used / quota.limit) * 100)) : 0;

  return (
    <nav className={`sidebar ${open ? 'open' : ''}`}>
      <button className="compose-btn" onClick={() => { openCompose(); onClose(); }}><Pencil size={20} /><span>Compose</span></button>
      {items.map((it) => (
        <div key={it.key} className={`nav-item ${current === it.key ? 'active' : ''} ${dropOn === it.key ? 'drop-target' : ''}`} onClick={() => go(it.key)} {...dnd(it.key)} title={it.label}>
          <it.icon size={18} /><span>{it.label}</span>
          {!!it.count && <span className="count" style={it.muted ? { fontWeight: 400, color: 'var(--muted)' } : null}>{it.count}</span>}
        </div>
      ))}
      <div className="nav-section">
        <span style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }} onClick={() => setShowFolders((s) => !s)}>
          {showFolders ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Folders
        </span>
        <button className="icon-btn sm" onClick={() => newFolder()} title="New folder"><Plus size={16} /></button>
      </div>
      {showFolders && custom.map((m) => {
        const depth = (m.path.match(new RegExp(`\\${m.delimiter || '/'}`, 'g')) || []).length;
        return (
          <div key={m.path} className={`nav-item ${current === m.path ? 'active' : ''} ${dropOn === m.path ? 'drop-target' : ''}`} style={{ paddingLeft: 16 + depth * 14 }} onClick={() => go(m.path)} {...dnd(m.path)} title={m.path}>
            <Folder size={18} /><span className="nowrap">{folderLabel(m)}</span>
            {!!m.unread && <span className="count">{m.unread}</span>}
            <span onClick={(e) => e.stopPropagation()} style={{ marginLeft: m.unread ? 0 : 'auto' }}>
              <Menu button={<span className="icon-btn sm"><MoreVertical size={14} /></span>}>
                {(close) => <>
                  <MenuItem close={close} icon={Plus} onClick={() => newFolder(m.path)}>New subfolder</MenuItem>
                  <MenuItem close={close} icon={Pencil} onClick={() => rename(m)}>Rename</MenuItem>
                  <MenuItem close={close} icon={Trash2} danger onClick={() => remove(m)}>Delete</MenuItem>
                </>}
              </Menu>
            </span>
          </div>
        );
      })}
      {quota && (
        <div className="quota">
          {formatSize(quota.used)} of {formatSize(quota.limit)} used
          <div className="bar"><div style={{ width: `${pct}%`, background: pct > 90 ? 'var(--danger)' : undefined }} /></div>
        </div>
      )}
    </nav>
  );
}
