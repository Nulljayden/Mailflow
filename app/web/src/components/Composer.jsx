import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  X, Minus, Maximize2, Minimize2, Paperclip, Trash2, ChevronDown, Bold, Italic, Underline, Strikethrough, List, ListOrdered,
  Quote, Link2, RemoveFormatting, Indent, Outdent, Type, Palette, CalendarClock, AlertCircle, Building2, User, Clock, Users, AlignLeft, AlignCenter, AlignRight, FileText,
} from 'lucide-react';
import { api } from '../api.js';
import { useApp, Menu, MenuItem, Spinner } from './ui.jsx';
import { formatSize, escapeHtml, addrLabel } from '../util.js';

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

function parseAddresses(text) {
  const out = [];
  for (const part of text.split(/[,;\n]+/)) {
    const s = part.trim();
    if (!s) continue;
    const m = s.match(/^(.*)<([^>]+)>$/);
    if (m) out.push({ name: m[1].trim().replace(/^"|"$/g, ''), address: m[2].trim().toLowerCase() });
    else out.push({ name: '', address: s.toLowerCase() });
  }
  return out;
}

function RecipientInput({ value, onChange, autoFocus, myDomains }) {
  const [text, setText] = useState('');
  const [sugg, setSugg] = useState([]);
  const [hi, setHi] = useState(0);
  const inputRef = useRef(null);
  const timer = useRef(null);

  useEffect(() => {
    clearTimeout(timer.current);
    const q = text.trim();
    if (!q) { setSugg([]); return undefined; }
    timer.current = setTimeout(() => {
      api.get(`/api/suggest?q=${encodeURIComponent(q)}`).then((r) => { setSugg(r.items.filter((s) => !value.find((v) => v.address === s.email))); setHi(0); }).catch(() => {});
    }, 120);
    return () => clearTimeout(timer.current);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (list) => {
    const add = list.filter((a) => a.address && !value.find((v) => v.address === a.address));
    if (add.length) onChange([...value, ...add]);
    setText(''); setSugg([]);
  };
  const pick = (s) => commit([{ name: s.name, address: s.email }]);
  const onKey = (e) => {
    if (sugg.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : -1) + sugg.length) % sugg.length); return; }
    if ((e.key === 'Enter' || e.key === 'Tab') && sugg.length && text.trim()) { e.preventDefault(); pick(sugg[hi]); return; }
    if ((e.key === 'Enter' || e.key === ',' || e.key === ';' || (e.key === 'Tab' && text.trim())) && text.trim()) { e.preventDefault(); commit(parseAddresses(text)); return; }
    if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
    if (e.key === 'Escape') setSugg([]);
  };
  const isInternal = (a) => myDomains.includes(a.address.split('@')[1]);

  return (
    <div className="chips" onClick={() => inputRef.current?.focus()}>
      {value.map((a) => (
        <span key={a.address} className={`chip ${!EMAIL_RE.test(a.address) ? 'bad' : isInternal(a) ? 'internal' : ''}`} title={a.address}>
          {isInternal(a) && <Building2 size={12} />}
          <span className="nowrap" style={{ maxWidth: 220 }}>{a.name || a.address}</span>
          <button onClick={(e) => { e.stopPropagation(); onChange(value.filter((v) => v !== a)); }} aria-label="Remove"><X size={12} /></button>
        </span>
      ))}
      <input ref={inputRef} className="plain" style={{ border: 'none', outline: 'none', background: 'transparent', flex: 1, minWidth: 120, height: 30 }}
        value={text} autoFocus={autoFocus} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
        onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/[,;\n]/.test(t)) { e.preventDefault(); commit(parseAddresses(t)); } }}
        onBlur={() => setTimeout(() => { if (text.trim()) commit(parseAddresses(text)); setSugg([]); }, 150)} />
      {sugg.length > 0 && (
        <div className="suggest">
          {sugg.map((s, i) => (
            <div key={s.email} className={`suggest-item ${i === hi ? 'on' : ''}`} onMouseDown={(e) => { e.preventDefault(); pick(s); }}>
              {s.kind === 'directory' ? <Building2 size={16} color="var(--accent)" /> : s.kind === 'group' ? <Users size={16} color="var(--accent)" /> : s.kind === 'recent' ? <Clock size={16} /> : <User size={16} />}
              <div className="grow"><div className="nowrap">{s.name || s.email}</div><div className="muted small nowrap">{s.email}</div></div>
              <span className="badge">{{ directory: 'Directory', group: 'Group', alias: 'Alias', contact: 'Contact', recent: 'Recent' }[s.kind]}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const exec = (cmd, val) => document.execCommand(cmd, false, val);
const COLORS = ['#000000', '#5f6368', '#d93025', '#e37400', '#188038', '#1a73e8', '#9334e6', '#c5221f'];

export function EditorToolbar({ editorRef }) {
  const { prompt } = useApp();
  const keep = (e) => e.preventDefault();
  const btn = (Icon, title, fn) => <button type="button" className="icon-btn sm" title={title} onMouseDown={keep} onClick={() => { editorRef.current?.focus(); fn(); }}><Icon size={16} /></button>;
  return (
    <div className="editor-toolbar">
      <Menu up align="left" button={<span className="icon-btn sm" title="Text size" onMouseDown={keep}><Type size={16} /></span>}>
        {(close) => [['Small', 2], ['Normal', 3], ['Large', 5], ['Huge', 6]].map(([l, v]) => <MenuItem key={l} close={close} onClick={() => { editorRef.current?.focus(); exec('fontSize', v); }}>{l}</MenuItem>)}
      </Menu>
      {btn(Bold, 'Bold (Ctrl+B)', () => exec('bold'))}
      {btn(Italic, 'Italic (Ctrl+I)', () => exec('italic'))}
      {btn(Underline, 'Underline (Ctrl+U)', () => exec('underline'))}
      {btn(Strikethrough, 'Strikethrough', () => exec('strikeThrough'))}
      <Menu up align="left" button={<span className="icon-btn sm" title="Text colour" onMouseDown={keep}><Palette size={16} /></span>}>
        {(close) => <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 28px)', gap: 6, padding: 4 }}>
          {COLORS.map((c) => <button key={c} onMouseDown={keep} onClick={() => { editorRef.current?.focus(); exec('foreColor', c); close(); }} style={{ width: 28, height: 28, borderRadius: 6, border: '1px solid var(--border)', background: c, cursor: 'pointer' }} />)}
        </div>}
      </Menu>
      {btn(AlignLeft, 'Align left', () => exec('justifyLeft'))}
      {btn(AlignCenter, 'Center', () => exec('justifyCenter'))}
      {btn(AlignRight, 'Align right', () => exec('justifyRight'))}
      {btn(List, 'Bulleted list', () => exec('insertUnorderedList'))}
      {btn(ListOrdered, 'Numbered list', () => exec('insertOrderedList'))}
      {btn(Outdent, 'Decrease indent', () => exec('outdent'))}
      {btn(Indent, 'Increase indent', () => exec('indent'))}
      {btn(Quote, 'Quote', () => exec('formatBlock', 'blockquote'))}
      {btn(Link2, 'Insert link', async () => {
        const sel = window.getSelection(); const range = sel.rangeCount ? sel.getRangeAt(0) : null;
        const url = await prompt({ title: 'Insert link', label: 'Web address or email', initial: 'https://' });
        if (!url) return;
        editorRef.current?.focus();
        if (range) { sel.removeAllRanges(); sel.addRange(range); }
        const href = /^[^\s@]+@[^\s@]+$/.test(url) ? `mailto:${url}` : /^(https?|mailto):/i.test(url) ? url : `https://${url}`;
        if (range && !range.collapsed) exec('createLink', href); else exec('insertHTML', `<a href="${escapeHtml(href)}">${escapeHtml(url)}</a>`);
      })}
      {btn(RemoveFormatting, 'Remove formatting', () => exec('removeFormat'))}
    </div>
  );
}

function scheduleOptions() {
  const at = (days, h) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d; };
  const mon = at(((8 - new Date().getDay()) % 7) || 7, 8);
  return [{ label: 'Tomorrow morning', d: at(1, 8) }, { label: 'Tomorrow afternoon', d: at(1, 13) }, { label: 'Monday morning', d: mon }];
}

export default function Composer({ init, min, onMin, onClose }) {
  const { me, settings, toast, openCompose, refreshBoxes, prompt, confirm } = useApp();
  const [loading, setLoading] = useState(!!init.mode);
  const [from, setFrom] = useState(settings.defaultFrom || me.user.email);
  const [to, setTo] = useState(init.to || []);
  const [cc, setCc] = useState(init.cc || []);
  const [bcc, setBcc] = useState(init.bcc || []);
  const [showCc, setShowCc] = useState(!!init.cc?.length);
  const [showBcc, setShowBcc] = useState(!!init.bcc?.length);
  const [subject, setSubject] = useState(init.subject || '');
  const [attachments, setAttachments] = useState(init.attachments || []);
  const [uploading, setUploading] = useState(0);
  const [max, setMax] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const [priority, setPriority] = useState('normal');
  const [receipt, setReceipt] = useState(false);
  const [saved, setSaved] = useState(null);
  const meta = useRef({ inReplyTo: null, references: [], replyRef: null, forwardRef: null, draftRef: null });
  const editorRef = useRef(null);
  const fileRef = useRef(null);
  const dirty = useRef(false);
  const closed = useRef(false);

  const signatureHtml = settings.signature ? `<div class="mf-signature">-- <br>${settings.signature}</div>` : '';

  useEffect(() => {
    const setBody = (html) => { if (editorRef.current) editorRef.current.innerHTML = html; };
    if (!init.mode) { setBody(init.html ?? `<p><br></p>${signatureHtml ? `<p><br></p>${signatureHtml}` : ''}`); return; }
    api.get(`/api/compose?mode=${init.mode}&mailbox=${encodeURIComponent(init.mailbox)}&uid=${init.uid}`).then((d) => {
      if (d.from) setFrom(d.from);
      setTo(d.to); setCc(d.cc); setBcc(d.bcc || []); setShowCc(d.cc.length > 0); setShowBcc((d.bcc || []).length > 0);
      setSubject(d.subject); setAttachments(d.attachments);
      meta.current = { inReplyTo: d.inReplyTo, references: d.references, replyRef: d.replyRef, forwardRef: d.forwardRef, draftRef: d.draftRef };
      const sig = ['reply', 'replyall', 'forward'].includes(init.mode) && settings.signatureOnReplies && signatureHtml ? `<p><br></p>${signatureHtml}` : '';
      setLoading(false);
      setTimeout(() => {
        setBody(d.html.replace(/^<p><br><\/p>/, `<p><br></p>${sig}`));
        const el = editorRef.current;
        if (el && init.mode !== 'draft') { el.focus(); const r = document.createRange(); r.setStart(el, 0); r.collapse(true); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); }
      }, 0);
    }).catch((e) => { toast(e.message, { kind: 'error' }); onClose(); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const payload = useCallback(() => ({
    from, to, cc, bcc, subject, html: editorRef.current?.innerHTML || '',
    attachments: attachments.map((a) => (a.type === 'ref' ? { type: 'ref', mailbox: a.mailbox, uid: a.uid, index: a.index } : { type: 'upload', id: a.id })),
    priority, requestReceipt: receipt, ...meta.current,
  }), [from, to, cc, bcc, subject, attachments, priority, receipt]);

  const saveDraft = useCallback(async (quiet = true) => {
    if (closed.current) return;
    try {
      const r = await api.post('/api/drafts', payload());
      // Drafts are a new message each save: attachments carried over from an older draft must now point at the new one.
      setAttachments((list) => list.map((a) => (a.type === 'ref' && meta.current.draftRef && a.mailbox === meta.current.draftRef.mailbox && a.uid === meta.current.draftRef.uid ? { ...a, uid: r.draftRef.uid } : a)));
      meta.current.draftRef = r.draftRef; dirty.current = false; setSaved(new Date());
      if (!quiet) toast('Draft saved');
      refreshBoxes();
    } catch (e) { if (!quiet) toast(e.message, { kind: 'error' }); }
  }, [payload, toast, refreshBoxes]);

  useEffect(() => { dirty.current = true; }, [to, cc, bcc, subject, attachments, from]);
  useEffect(() => {
    const t = setInterval(() => { if (dirty.current && !sending && !loading && (to.length || subject || editorRef.current?.innerText.trim().length > 20)) saveDraft(); }, 15000);
    return () => clearInterval(t);
  }, [saveDraft, sending, loading, to.length, subject]);

  const upload = async (files) => {
    const list = [...files];
    if (!list.length) return;
    const total = [...attachments, ...list].reduce((s, f) => s + (f.size || 0), 0);
    if (total > me.server.maxMessageMb * 1048576) { toast(`Attachments are limited to ${me.server.maxMessageMb} MB in total`, { kind: 'error' }); return; }
    setUploading((n) => n + list.length);
    try {
      const fd = new FormData();
      list.forEach((f) => fd.append('files', f));
      const r = await api.post('/api/uploads', fd);
      setAttachments((a) => [...a, ...r.files.map((f) => ({ ...f, type: 'upload' }))]);
    } catch (e) { toast(e.message, { kind: 'error' }); }
    setUploading((n) => n - list.length);
  };

  const send = async (sendAt) => {
    const all = [...to, ...cc, ...bcc];
    if (!all.length) { toast('Add at least one recipient', { kind: 'error' }); return; }
    const bad = all.find((a) => !EMAIL_RE.test(a.address));
    if (bad) { toast(`"${bad.address}" doesn't look like an email address`, { kind: 'error' }); return; }
    if (!subject.trim() && !await confirm('Send this message without a subject?', { confirmText: 'Send anyway' })) return;
    const text = editorRef.current?.innerText || '';
    if (/\b(attach(ed|ment)|enclosed)\b/i.test(text.split(/On .* wrote:/)[0]) && !attachments.length && !await confirm('You mentioned an attachment but didn\'t attach any files. Send anyway?', { title: 'Forgot an attachment?', confirmText: 'Send anyway' })) return;
    setSending(true);
    const body = payload();
    try {
      const r = await api.post('/api/send', { ...body, sendAt });
      closed.current = true;
      onClose();
      const reopen = () => openCompose({ to, cc, bcc, subject, html: body.html, attachments });
      if (sendAt) toast(`Scheduled for ${new Date(sendAt).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, { action: { label: 'Undo', fn: async () => { try { await api.post(`/api/outbox/${r.id}/cancel`); reopen(); } catch (e) { toast(e.message, { kind: 'error' }); } } } });
      else {
        const wait = Math.max(r.sendAt - Date.now(), 0);
        if (wait > 500) {
          toast('Sending…', { timeout: wait, action: { label: 'Undo', fn: async () => { try { await api.post(`/api/outbox/${r.id}/cancel`); toast('Sending undone'); reopen(); } catch (e) { toast(e.message, { kind: 'error' }); } } } });
          setTimeout(() => { toast('Message sent'); refreshBoxes(); }, wait + 1500);
        } else { toast('Message sent'); setTimeout(refreshBoxes, 1500); }
      }
    } catch (e) { toast(e.message, { kind: 'error' }); setSending(false); }
  };

  const schedule = async (d) => {
    if (d) return send(d.getTime());
    const v = await prompt({ title: 'Schedule send', label: 'Date and time', type: 'datetime-local', confirmText: 'Schedule send' });
    if (!v) return undefined;
    const t = new Date(v).getTime();
    if (!(t > Date.now())) { toast('Pick a time in the future', { kind: 'error' }); return undefined; }
    return send(t);
  };

  const discard = async () => {
    closed.current = true;
    if (meta.current.draftRef) { try { await api.post('/api/messages/delete', { items: [meta.current.draftRef], permanent: true }); refreshBoxes(); } catch { /* ignore */ } }
    onClose();
    toast('Draft discarded');
  };
  const closeAndSave = async () => {
    const hasContent = to.length || subject || (editorRef.current?.innerText || '').replace(/\s|--/g, '').length > (settings.signature ? 40 : 0);
    if (hasContent && dirty.current) { await saveDraft(true); toast('Saved to Drafts'); }
    closed.current = true;
    onClose();
  };

  const title = subject || (init.mode === 'reply' || init.mode === 'replyall' ? 'Reply' : init.mode === 'forward' ? 'Forward' : 'New message');
  return (
    <div className={`composer ${min ? 'min' : ''} ${max && !min ? 'max' : ''}`} style={{ position: max && !min ? 'fixed' : 'relative' }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragging(false); upload(e.dataTransfer.files); } }}>
      <div className="composer-head" onClick={() => onMin(!min)}>
        <span className="grow nowrap">{title}</span>
        <button className="icon-btn sm" onClick={(e) => { e.stopPropagation(); onMin(!min); }} title="Minimise"><Minus size={16} /></button>
        <button className="icon-btn sm hide-mobile" onClick={(e) => { e.stopPropagation(); setMax(!max); onMin(false); }} title="Full screen">{max ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
        <button className="icon-btn sm" onClick={(e) => { e.stopPropagation(); closeAndSave(); }} title="Save & close"><X size={16} /></button>
      </div>
      {!min && <>
        {dragging && <div className="drop-overlay">Drop files to attach</div>}
        {loading ? <div className="empty"><Spinner /></div> : <>
          <div className="composer-fields">
            {me.sendAs.length > 1 && (
              <div className="cfield"><span className="lbl">From</span>
                <select className="plain" value={from} onChange={(e) => setFrom(e.target.value)}>
                  {me.sendAs.map((a) => <option key={a} value={a}>{settings.displayName} &lt;{a}&gt;</option>)}
                </select>
              </div>
            )}
            <div className="cfield"><span className="lbl">To</span>
              <RecipientInput value={to} onChange={setTo} autoFocus={!init.mode && !init.to?.length} myDomains={me.server.domains} />
              <span className="muted small" style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {!showCc && <span onClick={() => setShowCc(true)}>Cc </span>}{!showBcc && <span onClick={() => setShowBcc(true)}> Bcc</span>}
              </span>
            </div>
            {showCc && <div className="cfield"><span className="lbl">Cc</span><RecipientInput value={cc} onChange={setCc} myDomains={me.server.domains} /></div>}
            {showBcc && <div className="cfield"><span className="lbl">Bcc</span><RecipientInput value={bcc} onChange={setBcc} myDomains={me.server.domains} /></div>}
            <div className="cfield"><input className="plain" placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} /></div>
          </div>
          <div ref={editorRef} className="editor" contentEditable suppressContentEditableWarning data-placeholder="Write your message…"
            onInput={() => { dirty.current = true; }}
            onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); } }}
            onPaste={(e) => {
              const files = [...(e.clipboardData?.files || [])];
              if (files.length && !files.every((f) => f.type.startsWith('image/'))) { e.preventDefault(); upload(files); }
            }} />
          {(attachments.length > 0 || uploading > 0) && (
            <div className="composer-attachments">
              {attachments.map((a, i) => (
                <span key={`${a.id || a.uid}-${a.index ?? i}`} className="chip" title={a.filename}>
                  <Paperclip size={12} /><span className="nowrap" style={{ maxWidth: 180 }}>{a.filename}</span><span className="muted small">{formatSize(a.size)}</span>
                  <button onClick={() => setAttachments((l) => l.filter((x) => x !== a))}><X size={12} /></button>
                </span>
              ))}
              {uploading > 0 && <span className="chip"><Spinner /> Uploading…</span>}
            </div>
          )}
          <EditorToolbar editorRef={editorRef} />
          <div className="composer-foot">
            <div className="send-group">
              <button className="btn primary" onClick={() => send()} disabled={sending || uploading > 0} title="Send (Ctrl+Enter)">Send</button>
              <Menu up align="left" button={<button className="btn primary" disabled={sending} title="More send options"><ChevronDown size={16} /></button>}>
                {(close) => <>
                  <div className="menu-label">Schedule send</div>
                  {scheduleOptions().map((o) => <MenuItem key={o.label} close={close} icon={CalendarClock} onClick={() => schedule(o.d)}>
                    <span style={{ display: 'flex', justifyContent: 'space-between', gap: 20, width: 240 }}>{o.label}<span className="muted">{o.d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span></span>
                  </MenuItem>)}
                  <MenuItem close={close} icon={CalendarClock} onClick={() => schedule()}>Pick date & time…</MenuItem>
                </>}
              </Menu>
            </div>
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
            <button className="icon-btn" title="Attach files" onClick={() => fileRef.current?.click()}><Paperclip size={18} /></button>
            <Menu up align="left" button={<span className="icon-btn" title="Options"><FileText size={18} /></span>}>
              {(close) => <>
                <MenuItem close={close} icon={AlertCircle} onClick={() => setPriority(priority === 'high' ? 'normal' : 'high')}>{priority === 'high' ? '✓ ' : ''}High importance</MenuItem>
                <MenuItem close={close} icon={FileText} onClick={() => setReceipt(!receipt)}>{receipt ? '✓ ' : ''}Request read receipt</MenuItem>
                <MenuItem close={close} icon={FileText} onClick={() => saveDraft(false)}>Save draft now</MenuItem>
              </>}
            </Menu>
            {priority === 'high' && <span className="badge red">Important</span>}
            <span className="grow" />
            {saved && <span className="faint small hide-mobile">Saved {saved.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>}
            <button className="icon-btn" title="Discard draft" onClick={discard}><Trash2 size={18} /></button>
          </div>
        </>}
      </>}
    </div>
  );
}


