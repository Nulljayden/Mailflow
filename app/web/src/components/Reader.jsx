import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, Archive, Trash2, AlertOctagon, Mail, Reply, ReplyAll, Forward, MoreVertical, Printer, FileCode, Download,
  Star, Paperclip, ImageOff, ShieldCheck, ShieldAlert, Building2, Inbox, ChevronDown, ChevronUp, FileText, Clock, UserPlus,
} from 'lucide-react';
import { api, qs } from '../api.js';
import { useApp, Menu, MenuItem, Avatar, Spinner } from './ui.jsx';
import { MoveMenu, SnoozeMenu } from './MailView.jsx';
import { formatDate, formatSize, addrFull, addrLabel } from '../util.js';

/** Renders sanitized email HTML in a sandboxed iframe (no scripts) that grows to fit its content. */
function HtmlBody({ html, dark }) {
  const ref = useRef(null);
  const [h, setH] = useState(80);
  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank">
<style>html,body{margin:0;padding:0;background:#fff;color:#222;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;word-wrap:break-word;overflow-wrap:anywhere}
body{padding:4px 2px}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}blockquote{margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex}
img[data-blocked-src]{display:inline-block;min-width:16px;min-height:16px;background:#eee}</style></head><body>${html}</body></html>`;
  useEffect(() => {
    const f = ref.current;
    if (!f) return undefined;
    let ro;
    const fit = () => { try { const b = f.contentDocument?.documentElement; if (b) setH(Math.max(b.scrollHeight, 40) + 4); } catch { /* ignore */ } };
    const onLoad = () => {
      fit();
      try {
        ro = new ResizeObserver(fit); ro.observe(f.contentDocument.body);
        f.contentDocument.querySelectorAll('img').forEach((img) => img.addEventListener('load', fit));
      } catch { /* ignore */ }
    };
    f.addEventListener('load', onLoad);
    return () => { f.removeEventListener('load', onLoad); ro?.disconnect(); };
  }, [html]);
  return <iframe ref={ref} className="msg-frame" title="Message" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcDoc={doc} style={{ height: h, filter: dark ? 'none' : undefined }} />;
}

function AuthBadges({ msg }) {
  const a = msg.auth || {};
  if (msg.internal) return <span className="badge blue" title="Sent by someone on this server"><Building2 size={11} /> Internal</span>;
  if (!a.spf && !a.dkim && !a.dmarc) return null;
  const good = a.dmarc === 'pass' || (a.dkim === 'pass' && a.spf === 'pass');
  const bad = a.dmarc === 'fail' || (a.dkim === 'fail' && a.spf === 'fail');
  const title = `SPF: ${a.spf || '—'}  DKIM: ${a.dkim || '—'}  DMARC: ${a.dmarc || '—'}`;
  if (good) return <span className="badge green" title={title}><ShieldCheck size={11} /> Verified sender</span>;
  if (bad) return <span className="badge red" title={title}><ShieldAlert size={11} /> Unverified sender</span>;
  return null;
}

function AttachmentChip({ msg, a }) {
  const base = `/api/attachment?${qs({ mailbox: msg.mailbox, uid: msg.uid, index: a.index })}`;
  const isImg = /^image\/(png|jpe?g|gif|webp)$/i.test(a.contentType);
  const previewable = isImg || a.contentType === 'application/pdf';
  return (
    <div className="att">
      {isImg ? <img className="thumb" src={`${base}&inline=1`} alt="" /> : <FileText size={28} color="var(--muted)" />}
      <div className="grow">
        <div className="att-name nowrap" title={a.filename}>{a.filename}</div>
        <div className="muted small">{formatSize(a.size)}</div>
      </div>
      {previewable && <a className="icon-btn sm" href={`${base}&preview=1`} target="_blank" rel="noreferrer" title="Preview"><FileText size={15} /></a>}
      <a className="icon-btn sm" href={base} title="Download"><Download size={15} /></a>
    </div>
  );
}

function MessageCard({ summary, full: initialFull, expanded: initialExpanded, onReply, isLast }) {
  const { settings, toast, me } = useApp();
  const [full, setFull] = useState(initialFull || null);
  const [expanded, setExpanded] = useState(initialExpanded);
  const [showDetails, setShowDetails] = useState(false);
  const [images, setImages] = useState(false);
  const msg = full || summary;

  useEffect(() => {
    if (!expanded || (full && !images) || (full && images && !full.blockedImages)) return;
    api.get(`/api/message?${qs({ mailbox: summary.mailbox, uid: summary.uid, images: images ? 1 : undefined })}`).then(setFull).catch((e) => toast(e.message, { kind: 'error' }));
  }, [expanded, images]); // eslint-disable-line react-hooks/exhaustive-deps

  const dark = document.documentElement.dataset.theme === 'dark';
  const from = msg.from?.[0];
  const saveContact = async () => {
    try { await api.post('/api/contacts', { name: from.name, email: from.address }); toast(`${addrLabel(from)} added to contacts`); } catch (e) { toast(e.message, { kind: 'error' }); }
  };

  if (!expanded) {
    return (
      <div className="msg-card collapsed" onClick={() => setExpanded(true)}>
        <div className="msg-head">
          <Avatar addr={from} />
          <div className="msg-meta"><div className="row"><span className="who nowrap">{addrLabel(from)}</span><span className="grow" /><span className="muted small">{formatDate(msg.date)}</span></div>
            <div className="muted nowrap small">{msg.snippet || ''}</div></div>
        </div>
      </div>
    );
  }
  return (
    <div className="msg-card">
      <div className="msg-head">
        <Avatar addr={from} />
        <div className="msg-meta">
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="who">{from?.name || from?.address}</span>
            {from?.name && <span className="addr">&lt;{from.address}&gt;</span>}
            {full && <AuthBadges msg={full} />}
            <span className="grow" />
            <span className="muted small" title={formatDate(msg.date, { full: true })}>{formatDate(msg.date, { full: true })}</span>
            {full && <>
              <button className="icon-btn sm" title="Reply" onClick={() => onReply('reply', msg)}><Reply size={16} /></button>
              <Menu button={<span className="icon-btn sm"><MoreVertical size={16} /></span>}>
                {(close) => <>
                  <MenuItem close={close} icon={Reply} onClick={() => onReply('reply', msg)}>Reply</MenuItem>
                  <MenuItem close={close} icon={ReplyAll} onClick={() => onReply('replyall', msg)}>Reply all</MenuItem>
                  <MenuItem close={close} icon={Forward} onClick={() => onReply('forward', msg)}>Forward</MenuItem>
                  <MenuItem close={close} icon={FileText} onClick={() => onReply('edit', msg)}>Edit as new</MenuItem>
                  <div className="menu-sep" />
                  {from && from.address !== me.user.email && <MenuItem close={close} icon={UserPlus} onClick={saveContact}>Add sender to contacts</MenuItem>}
                  <MenuItem close={close} icon={FileCode} onClick={() => window.open(`/api/message/raw?${qs({ mailbox: msg.mailbox, uid: msg.uid })}`, '_blank')}>Show original</MenuItem>
                  <MenuItem close={close} icon={Download} onClick={() => { window.location.href = `/api/message/raw?${qs({ mailbox: msg.mailbox, uid: msg.uid, download: 1 })}`; }}>Download message (.eml)</MenuItem>
                </>}
              </Menu>
            </>}
          </div>
          <div className="muted small" style={{ cursor: 'pointer' }} onClick={() => setShowDetails((s) => !s)}>
            to {[...(msg.to || []), ...(msg.cc || [])].map((a) => (a.address === me.user.email ? 'me' : addrLabel(a))).join(', ') || 'undisclosed recipients'} {showDetails ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </div>
          {showDetails && full && (
            <div className="details-grid">
              <span>from:</span><span>{full.from.map(addrFull).join(', ')}</span>
              {full.replyTo?.length > 0 && <><span>reply-to:</span><span>{full.replyTo.map(addrFull).join(', ')}</span></>}
              <span>to:</span><span>{full.to.map(addrFull).join(', ') || '—'}</span>
              {full.cc.length > 0 && <><span>cc:</span><span>{full.cc.map(addrFull).join(', ')}</span></>}
              {full.bcc.length > 0 && <><span>bcc:</span><span>{full.bcc.map(addrFull).join(', ')}</span></>}
              <span>date:</span><span>{formatDate(full.date, { full: true })}</span>
              <span>subject:</span><span>{full.subject}</span>
              {(full.auth?.spf || full.auth?.dkim) && <><span>security:</span><span>SPF {full.auth.spf || '—'} · DKIM {full.auth.dkim || '—'} · DMARC {full.auth.dmarc || '—'}</span></>}
            </div>
          )}
        </div>
      </div>
      {!full ? <div style={{ margin: '20px 0 0 54px' }}><Spinner /></div> : <>
        {full.spam && <div className="banner danger"><AlertOctagon size={16} /> This message was flagged as spam. Be careful with links and attachments.</div>}
        {full.auth?.dmarc === 'fail' && !full.spam && <div className="banner warn"><ShieldAlert size={16} /> This message failed sender verification - it may not really be from {from?.address}.</div>}
        {full.blockedImages > 0 && !images && (
          <div className="banner"><ImageOff size={16} /><span className="grow">Images are hidden to protect your privacy.</span>
            <button className="btn sm" onClick={() => setImages(true)}>Show images</button></div>
        )}
        {full.listUnsubscribe && <div className="banner"><Mail size={16} /><span className="grow">This is a mailing list.</span>
          {/^https?:/.test(full.listUnsubscribe) ? <a className="btn sm" href={full.listUnsubscribe} target="_blank" rel="noreferrer">Unsubscribe</a>
            : <span className="muted small">Unsubscribe: {full.listUnsubscribe}</span>}</div>}
        <div className="msg-body">
          {full.html ? <HtmlBody html={full.html} dark={dark} /> : <div className="msg-text">{full.text}</div>}
        </div>
        {full.attachments.length > 0 && <>
          <div className="row muted small" style={{ margin: '18px 0 0 54px' }}><Paperclip size={14} /> {full.attachments.length} attachment{full.attachments.length > 1 ? 's' : ''}</div>
          <div className="attachments">{full.attachments.map((a) => <AttachmentChip key={a.index} msg={full} a={a} />)}</div>
        </>}
        {isLast && (
          <div className="reply-bar">
            <button className="btn" onClick={() => onReply('reply', msg)}><Reply size={16} /> Reply</button>
            {(full.to.length + full.cc.length > 1) && <button className="btn" onClick={() => onReply('replyall', msg)}><ReplyAll size={16} /> Reply all</button>}
            <button className="btn" onClick={() => onReply('forward', msg)}><Forward size={16} /> Forward</button>
          </div>
        )}
      </>}
    </div>
  );
}

export default function Reader({ mailbox, uid, folder, onClose, act }) {
  const { settings, openCompose, toast, boxes, refreshBoxes } = useApp();
  const [msg, setMsg] = useState(null);
  const [thread, setThread] = useState(null);
  const [error, setError] = useState(null);
  const special = boxes?.special || {};

  useEffect(() => {
    let alive = true;
    api.get(`/api/message?${qs({ mailbox, uid })}`).then(async (m) => {
      if (!alive) return;
      setMsg(m); refreshBoxes();
      if (settings.conversationView && (m.references.length || m.inReplyTo || m.messageId)) {
        const ids = [...m.references, m.inReplyTo, m.messageId].filter(Boolean);
        try {
          const t = await api.get(`/api/message/thread?${qs({ mailbox, ids: [...new Set(ids)].join(' ') })}`);
          if (alive) setThread(t.messages.filter((x) => !(x.mailbox === mailbox && x.uid === uid)));
        } catch { /* conversation is optional */ }
      }
    }).catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [mailbox, uid]); // eslint-disable-line react-hooks/exhaustive-deps

  const reply = (mode, m) => openCompose({ mode, mailbox: m.mailbox, uid: m.uid });
  useEffect(() => {
    if (!settings.shortcuts || !msg) return undefined;
    const h = (e) => {
      if (e.target.closest('input, textarea, select, [contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'r') { e.preventDefault(); reply('reply', msg); } else if (e.key === 'a') { e.preventDefault(); reply('replyall', msg); } else if (e.key === 'f') { e.preventDefault(); reply('forward', msg); } else if (e.key === 's') { e.preventDefault(); toggleStar(); }
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  });

  if (error) return <div className="empty">{error}<button className="btn" onClick={onClose}>Back</button></div>;
  if (!msg) return <div className="reader"><div className="loading-bar" /></div>;

  const item = [{ mailbox, uid }];
  const isTrash = mailbox === special.trash; const isJunk = mailbox === special.junk;
  const toggleStar = async () => { const on = !msg.flags.flagged; setMsg({ ...msg, flags: { ...msg.flags, flagged: on } }); await act.star(item, on); };
  // Earlier messages in the conversation (from Inbox/Sent/Archive) shown collapsed above the opened one.
  const earlier = (thread || []).filter((t) => new Date(t.date) <= new Date(msg.date));
  const later = (thread || []).filter((t) => new Date(t.date) > new Date(msg.date));

  return (
    <div className="reader">
      <div className="toolbar">
        <button className="icon-btn" title="Back (u)" onClick={onClose}><ArrowLeft size={18} /></button>
        {folder === '$snoozed' ? <button className="icon-btn" title="Unsnooze" onClick={() => act.unsnooze(item)}><Inbox size={18} /></button>
          : (isTrash || isJunk || mailbox === special.archive) ? <button className="icon-btn" title="Move to Inbox" onClick={() => act.inbox(item)}><Inbox size={18} /></button>
            : <button className="icon-btn" title="Archive (e)" onClick={() => act.archive(item)}><Archive size={18} /></button>}
        <button className="icon-btn" title={isJunk ? 'Not spam' : 'Report spam (!)'} onClick={() => act.spam(item)}>{isJunk ? <ShieldCheck size={18} /> : <AlertOctagon size={18} />}</button>
        <button className="icon-btn" title={isTrash ? 'Delete forever' : 'Delete (#)'} onClick={() => act.trash(item)}><Trash2 size={18} /></button>
        <span className="sep" />
        <button className="icon-btn" title="Mark as unread" onClick={() => { act.read(item, false); onClose(); }}><Mail size={18} /></button>
        <SnoozeMenu onPick={(t) => act.snooze(item, t)} onCustom={() => act.pickSnooze(item)} button={<span className="icon-btn" title="Snooze"><Clock size={18} /></span>} />
        <MoveMenu exclude={mailbox} onPick={(p) => act.move(item, p)} />
        <button className="icon-btn" title="Star (s)" onClick={toggleStar}><Star size={18} className={`star ${msg.flags.flagged ? 'on' : ''}`} /></button>
        <span className="grow" />
        <button className="icon-btn hide-sm" title="Print" onClick={() => window.print()}><Printer size={18} /></button>
      </div>
      <div className="reader-scroll">
        <h1>{msg.subject || '(no subject)'}{msg.priority === 'high' && <span className="badge red" style={{ marginLeft: 10, verticalAlign: 'middle' }}>Important</span>}</h1>
        {earlier.map((t) => <MessageCard key={`${t.mailbox}:${t.uid}`} summary={t} expanded={false} onReply={reply} />)}
        <MessageCard summary={msg} full={msg} expanded onReply={reply} isLast={!later.length} />
        {later.map((t, i) => <MessageCard key={`${t.mailbox}:${t.uid}`} summary={t} expanded={false} onReply={reply} isLast={i === later.length - 1} />)}
      </div>
    </div>
  );
}
