import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  RefreshCw, Archive, Trash2, AlertOctagon, MailOpen, Mail, FolderInput, Clock, ChevronLeft, ChevronRight, Star,
  Paperclip, MoreVertical, Inbox, CheckSquare, Square, MinusSquare, ShieldCheck, CalendarClock, X, Send,
} from 'lucide-react';
import { api, qs } from '../api.js';
import { useApp, Menu, MenuItem, Spinner } from './ui.jsx';
import Reader from './Reader.jsx';
import { formatDate, addrLabel, snoozeOptions, folderLabel } from '../util.js';

const keyOf = (m) => `${m.mailbox}:${m.uid}`;

export function useMessageActions() {
  const { toast, refreshBoxes, boxes, prompt } = useApp();
  const run = useCallback(async (fn, msg) => {
    try { await fn(); if (msg) toast(msg); refreshBoxes(); return true; } catch (e) { toast(e.message, { kind: 'error' }); return false; }
  }, [toast, refreshBoxes]);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return useMemo(() => ({
    archive: (items) => run(() => api.post('/api/messages/move', { items, to: '$archive' }), `${plural(items.length, 'message')} archived`),
    trash: (items, permanent) => run(() => api.post('/api/messages/delete', { items, permanent }), permanent ? `${plural(items.length, 'message')} deleted forever` : `${plural(items.length, 'message')} moved to Trash`),
    spam: (items, spam = true) => run(() => api.post('/api/messages/spam', { items, spam }), spam ? `${plural(items.length, 'message')} reported as spam` : `${plural(items.length, 'message')} marked as not spam`),
    flag: (items, add, remove) => run(() => api.post('/api/messages/flags', { items, add, remove })),
    move: (items, to) => run(() => api.post('/api/messages/move', { items, to }), `Moved to ${to.replace(/^\$/, '')}`),
    moveToInbox: (items) => run(() => api.post('/api/messages/move', { items, to: '$inbox' }), 'Moved to Inbox'),
    snooze: (items, until) => run(() => api.post('/api/messages/snooze', { items, until }), `Snoozed until ${new Date(until).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' })}`),
    unsnooze: (items) => run(() => api.post('/api/messages/unsnooze', { items }), 'Moved back to Inbox'),
    pickSnooze: async (items) => {
      const v = await prompt({ title: 'Snooze until', label: 'Date and time', type: 'datetime-local', confirmText: 'Snooze' });
      if (!v) return false;
      const t = new Date(v).getTime();
      if (!(t > Date.now())) { toast('Pick a time in the future', { kind: 'error' }); return false; }
      return run(() => api.post('/api/messages/snooze', { items, until: t }), `Snoozed until ${new Date(t).toLocaleString()}`);
    },
    folders: () => (boxes?.mailboxes || []).filter((m) => m.path !== 'Snoozed'),
  }), [run, boxes, prompt, toast]);
}

export function MoveMenu({ onPick, exclude, button }) {
  const { boxes } = useApp();
  return (
    <Menu title="Move to" button={button || <span className="icon-btn"><FolderInput size={18} /></span>}>
      {(close) => <>
        <div className="menu-label">Move to</div>
        {(boxes?.mailboxes || []).filter((m) => m.path !== exclude && m.path !== 'Snoozed').map((m) => (
          <MenuItem key={m.path} close={close} onClick={() => onPick(m.path)}>{folderLabel(m)}{m.path.includes('/') ? <span className="faint"> ({m.path})</span> : null}</MenuItem>
        ))}
      </>}
    </Menu>
  );
}

export function SnoozeMenu({ onPick, onCustom, button }) {
  return (
    <Menu title="Snooze" button={button || <span className="icon-btn"><Clock size={18} /></span>}>
      {(close) => <>
        <div className="menu-label">Snooze until…</div>
        {snoozeOptions().map((o) => (
          <MenuItem key={o.label} close={close} onClick={() => onPick(o.time)}>
            <span style={{ display: 'flex', justifyContent: 'space-between', gap: 20, width: 220 }}>{o.label}<span className="muted">{new Date(o.time).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span></span>
          </MenuItem>
        ))}
        <div className="menu-sep" />
        <MenuItem close={close} icon={CalendarClock} onClick={onCustom}>Pick date & time</MenuItem>
      </>}
    </Menu>
  );
}

function ScheduledList() {
  const { toast, refreshBoxes } = useApp();
  const [items, setItems] = useState(null);
  const load = useCallback(() => api.get('/api/outbox').then((r) => setItems(r.items)).catch((e) => toast(e.message, { kind: 'error' })), [toast]);
  useEffect(() => { load(); }, [load]);
  const cancel = async (id) => {
    try { await api.post(`/api/outbox/${id}/cancel`); toast('Send cancelled'); load(); refreshBoxes(); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  return (
    <div className="pane-list" style={{ flex: 1 }}>
      <div className="toolbar"><button className="icon-btn" onClick={load} title="Refresh"><RefreshCw size={18} /></button><span className="muted small" style={{ marginLeft: 8 }}>Messages waiting to be sent</span></div>
      <div className="list">
        {items === null ? <div className="empty"><Spinner /></div> : !items.length ? <div className="empty"><CalendarClock size={48} /><div>Nothing scheduled</div></div>
          : items.map((it) => (
            <div key={it.id} className="msg-row" style={{ gridTemplateColumns: '1fr auto auto', cursor: 'default' }}>
              <div className="nowrap"><b>To: {[...it.to, ...it.cc].map(addrLabel).join(', ')}</b> <span className="snippet">— {it.subject || '(no subject)'}</span>
                {it.status === 'failed' && <span className="badge red" style={{ marginLeft: 8 }}>Failed: {it.error}</span>}</div>
              <span className="date-cell"><Send size={14} /> {new Date(it.sendAt).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
              <button className="btn sm" onClick={() => cancel(it.id)}><X size={14} /> Cancel send</button>
            </div>
          ))}
      </div>
    </div>
  );
}

export default function MailView() {
  const { route, navigate, settings, boxes, toast, openCompose } = useApp();
  const actions = useMessageActions();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [checked, setChecked] = useState(new Set());
  const [focus, setFocus] = useState(0);
  const listRef = useRef(null);

  const folder = route.folder;
  const special = boxes?.special || {};
  const isTrash = folder === special.trash; const isJunk = folder === special.junk; const isDrafts = folder === special.drafts;
  const isSnoozed = folder === '$snoozed';
  const page = route.page || 0;
  const pane = settings.readingPane !== 'off';

  const load = useCallback(async (quiet) => {
    if (folder === '$scheduled') return;
    if (!quiet) setLoading(true);
    try {
      const mailbox = folder === '$all' ? 'INBOX' : folder;
      const r = await api.get(`/api/messages?${qs({ mailbox, q: route.q, page, scope: folder === '$all' ? 'all' : undefined })}`);
      setData(r);
    } catch (e) { if (e.status !== 401) toast(e.message, { kind: 'error' }); setData((d) => d || { messages: [], total: 0, page: 0, pageSize: 50 }); }
    setLoading(false);
  }, [folder, route.q, page, toast]);

  useEffect(() => { load(); setChecked(new Set()); }, [load]);
  useEffect(() => {
    const h = () => load(true);
    window.addEventListener('mailflow:reload', h);
    if (folder === 'INBOX' && !route.q) window.addEventListener('mailflow:newmail', h);
    return () => { window.removeEventListener('mailflow:reload', h); window.removeEventListener('mailflow:newmail', h); };
  }, [load, folder, route.q]);

  const messages = data?.messages || [];
  const openKey = route.open ? `${route.open.mailbox}:${route.open.uid}` : null;
  const selectedItems = useMemo(() => messages.filter((m) => checked.has(keyOf(m))).map((m) => ({ mailbox: m.mailbox, uid: m.uid })), [messages, checked]);

  const open = (m) => {
    if (isDrafts || m.flags.draft) { openCompose({ mode: 'draft', mailbox: m.mailbox, uid: m.uid }); return; }
    navigate((r) => ({ ...r, open: { mailbox: m.mailbox, uid: m.uid } }));
    setData((d) => d && { ...d, messages: d.messages.map((x) => (keyOf(x) === keyOf(m) ? { ...x, flags: { ...x.flags, seen: true } } : x)) });
  };
  const closeReader = () => navigate((r) => ({ ...r, open: null }));

  const removeLocal = (items) => {
    const keys = new Set(items.map((i) => `${i.mailbox}:${i.uid}`));
    setData((d) => d && { ...d, total: d.total - keys.size, messages: d.messages.filter((m) => !keys.has(keyOf(m))) });
    setChecked(new Set());
    if (openKey && keys.has(openKey)) {
      const idx = messages.findIndex((m) => keyOf(m) === openKey);
      const next = messages.slice(idx + 1).find((m) => !keys.has(keyOf(m))) || messages.slice(0, idx).reverse().find((m) => !keys.has(keyOf(m)));
      if (next && pane) navigate((r) => ({ ...r, open: { mailbox: next.mailbox, uid: next.uid } }), { replace: true }); else closeReader();
    }
  };
  const setFlagsLocal = (items, patch) => {
    const keys = new Set(items.map((i) => `${i.mailbox}:${i.uid}`));
    setData((d) => d && { ...d, messages: d.messages.map((m) => (keys.has(keyOf(m)) ? { ...m, flags: { ...m.flags, ...patch } } : m)) });
  };

  const act = {
    archive: async (items) => { removeLocal(items); await actions.archive(items); },
    trash: async (items) => { removeLocal(items); await actions.trash(items, isTrash || isJunk); },
    spam: async (items) => { removeLocal(items); await actions.spam(items, !isJunk); },
    read: async (items, seen) => { setFlagsLocal(items, { seen }); await actions.flag(items, seen ? ['seen'] : [], seen ? [] : ['seen']); },
    star: async (items, on) => { setFlagsLocal(items, { flagged: on }); await actions.flag(items, on ? ['flagged'] : [], on ? [] : ['flagged']); if (folder === '$starred' && !on) removeLocal(items); },
    move: async (items, to) => { removeLocal(items); await actions.move(items, to); },
    snooze: async (items, t) => { removeLocal(items); await actions.snooze(items, t); },
    pickSnooze: async (items) => { if (await actions.pickSnooze(items)) removeLocal(items); },
    unsnooze: async (items) => { removeLocal(items); await actions.unsnooze(items); },
    inbox: async (items) => { removeLocal(items); await actions.moveToInbox(items); },
  };

  // Keyboard navigation on the list
  useEffect(() => {
    if (!settings.shortcuts) return undefined;
    const h = (e) => {
      if (e.target.closest('input, textarea, select, [contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return;
      const cur = messages[focus];
      const targetItems = selectedItems.length ? selectedItems : route.open ? [route.open] : cur ? [{ mailbox: cur.mailbox, uid: cur.uid }] : [];
      const k = e.key;
      if (k === 'j' || k === 'ArrowDown') { const n = Math.min(focus + 1, messages.length - 1); setFocus(n); if (route.open && messages[n]) open(messages[n]); }
      else if (k === 'k' || k === 'ArrowUp') { const n = Math.max(focus - 1, 0); setFocus(n); if (route.open && messages[n]) open(messages[n]); }
      else if ((k === 'o' || k === 'Enter') && cur) open(cur);
      else if (k === 'u' && route.open) closeReader();
      else if (k === 'x' && cur) toggle(cur);
      else if (k === 'e' && targetItems.length) act.archive(targetItems);
      else if (k === '#' && targetItems.length) act.trash(targetItems);
      else if (k === '!' && targetItems.length) act.spam(targetItems);
      else if (k === 's' && cur && !route.open) act.star([{ mailbox: cur.mailbox, uid: cur.uid }], !cur.flags.flagged);
      else if (k === 'I' && targetItems.length) act.read(targetItems, true);
      else if (k === 'U' && targetItems.length) act.read(targetItems, false);
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  });
  useEffect(() => { listRef.current?.querySelector('.msg-row.focused')?.scrollIntoView({ block: 'nearest' }); }, [focus]);

  const toggle = (m) => setChecked((s) => { const n = new Set(s); const k = keyOf(m); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const allChecked = messages.length && checked.size === messages.length;
  const someChecked = checked.size > 0;

  if (folder === '$scheduled') return <div className="split no-pane"><ScheduledList /></div>;

  const total = data?.total || 0; const pageSize = data?.pageSize || 50;
  const from = total ? page * pageSize + 1 : 0; const to = Math.min(total, (page + 1) * pageSize);
  const title = route.q ? `Search results${folder !== '$all' ? ` in ${folder}` : ''}` : null;
  const items = selectedItems;
  const anyUnread = messages.some((m) => checked.has(keyOf(m)) && !m.flags.seen);

  return (
    <div className={`split ${pane ? '' : 'no-pane'} ${route.open ? 'has-msg' : ''}`} style={!pane && route.open ? { gridTemplateColumns: '1fr' } : null}>
      {(pane || !route.open) && (
        <section className="pane-list">
          <div className="toolbar">
            <button className="icon-btn" onClick={() => setChecked(allChecked ? new Set() : new Set(messages.map(keyOf)))} title="Select all">
              {allChecked ? <CheckSquare size={18} /> : someChecked ? <MinusSquare size={18} /> : <Square size={18} />}
            </button>
            {!someChecked ? <>
              <button className="icon-btn" onClick={() => load()} title="Refresh"><RefreshCw size={18} /></button>
              {(isTrash || isJunk) && messages.length > 0 && <EmptyFolderButton path={folder} onDone={() => load()} isTrash={isTrash} />}
              {title && <span className="muted small" style={{ marginLeft: 6 }}>{title}</span>}
              {route.q && folder !== '$all' && <button className="btn sm ghost" onClick={() => navigate({ view: 'mail', folder: '$all', q: route.q })}>Search all mail</button>}
            </> : <>
              {isSnoozed ? <button className="icon-btn" title="Unsnooze" onClick={() => act.unsnooze(items)}><Inbox size={18} /></button>
                : (isTrash || isJunk || folder === special.archive) ? <button className="icon-btn" title="Move to Inbox" onClick={() => act.inbox(items)}><Inbox size={18} /></button>
                  : <button className="icon-btn" title="Archive (e)" onClick={() => act.archive(items)}><Archive size={18} /></button>}
              <button className="icon-btn" title={isJunk ? 'Not spam' : 'Report spam (!)'} onClick={() => act.spam(items)}>{isJunk ? <ShieldCheck size={18} /> : <AlertOctagon size={18} />}</button>
              <button className="icon-btn" title={isTrash ? 'Delete forever' : 'Delete (#)'} onClick={() => act.trash(items)}><Trash2 size={18} /></button>
              <span className="sep" />
              <button className="icon-btn" title={anyUnread ? 'Mark as read' : 'Mark as unread'} onClick={() => act.read(items, anyUnread)}>{anyUnread ? <MailOpen size={18} /> : <Mail size={18} />}</button>
              <SnoozeMenu onPick={(t) => act.snooze(items, t)} onCustom={() => act.pickSnooze(items)} />
              <MoveMenu exclude={folder} onPick={(p) => act.move(items, p)} />
              <Menu button={<span className="icon-btn"><MoreVertical size={18} /></span>}>
                {(close) => <>
                  <MenuItem close={close} icon={Star} onClick={() => act.star(items, true)}>Add star</MenuItem>
                  <MenuItem close={close} icon={Star} onClick={() => act.star(items, false)}>Remove star</MenuItem>
                  <MenuItem close={close} icon={MailOpen} onClick={() => act.read(items, true)}>Mark as read</MenuItem>
                  <MenuItem close={close} icon={Mail} onClick={() => act.read(items, false)}>Mark as unread</MenuItem>
                </>}
              </Menu>
              <span className="muted small" style={{ marginLeft: 6 }}>{checked.size} selected</span>
            </>}
            <div className="pager">
              {total > 0 && <span className="hide-sm">{from}–{to} of {total.toLocaleString()}</span>}
              <button className="icon-btn sm" disabled={page === 0} onClick={() => navigate((r) => ({ ...r, page: page - 1, open: null }))}><ChevronLeft size={18} /></button>
              <button className="icon-btn sm" disabled={to >= total} onClick={() => navigate((r) => ({ ...r, page: page + 1, open: null }))}><ChevronRight size={18} /></button>
            </div>
          </div>
          {loading && <div className="loading-bar" />}
          <div className="list" ref={listRef}>
            {!loading && !messages.length && (
              <div className="empty">
                <Inbox size={56} />
                <div style={{ fontSize: 16 }}>{route.q ? 'No messages matched your search' : folder === 'INBOX' ? 'You\'re all caught up' : 'Nothing here'}</div>
              </div>
            )}
            {messages.map((m, i) => (
              <MessageRow key={keyOf(m)} m={m} folder={folder} special={special}
                focused={i === focus} selected={openKey === keyOf(m)} checked={checked.has(keyOf(m))}
                onOpen={() => { setFocus(i); open(m); }} onCheck={() => toggle(m)}
                onStar={() => act.star([{ mailbox: m.mailbox, uid: m.uid }], !m.flags.flagged)}
                onArchive={() => act.archive([{ mailbox: m.mailbox, uid: m.uid }])}
                onTrash={() => act.trash([{ mailbox: m.mailbox, uid: m.uid }])}
                onRead={() => act.read([{ mailbox: m.mailbox, uid: m.uid }], !m.flags.seen)}
                dragItems={() => (checked.has(keyOf(m)) ? selectedItems : [{ mailbox: m.mailbox, uid: m.uid }])}
              />
            ))}
          </div>
        </section>
      )}
      {route.open ? (
        <section className="pane-reader">
          <Reader key={openKey} mailbox={route.open.mailbox} uid={route.open.uid} folder={folder} onClose={closeReader} act={act} />
        </section>
      ) : pane && (
        <section className="pane-reader">
          <div className="empty" style={{ height: '100%' }}><Mail size={56} /><div>{messages.length ? 'Select a message to read it' : ''}</div></div>
        </section>
      )}
    </div>
  );
}

function EmptyFolderButton({ path, onDone, isTrash }) {
  const { confirm, toast, refreshBoxes } = useApp();
  return (
    <button className="btn sm ghost" onClick={async () => {
      if (!await confirm(`Permanently delete every message in ${isTrash ? 'Trash' : 'Spam'}?`, { danger: true, confirmText: 'Empty' })) return;
      try { await api.post('/api/mailboxes/empty', { path }); toast('Folder emptied'); refreshBoxes(); onDone(); } catch (e) { toast(e.message, { kind: 'error' }); }
    }}>Empty {isTrash ? 'Trash' : 'Spam'} now</button>
  );
}

function MessageRow({ m, folder, special, focused, selected, checked, onOpen, onCheck, onStar, onArchive, onTrash, onRead, dragItems }) {
  const showTo = folder === special.sent || folder === special.drafts;
  const who = showTo ? `To: ${m.to.map(addrLabel).join(', ') || '(no recipient)'}` : (m.from.map(addrLabel).join(', ') || '(unknown)');
  return (
    <div className={`msg-row ${m.flags.seen ? '' : 'unread'} ${selected ? 'selected' : ''} ${checked ? 'checked' : ''} ${focused ? 'focused' : ''}`}
      onClick={onOpen} draggable onDragStart={(e) => { e.dataTransfer.setData('application/x-mailflow', JSON.stringify(dragItems())); e.dataTransfer.effectAllowed = 'move'; }}>
      <div className="cb-cell" onClick={(e) => { e.stopPropagation(); onCheck(); }}>
        <button className="icon-btn sm">{checked ? <CheckSquare size={17} color="var(--accent)" /> : <Square size={17} />}</button>
      </div>
      <div className="star-cell" onClick={(e) => { e.stopPropagation(); onStar(); }}>
        <button className="icon-btn sm"><Star size={17} className={`star ${m.flags.flagged ? 'on' : ''}`} /></button>
      </div>
      <div className="from-cell"><span className="nowrap">{who}</span>
        {m.flags.draft && <span className="badge red">Draft</span>}
        {folder === '$all' || folder === '$starred' ? <span className="badge">{m.mailbox === 'INBOX' ? 'Inbox' : m.mailbox}</span> : null}
      </div>
      <div className="subj-cell nowrap">
        <span className="nowrap"><span>{m.subject || '(no subject)'}</span>{m.snippet && <span className="snippet"> — {m.snippet}</span>}</span>
      </div>
      <div className="date-cell">
        {m.hasAttachments && <Paperclip size={14} />}
        {m.snoozedUntil ? <span className="badge orange"><Clock size={11} /> {formatDate(new Date(m.snoozedUntil).toISOString())}</span> : <span className="date-text">{formatDate(m.date)}</span>}
        <span className="row-actions" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn sm" title="Archive" onClick={onArchive}><Archive size={16} /></button>
          <button className="icon-btn sm" title="Delete" onClick={onTrash}><Trash2 size={16} /></button>
          <button className="icon-btn sm" title={m.flags.seen ? 'Mark as unread' : 'Mark as read'} onClick={onRead}>{m.flags.seen ? <Mail size={16} /> : <MailOpen size={16} />}</button>
        </span>
      </div>
    </div>
  );
}
