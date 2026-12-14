// Composing, drafts, sending (with undo + scheduling) and uploads.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { config } from '../config.js';
import { db, now } from '../db.js';
import { withMailbox, specialFolders, ensureFolder } from '../imap.js';
import { userSettings, sendAsAddresses, validEmail, getUser } from '../directory.js';
import { loadParsed, sanitizeEmailHtml, addrList } from './mail.js';
import { log } from '../log.js';

export const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const uploadRoot = path.join(config.dataDir, 'tmp', 'uploads');

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => { const d = path.join(uploadRoot, String(req.user.id)); fs.mkdirSync(d, { recursive: true }); cb(null, d); },
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex')),
  }),
  limits: { fileSize: config.maxMessageMb * 1048576, files: 20 },
});

router.post('/uploads', upload.array('files'), (req, res) => {
  const out = (req.files || []).map((f) => {
    const meta = { id: f.filename, filename: Buffer.from(f.originalname, 'latin1').toString('utf8'), contentType: f.mimetype || 'application/octet-stream', size: f.size };
    fs.writeFileSync(`${f.path}.json`, JSON.stringify(meta));
    return meta;
  });
  res.json({ files: out });
});

function uploadPath(userId, id) {
  if (!/^[a-f0-9]{32}$/.test(String(id))) throw new Error('Bad attachment id');
  return path.join(uploadRoot, String(userId), id);
}

export function sweepUploads() {
  const cutoff = Date.now() - 2 * 86400e3;
  if (!fs.existsSync(uploadRoot)) return;
  for (const u of fs.readdirSync(uploadRoot)) {
    for (const f of fs.readdirSync(path.join(uploadRoot, u))) {
      const p = path.join(uploadRoot, u, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p); } catch { /* ignore */ }
    }
  }
}

// ---------- prefill for reply / forward / drafts ----------
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtAddr = (a) => (a.name ? `${esc(a.name)} &lt;${esc(a.address)}&gt;` : esc(a.address));
const prefix = (p, subj) => (new RegExp(`^${p}:`, 'i').test(subj || '') ? subj : `${p}: ${subj || ''}`);

router.get('/compose', wrap(async (req, res) => {
  const mode = String(req.query.mode);
  const mailbox = String(req.query.mailbox); const uid = parseInt(req.query.uid, 10);
  const { parsed } = await loadParsed(req.user.email, mailbox, uid, false);
  const mine = new Set(sendAsAddresses(req.user));
  const from = addrList(parsed.from?.value); const to = addrList(parsed.to?.value); const cc = addrList(parsed.cc?.value);
  const replyTo = addrList(parsed.replyTo?.value);
  const attachmentsMeta = parsed.attachments.map((a, i) => ({ type: 'ref', mailbox, uid, index: i, filename: a.filename || `attachment-${i + 1}`, size: a.size, contentType: a.contentType, cid: a.cid || null }));
  const body = parsed.html
    ? sanitizeEmailHtml(parsed.html, { mailbox, uid, attachments: attachmentsMeta, loadImages: true }).html
    : `<div style="white-space:pre-wrap">${esc(parsed.text || '')}</div>`;
  const dateStr = parsed.date ? parsed.date.toUTCString() : '';
  const refs = [].concat(parsed.references || []);
  if (parsed.messageId) refs.push(parsed.messageId);

  // Which of my addresses was this sent to? Reply from that one.
  const myAddr = [...to, ...cc].map((a) => a.address).find((a) => mine.has(a)) || '';
  const out = { from: myAddr, to: [], cc: [], bcc: [], subject: parsed.subject || '', html: '', attachments: [], inReplyTo: null, references: [], replyRef: null, forwardRef: null, draftRef: null };

  if (mode === 'reply' || mode === 'replyall') {
    const target = replyTo.length ? replyTo : from;
    // Replying to something I sent myself (e.g. from Sent) goes to the original recipients.
    const special = await specialFolders(req.user.email);
    const sentByMe = from[0]?.address === req.user.email || mailbox === special.sent;
    out.to = sentByMe ? to : target;
    if (mode === 'replyall') {
      const skip = new Set([...mine, ...out.to.map((a) => a.address)]);
      out.cc = [...to, ...cc].filter((a) => !skip.has(a.address) && (skip.add(a.address), true));
    }
    out.subject = prefix('Re', parsed.subject);
    out.html = `<p><br></p><div class="mf-quote"><p>On ${esc(dateStr)}, ${fmtAddr(from[0] || {})} wrote:</p><blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">${body}</blockquote></div>`;
    out.inReplyTo = parsed.messageId || null;
    out.references = refs.slice(-20);
    out.replyRef = { mailbox, uid };
    out.attachments = attachmentsMeta.filter((a) => a.cid && parsed.html?.includes(`cid:${a.cid}`));
  } else if (mode === 'forward') {
    out.subject = prefix('Fwd', parsed.subject);
    out.html = `<p><br></p><div class="mf-quote"><p>---------- Forwarded message ---------<br>From: ${from.map(fmtAddr).join(', ')}<br>Date: ${esc(dateStr)}<br>Subject: ${esc(parsed.subject)}<br>To: ${to.map(fmtAddr).join(', ')}${cc.length ? `<br>Cc: ${cc.map(fmtAddr).join(', ')}` : ''}</p>${body}</div>`;
    out.attachments = attachmentsMeta;
    out.forwardRef = { mailbox, uid };
  } else if (mode === 'draft' || mode === 'edit') {
    Object.assign(out, { to, cc, bcc: addrList(parsed.bcc?.value), subject: parsed.subject || '', html: body, attachments: attachmentsMeta });
    out.from = from[0]?.address && mine.has(from[0].address) ? from[0].address : '';
    out.inReplyTo = parsed.inReplyTo || null;
    out.references = [].concat(parsed.references || []);
    if (mode === 'draft') out.draftRef = { mailbox, uid };
  } else return res.status(400).json({ error: 'Unknown mode' });
  res.json(out);
}));

// ---------- building messages ----------
function cleanList(list) {
  return (list || []).map((a) => (typeof a === 'string' ? { address: a, name: '' } : a))
    .map((a) => ({ name: String(a.name || '').slice(0, 200), address: String(a.address || '').trim().toLowerCase() }))
    .filter((a) => a.address);
}

async function collectAttachments(user, items, html) {
  const out = [];
  const parsedCache = new Map();
  for (const it of items || []) {
    if (it.type === 'upload') {
      const p = uploadPath(user.id, it.id);
      const meta = JSON.parse(fs.readFileSync(`${p}.json`, 'utf8'));
      out.push({ filename: meta.filename, contentType: meta.contentType, path: p });
    } else if (it.type === 'ref') {
      const key = `${it.mailbox}\n${it.uid}`;
      if (!parsedCache.has(key)) parsedCache.set(key, (await loadParsed(user.email, it.mailbox, it.uid, false)).parsed);
      const a = parsedCache.get(key).attachments[it.index];
      if (!a) continue;
      const att = { filename: a.filename, contentType: a.contentType, content: a.content };
      // Images shown inline in a quoted message: point the HTML back at a cid: attachment.
      const re = new RegExp(`src="[^"]*/api/attachment\\?mailbox=${encodeURIComponent(it.mailbox).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}&(?:amp;)?uid=${it.uid}&(?:amp;)?index=${it.index}[^"]*"`, 'g');
      if (re.test(html.value)) {
        const cid = a.cid || `${crypto.randomBytes(8).toString('hex')}@mailflow`;
        html.value = html.value.replace(re, `src="cid:${cid}"`);
        att.cid = cid;
      }
      out.push(att);
    }
  }
  return out;
}

function htmlToPlain(h) {
  return h.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d|blockquote)>/gi, '\n').replace(/<li[^>]*>/gi, ' - ')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}

async function build(user, body, { forSent = false, draft = false } = {}) {
  const settings = userSettings(user);
  const allowed = sendAsAddresses(user);
  const fromAddr = String(body.from || settings.defaultFrom || user.email).toLowerCase();
  if (!allowed.includes(fromAddr)) { const e = new Error(`You can't send as ${fromAddr}`); e.status = 403; throw e; }
  const to = cleanList(body.to); const cc = cleanList(body.cc); const bcc = cleanList(body.bcc);
  if (!draft) {
    const all = [...to, ...cc, ...bcc];
    if (!all.length) { const e = new Error('Add at least one recipient'); e.status = 400; throw e; }
    const bad = all.find((a) => !validEmail(a.address));
    if (bad) { const e = new Error(`"${bad.address}" isn't a valid email address`); e.status = 400; throw e; }
  }
  const html = { value: String(body.html || '') };
  const attachments = await collectAttachments(user, body.attachments, html);
  const domain = fromAddr.split('@')[1];
  const messageId = body.messageId || `<${crypto.randomUUID()}@${domain}>`;
  const headers = { 'X-Mailer': 'Mailflow' };
  if (body.requestReceipt) headers['Disposition-Notification-To'] = fromAddr;
  const mail = new MailComposer({
    from: { name: settings.displayName || user.display_name || '', address: fromAddr },
    to, cc, bcc,
    subject: String(body.subject || ''),
    html: html.value ? `<!doctype html><html><head><meta charset="utf-8"></head><body>${html.value}</body></html>` : undefined,
    text: htmlToPlain(html.value),
    attachments,
    inReplyTo: body.inReplyTo || undefined,
    references: (body.references || []).length ? body.references.join(' ') : undefined,
    messageId,
    date: new Date(),
    priority: ['high', 'low'].includes(body.priority) ? body.priority : 'normal',
    headers,
    attachDataUrls: true,
  });
  const node = mail.compile();
  node.keepBcc = forSent;
  const raw = await node.build();
  const env = node.getEnvelope();
  return { raw, envelope: { from: env.from, to: env.to }, messageId, summary: { to, cc, bcc, subject: body.subject || '' } };
}

// ---------- drafts ----------
router.post('/drafts', wrap(async (req, res) => {
  const email = req.user.email;
  const { raw } = await build(req.user, req.body, { forSent: true, draft: true });
  const special = await specialFolders(email);
  await ensureFolder(email, special.drafts);
  const result = await withMailbox(email, special.drafts, async (c) => {
    const r = await c.append(special.drafts, raw, ['\\Draft', '\\Seen']);
    const old = req.body.draftRef;
    if (old?.mailbox === special.drafts && Number.isInteger(old.uid) && old.uid !== r.uid) await c.messageDelete(String(old.uid), { uid: true }).catch(() => {});
    return r;
  });
  res.json({ draftRef: { mailbox: special.drafts, uid: result.uid } });
}));

// ---------- sending ----------
router.post('/send', wrap(async (req, res) => {
  const user = req.user;
  const settings = userSettings(user);
  const sendAt = req.body.sendAt ? Math.max(parseInt(req.body.sendAt, 10), now()) : now() + Math.min(Math.max(settings.undoSendSeconds | 0, 0), 30) * 1000;
  const built = await build(user, req.body);
  const sentCopy = await build(user, { ...req.body, messageId: built.messageId }, { forSent: true });
  const refs = { reply: req.body.replyRef || null, forward: req.body.forwardRef || null, draft: req.body.draftRef || null };
  const r = db.prepare(`INSERT INTO outbox (user_id, send_at, envelope, raw, sent_copy, summary, reply_ref, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(user.id, sendAt, JSON.stringify(built.envelope), built.raw, sentCopy.raw,
    JSON.stringify({ ...built.summary, from: req.body.from || user.email }), JSON.stringify(refs), now());
  // Remember recipients for autocomplete.
  const up = db.prepare(`INSERT INTO recents (user_id, email, name, uses, last_used) VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(user_id, email) DO UPDATE SET uses = uses + 1, last_used = excluded.last_used, name = CASE WHEN excluded.name != '' THEN excluded.name ELSE name END`);
  for (const a of [...built.summary.to, ...built.summary.cc, ...built.summary.bcc]) up.run(user.id, a.address, a.name || '', now());
  res.json({ id: Number(r.lastInsertRowid), sendAt });
  if (sendAt <= now() + 500) processOutbox().catch(() => {});
}));

router.post('/outbox/:id/cancel', (req, res) => {
  const r = db.prepare("UPDATE outbox SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'").run(req.params.id, req.user.id);
  if (!r.changes) return res.status(409).json({ error: 'Too late - the message has already been sent' });
  db.prepare('DELETE FROM outbox WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.get('/outbox', (req, res) => {
  const rows = db.prepare("SELECT id, send_at, status, summary, error FROM outbox WHERE user_id = ? AND status IN ('pending','failed') ORDER BY send_at").all(req.user.id);
  res.json({ items: rows.map((r) => ({ id: r.id, sendAt: r.send_at, status: r.status, error: r.error, ...JSON.parse(r.summary) })) });
});

router.delete('/outbox/:id', (req, res) => {
  db.prepare("DELETE FROM outbox WHERE id = ? AND user_id = ? AND status IN ('pending','failed')").run(req.params.id, req.user.id);
  res.json({ ok: true });
});

const transport = nodemailer.createTransport({ host: config.smtpHost, port: config.smtpPort, secure: false, ignoreTLS: true, pool: false });
let outboxBusy = false;

export async function processOutbox() {
  if (outboxBusy) return;
  outboxBusy = true;
  try {
    const due = db.prepare("SELECT * FROM outbox WHERE status = 'pending' AND send_at <= ? ORDER BY send_at LIMIT 20").all(now());
    for (const item of due) {
      const claimed = db.prepare("UPDATE outbox SET status = 'sending' WHERE id = ? AND status = 'pending'").run(item.id);
      if (!claimed.changes) continue;
      const user = getUser(item.user_id);
      try {
        await transport.sendMail({ envelope: JSON.parse(item.envelope), raw: Buffer.from(item.raw) });
      } catch (e) {
        log.warn('send failed', { id: item.id, err: e.message });
        db.prepare("UPDATE outbox SET status = 'failed', error = ? WHERE id = ?").run(e.message, item.id);
        continue;
      }
      db.prepare("UPDATE outbox SET status = 'sent' WHERE id = ?").run(item.id);
      try { await afterSend(user, item); } catch (e) { log.warn('post-send bookkeeping failed', { err: e.message }); }
      db.prepare('DELETE FROM outbox WHERE id = ?').run(item.id);
    }
  } finally { outboxBusy = false; }
}

async function afterSend(user, item) {
  const email = user.email;
  const special = await specialFolders(email);
  await ensureFolder(email, special.sent);
  await withMailbox(email, special.sent, (c) => c.append(special.sent, Buffer.from(item.sent_copy || item.raw), ['\\Seen']));
  const refs = JSON.parse(item.reply_ref || '{}');
  if (refs.reply) await withMailbox(email, refs.reply.mailbox, (c) => c.messageFlagsAdd(String(refs.reply.uid), ['\\Answered'], { uid: true })).catch(() => {});
  if (refs.forward) await withMailbox(email, refs.forward.mailbox, (c) => c.messageFlagsAdd(String(refs.forward.uid), ['$Forwarded'], { uid: true })).catch(() => {});
  if (refs.draft) await withMailbox(email, refs.draft.mailbox, (c) => c.messageDelete(String(refs.draft.uid), { uid: true })).catch(() => {});
}
