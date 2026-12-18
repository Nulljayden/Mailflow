// Mailbox + message API used by the webmail UI.
import express from 'express';
import { simpleParser } from 'mailparser';
import sanitizeHtml from 'sanitize-html';
import { imapFor, withMailbox, specialFolders, ensureFolder } from '../imap.js';
import { db, now } from '../db.js';
import { config, isOurDomain } from '../config.js';
import { userSettings, getUserByEmail } from '../directory.js';
import { log } from '../log.js';

export const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// ---------- helpers ----------
export const addrList = (a) => (a || []).map((x) => ({ name: x.name || '', address: (x.address || '').toLowerCase() }));
const flagsOf = (set) => {
  const f = set instanceof Set ? set : new Set(set || []);
  return { seen: f.has('\\Seen'), flagged: f.has('\\Flagged'), answered: f.has('\\Answered'), draft: f.has('\\Draft'), forwarded: f.has('$Forwarded') };
};

function walkStructure(node, fn) {
  if (!node) return;
  fn(node);
  for (const c of node.childNodes || []) walkStructure(c, fn);
}
function hasAttachments(bs) {
  let yes = false;
  walkStructure(bs, (n) => {
    const t = (n.type || '').toLowerCase();
    if (n.disposition === 'attachment') yes = true;
    else if (!t.startsWith('multipart/') && !t.startsWith('text/') && t !== 'message/delivery-status' && !(n.disposition === 'inline' && n.id)) {
      if (n.parameters?.name || n.dispositionParameters?.filename) yes = true;
    }
  });
  return yes;
}
function textPart(bs) {
  let plain = null; let html = null;
  walkStructure(bs, (n) => {
    if (n.disposition === 'attachment') return;
    if (!plain && n.type === 'text/plain') plain = n.part || '1';
    if (!html && n.type === 'text/html') html = n.part || '1';
  });
  return plain ? { part: plain, html: false } : html ? { part: html, html: true } : null;
}

function htmlToText(h) {
  return h.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
}
function makeSnippet(text, isHtml) {
  let t = isHtml ? htmlToText(text.replace(/<blockquote[\s\S]*?(<\/blockquote>|$)/gi, ' ').replace(/<div class="(mf-quote|gmail_quote)[\s\S]*$/i, ' ')) : text;
  t = t.split(/\n?\s*On [^\n]{4,160}? wrote:/)[0];
  t = t.split('\n').filter((l) => !/^\s*>/.test(l)).join(' ');
  return t.replace(/\s+/g, ' ').trim().slice(0, 180);
}

async function readStream(stream, max = 16384) {
  const chunks = []; let len = 0;
  for await (const c of stream) { chunks.push(c); len += c.length; if (len >= max) break; }
  return Buffer.concat(chunks).toString('utf8');
}

async function fillSnippets(client, userId, mailbox, uidValidity, msgs) {
  const uv = String(uidValidity);
  const get = db.prepare('SELECT snippet FROM snippets WHERE user_id = ? AND mailbox = ? AND uidvalidity = ? AND uid = ?');
  const put = db.prepare('INSERT OR REPLACE INTO snippets (user_id, mailbox, uidvalidity, uid, snippet) VALUES (?, ?, ?, ?, ?)');
  for (const m of msgs) {
    const row = get.get(userId, mailbox, uv, m.uid);
    if (row) { m.snippet = row.snippet; continue; }
    const tp = textPart(m._bs);
    let snippet = '';
    if (tp) {
      try {
        const { content } = await client.download(String(m.uid), tp.part, { uid: true, maxBytes: 16384 });
        snippet = makeSnippet(await readStream(content), tp.html);
      } catch (e) { log.debug('snippet failed', { err: e.message }); }
    }
    put.run(userId, mailbox, uv, m.uid, snippet);
    m.snippet = snippet;
  }
}

function summarize(msg, mailbox) {
  const e = msg.envelope || {};
  return {
    mailbox, uid: msg.uid, seq: msg.seq,
    subject: e.subject || '', date: (e.date || msg.internalDate || new Date(0)).toISOString?.() || null,
    from: addrList(e.from), to: addrList(e.to), cc: addrList(e.cc),
    messageId: e.messageId || null, flags: flagsOf(msg.flags), size: msg.size,
    hasAttachments: hasAttachments(msg.bodyStructure), _bs: msg.bodyStructure, snippet: '',
  };
}
const FETCH_Q = { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, internalDate: true };

/** Parse a Gmail-style search string into an IMAP search object. */
export function parseSearch(q) {
  const crit = {};
  const text = [];
  const re = /(-)?(\w+):("([^"]*)"|\S+)|"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(q))) {
    if (m[2]) {
      const key = m[2].toLowerCase(); const val = m[4] ?? m[3];
      if (key === 'from') crit.from = val;
      else if (key === 'to') crit.to = val;
      else if (key === 'cc') crit.cc = val;
      else if (key === 'subject') crit.subject = val;
      else if (key === 'before') crit.before = new Date(val);
      else if (key === 'after' || key === 'since') crit.since = new Date(val);
      else if (key === 'larger') crit.larger = parseSize(val);
      else if (key === 'smaller') crit.smaller = parseSize(val);
      else if (key === 'is') {
        if (val === 'unread') crit.seen = false; else if (val === 'read') crit.seen = true;
        else if (val === 'starred' || val === 'flagged') crit.flagged = true;
        else if (val === 'answered') crit.answered = true;
      } else if (key === 'has' && val.startsWith('attach')) crit.header = { ...(crit.header || {}), 'content-type': 'multipart/mixed' };
      else if (key === 'in') { /* handled by caller */ } else text.push(m[0]);
    } else text.push(m[5] ?? m[6]);
  }
  if (text.length) crit.text = text.join(' ');
  for (const k of ['before', 'since']) if (crit[k] && isNaN(crit[k])) delete crit[k];
  return Object.keys(crit).length ? crit : { all: true };
}
function parseSize(v) { const n = parseFloat(v); return /m/i.test(v) ? n * 1048576 : /k/i.test(v) ? n * 1024 : n; }

function cleanOut(list) { for (const m of list) delete m._bs; return list; }

// ---------- mailboxes ----------
router.get('/mailboxes', wrap(async (req, res) => {
  const client = await imapFor(req.user.email);
  const list = await client.list({ statusQuery: { messages: true, unseen: true } });
  let quota = null;
  try { quota = await client.getQuota('INBOX'); } catch { /* quota plugin may be off */ }
  const special = await specialFolders(req.user.email);
  res.json({
    special,
    quota: quota?.storage ? { used: quota.storage.usage, limit: quota.storage.limit } : null,
    mailboxes: list.filter((m) => !m.flags?.has('\\Noselect')).map((m) => ({
      path: m.path, name: m.name, delimiter: m.delimiter, specialUse: m.specialUse || null,
      subscribed: m.subscribed, total: m.status?.messages ?? 0, unread: m.status?.unseen ?? 0,
    })),
    snoozed: db.prepare('SELECT COUNT(*) n FROM snoozes WHERE user_id = ?').get(req.user.id).n,
    scheduled: db.prepare("SELECT COUNT(*) n FROM outbox WHERE user_id = ? AND status = 'pending' AND send_at > ?").get(req.user.id, now() + 60000).n,
  });
}));

router.post('/mailboxes', wrap(async (req, res) => {
  const name = String(req.body.path || '').trim();
  if (!name || name.length > 200 || /[*%]/.test(name)) return res.status(400).json({ error: 'Invalid folder name' });
  const client = await imapFor(req.user.email);
  await client.mailboxCreate(name);
  await client.mailboxSubscribe(name).catch(() => {});
  res.json({ ok: true });
}));

router.patch('/mailboxes', wrap(async (req, res) => {
  const { path, newPath } = req.body;
  if (!path || !newPath || path.toUpperCase() === 'INBOX') return res.status(400).json({ error: 'Invalid rename' });
  const client = await imapFor(req.user.email);
  await client.mailboxRename(path, newPath);
  res.json({ ok: true });
}));

router.delete('/mailboxes', wrap(async (req, res) => {
  const path = String(req.query.path || '');
  const special = await specialFolders(req.user.email);
  if (!path || Object.values(special).includes(path)) return res.status(400).json({ error: 'System folders can\'t be deleted' });
  const client = await imapFor(req.user.email);
  await client.mailboxDelete(path);
  res.json({ ok: true });
}));

router.post('/mailboxes/empty', wrap(async (req, res) => {
  const special = await specialFolders(req.user.email);
  const path = req.body.path;
  if (![special.trash, special.junk].includes(path)) return res.status(400).json({ error: 'Only Trash and Junk can be emptied' });
  await withMailbox(req.user.email, path, async (c) => { await c.messageDelete('1:*'); });
  res.json({ ok: true });
}));

router.post('/mailboxes/read-all', wrap(async (req, res) => {
  await withMailbox(req.user.email, req.body.path, async (c) => { await c.messageFlagsAdd({ seen: false }, ['\\Seen']); });
  res.json({ ok: true });
}));

// ---------- message lists ----------
router.get('/messages', wrap(async (req, res) => {
  const email = req.user.email;
  const settings = userSettings(req.user);
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize || settings.pageSize, 10) || 50, 10), 200);
  const page = Math.max(parseInt(req.query.page || '0', 10), 0);
  const q = String(req.query.q || '').trim();
  const mailbox = String(req.query.mailbox || 'INBOX');

  if (mailbox === '$starred' || (q && req.query.scope === 'all')) {
    // Multi-folder search ("All Mail"): skip Trash and Junk like Gmail does.
    const special = await specialFolders(email);
    const client = await imapFor(email);
    const boxes = (await client.list()).filter((m) => !m.flags?.has('\\Noselect') && ![special.trash, special.junk].includes(m.path)).map((m) => m.path);
    const crit = mailbox === '$starred' ? { ...(q ? parseSearch(q) : {}), flagged: true } : parseSearch(q);
    delete crit.all;
    const found = [];
    for (const box of boxes) {
      await withMailbox(email, box, async (c, mb) => {
        const uids = await c.search(Object.keys(crit).length ? crit : { all: true }, { uid: true });
        if (!uids?.length) return;
        const pick = uids.slice(-300);
        const list = [];
        for await (const msg of c.fetch(pick.join(','), FETCH_Q, { uid: true })) list.push(summarize(msg, box));
        list.forEach((m) => { m._uv = mb.uidValidity; });
        found.push(...list);
      }, { readOnly: true });
    }
    found.sort((a, b) => new Date(b.date) - new Date(a.date));
    const slice = found.slice(page * pageSize, (page + 1) * pageSize);
    const byBox = new Map();
    for (const m of slice) { if (!byBox.has(m.mailbox)) byBox.set(m.mailbox, []); byBox.get(m.mailbox).push(m); }
    for (const [box, msgs] of byBox) {
      await withMailbox(email, box, (c) => fillSnippets(c, req.user.id, box, msgs[0]._uv, msgs), { readOnly: true });
    }
    slice.forEach((m) => delete m._uv);
    return res.json({ total: found.length, page, pageSize, messages: cleanOut(slice) });
  }

  if (mailbox === '$snoozed') {
    const rows = db.prepare('SELECT * FROM snoozes WHERE user_id = ? ORDER BY until').all(req.user.id);
    const ids = new Map(rows.map((r) => [r.message_id, r.until]));
    const out = [];
    await ensureFolder(email, 'Snoozed');
    await withMailbox(email, 'Snoozed', async (c, mb) => {
      if (!mb.exists) return;
      for await (const msg of c.fetch('1:*', FETCH_Q)) out.push(summarize(msg, 'Snoozed'));
      await fillSnippets(c, req.user.id, 'Snoozed', mb.uidValidity, out);
    }, { readOnly: true });
    out.forEach((m) => { m.snoozedUntil = ids.get(m.messageId) || null; });
    out.sort((a, b) => (a.snoozedUntil || 0) - (b.snoozedUntil || 0));
    return res.json({ total: out.length, page: 0, pageSize: out.length, messages: cleanOut(out) });
  }

  const result = await withMailbox(email, mailbox, async (c, mb) => {
    let list = [];
    let total = mb.exists;
    if (q) {
      const uids = (await c.search(parseSearch(q), { uid: true })) || [];
      total = uids.length;
      const pick = uids.slice().reverse().slice(page * pageSize, (page + 1) * pageSize);
      if (pick.length) for await (const msg of c.fetch(pick.join(','), FETCH_Q, { uid: true })) list.push(summarize(msg, mailbox));
    } else if (mb.exists) {
      const hi = mb.exists - page * pageSize;
      const lo = Math.max(1, hi - pageSize + 1);
      if (hi >= 1) for await (const msg of c.fetch(`${lo}:${hi}`, FETCH_Q)) list.push(summarize(msg, mailbox));
    }
    list.sort((a, b) => (q ? new Date(b.date) - new Date(a.date) : b.seq - a.seq));
    await fillSnippets(c, req.user.id, mailbox, mb.uidValidity, list);
    return { total, list };
  }, { readOnly: true });
  res.json({ total: result.total, page, pageSize, messages: cleanOut(result.list) });
}));

// ---------- single message ----------
export function sanitizeEmailHtml(html, { mailbox, uid, attachments, loadImages }) {
  let blocked = 0;
  const cidMap = new Map();
  attachments.forEach((a, i) => { if (a.cid) cidMap.set(a.cid.replace(/[<>]/g, ''), i); });
  const blockCssUrls = (css) => (loadImages ? css : css.replace(/url\(\s*['"]?\s*https?:[^)]*\)/gi, () => { blocked++; return 'none'; }));
  const clean = sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img', 'style', 'center', 'font', 'span', 'div', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'col', 'colgroup', 'u', 's', 'strike', 'hr', 'big', 'small', 'sup', 'sub']),
    allowedAttributes: false, // keep presentational attributes; scripts/handlers are still removed below
    disallowedTagsMode: 'discard',
    allowVulnerableTags: true, // <style> is allowed; the iframe has no script permission
    allowedSchemes: ['http', 'https', 'mailto', 'tel', 'cid'], // no data:/javascript: links; data: only for images below
    allowedSchemesByTag: { img: ['http', 'https', 'cid', 'data'] },
    exclusiveFilter: (frame) => ['script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base'].includes(frame.tag),
    transformTags: {
      '*': (tag, attribs) => {
        for (const k of Object.keys(attribs)) if (/^on/i.test(k) || /^(srcset|formaction|action|background)$/i.test(k)) delete attribs[k];
        if (attribs.style) attribs.style = blockCssUrls(attribs.style);
        return { tagName: tag, attribs };
      },
      a: (tag, attribs) => ({ tagName: 'a', attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
      img: (tag, attribs) => {
        const src = attribs.src || '';
        if (/^cid:/i.test(src)) {
          const idx = cidMap.get(src.slice(4).replace(/[<>]/g, ''));
          if (idx !== undefined) attribs.src = `/api/attachment?mailbox=${encodeURIComponent(mailbox)}&uid=${uid}&index=${idx}&inline=1`;
        } else if (/^https?:/i.test(src) && !loadImages) {
          blocked++; attribs['data-blocked-src'] = src; delete attribs.src;
        }
        return { tagName: 'img', attribs };
      },
    },
    textFilter: (t, tag) => (tag === 'style' ? blockCssUrls(t) : t),
  });
  return { html: clean, blockedImages: blocked };
}

function authSummary(headerValue) {
  const h = [].concat(headerValue || []).join(' ').toLowerCase();
  const pick = (k) => (h.match(new RegExp(`${k}=(\\w+)`)) || [])[1] || null;
  return { spf: pick('spf'), dkim: pick('dkim'), dmarc: pick('dmarc') };
}

export async function loadParsed(email, mailbox, uid, markSeen) {
  return withMailbox(email, mailbox, async (c) => {
    const msg = await c.fetchOne(String(uid), { uid: true, source: true, flags: true, envelope: true }, { uid: true });
    if (!msg) { const e = new Error('Message not found'); e.status = 404; throw e; }
    if (markSeen && !msg.flags?.has('\\Seen')) await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    const parsed = await simpleParser(msg.source, { skipImageLinks: true, skipTextToHtml: false });
    return { msg, parsed };
  });
}

function contactKnown(userId, address) {
  if (!address) return false;
  if (getUserByEmail(address)) return true;
  return !!db.prepare('SELECT 1 FROM contacts WHERE user_id = ? AND email = ?').get(userId, address)
    || !!db.prepare('SELECT 1 FROM recents WHERE user_id = ? AND email = ?').get(userId, address);
}

router.get('/message', wrap(async (req, res) => {
  const mailbox = String(req.query.mailbox); const uid = parseInt(req.query.uid, 10);
  const settings = userSettings(req.user);
  const { msg, parsed } = await loadParsed(req.user.email, mailbox, uid, req.query.peek !== '1');
  const from = addrList(parsed.from?.value);
  const fromAddr = from[0]?.address;
  const internal = fromAddr && isOurDomain(fromAddr.split('@')[1]) && !!getUserByEmail(fromAddr);
  const loadImages = req.query.images === '1' || settings.remoteImages === 'always'
    || (settings.remoteImages === 'contacts' && contactKnown(req.user.id, fromAddr)) || internal;
  const attachments = parsed.attachments.map((a, i) => ({
    index: i, filename: a.filename || `attachment-${i + 1}`, contentType: a.contentType, size: a.size,
    cid: a.cid || null, inline: a.contentDisposition === 'inline' && !!a.cid,
  }));
  let html = null; let blockedImages = 0;
  if (parsed.html) ({ html, blockedImages } = sanitizeEmailHtml(parsed.html, { mailbox, uid, attachments, loadImages }));
  const listUnsub = parsed.headers.get('list-unsubscribe');

  res.json({
    mailbox, uid,
    subject: parsed.subject || '', date: parsed.date?.toISOString() || null,
    from, to: addrList(parsed.to?.value), cc: addrList(parsed.cc?.value), bcc: addrList(parsed.bcc?.value),
    replyTo: addrList(parsed.replyTo?.value),
    messageId: parsed.messageId || null, inReplyTo: parsed.inReplyTo || null,
    references: [].concat(parsed.references || []),
    flags: flagsOf(msg.flags),
    html, text: parsed.text || '', blockedImages,
    attachments: attachments.filter((a) => !a.inline || !html),
    internal,
    auth: authSummary(parsed.headers.get('authentication-results')),
    spam: /yes/i.test(String(parsed.headers.get('x-spam') || parsed.headers.get('x-spam-flag') || '')),
    listUnsubscribe: listUnsub ? (typeof listUnsub === 'string' ? listUnsub : listUnsub.url || listUnsub.mail || null) : null,
    priority: parsed.priority || 'normal',
  });
}));

router.get('/message/thread', wrap(async (req, res) => {
  const email = req.user.email;
  const ids = [].concat(req.query.ids || []).flatMap((s) => String(s).split(' ')).filter((s) => /^<[^<>\s]+>$/.test(s)).slice(0, 25);
  if (!ids.length) return res.json({ messages: [] });
  const special = await specialFolders(email);
  const boxes = [...new Set([special.inbox, special.sent, special.archive, String(req.query.mailbox || 'INBOX')])];
  const root = ids[0];
  const crit = { or: [...ids.map((id) => ({ header: { 'message-id': id } })), { header: { references: root } }] };
  const seen = new Map();
  for (const box of boxes) {
    try {
      await withMailbox(email, box, async (c) => {
        const uids = await c.search(crit, { uid: true });
        if (!uids?.length) return;
        for await (const msg of c.fetch(uids.slice(-50).join(','), FETCH_Q, { uid: true })) {
          const s = summarize(msg, box); delete s._bs;
          if (!seen.has(s.messageId)) seen.set(s.messageId || `${box}:${s.uid}`, s);
        }
      }, { readOnly: true });
    } catch { /* folder may not exist */ }
  }
  res.json({ messages: [...seen.values()].sort((a, b) => new Date(a.date) - new Date(b.date)) });
}));

router.get('/attachment', wrap(async (req, res) => {
  const { parsed } = await loadParsed(req.user.email, String(req.query.mailbox), parseInt(req.query.uid, 10), false);
  const a = parsed.attachments[parseInt(req.query.index, 10)];
  if (!a) return res.status(404).end();
  const safeInline = req.query.inline === '1' && /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.contentType) ;
  const name = (a.filename || 'attachment').replace(/["\r\n]/g, '');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.set('Content-Type', safeInline || (req.query.preview === '1' && /^(image\/(png|jpe?g|gif|webp)|application\/pdf)$/i.test(a.contentType)) ? a.contentType : 'application/octet-stream');
  res.set('Content-Disposition', `${safeInline || req.query.preview === '1' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.send(a.content);
}));

router.get('/message/raw', wrap(async (req, res) => {
  const src = await withMailbox(req.user.email, String(req.query.mailbox), async (c) => {
    const m = await c.fetchOne(String(parseInt(req.query.uid, 10)), { source: true }, { uid: true });
    return m?.source;
  }, { readOnly: true });
  if (!src) return res.status(404).end();
  res.set('Content-Type', req.query.download === '1' ? 'message/rfc822' : 'text/plain; charset=utf-8');
  if (req.query.download === '1') res.set('Content-Disposition', 'attachment; filename="message.eml"');
  res.set('X-Content-Type-Options', 'nosniff');
  res.send(src);
}));

// ---------- bulk actions ----------
function groupItems(items) {
  const m = new Map();
  for (const it of items || []) {
    if (!it || typeof it.mailbox !== 'string' || !Number.isInteger(it.uid)) continue;
    if (!m.has(it.mailbox)) m.set(it.mailbox, []);
    m.get(it.mailbox).push(it.uid);
  }
  return m;
}

router.post('/messages/flags', wrap(async (req, res) => {
  const allowed = { seen: '\\Seen', flagged: '\\Flagged', answered: '\\Answered', forwarded: '$Forwarded' };
  const add = (req.body.add || []).map((f) => allowed[f]).filter(Boolean);
  const remove = (req.body.remove || []).map((f) => allowed[f]).filter(Boolean);
  for (const [box, uids] of groupItems(req.body.items)) {
    await withMailbox(req.user.email, box, async (c) => {
      if (add.length) await c.messageFlagsAdd(uids.join(','), add, { uid: true });
      if (remove.length) await c.messageFlagsRemove(uids.join(','), remove, { uid: true });
    });
  }
  res.json({ ok: true });
}));

async function resolveTarget(email, to) {
  const special = await specialFolders(email);
  const map = { $inbox: special.inbox, $archive: special.archive, $trash: special.trash, $junk: special.junk, $sent: special.sent };
  const dest = map[to] || to;
  await ensureFolder(email, dest);
  return { dest, special };
}

export async function moveItems(email, items, to) {
  const { dest } = await resolveTarget(email, to);
  for (const [box, uids] of groupItems(items)) {
    if (box === dest) continue;
    await withMailbox(email, box, (c) => c.messageMove(uids.join(','), dest, { uid: true }));
  }
  return dest;
}

router.post('/messages/move', wrap(async (req, res) => {
  const dest = await moveItems(req.user.email, req.body.items, String(req.body.to || ''));
  res.json({ ok: true, dest });
}));

router.post('/messages/delete', wrap(async (req, res) => {
  const email = req.user.email;
  const special = await specialFolders(email);
  for (const [box, uids] of groupItems(req.body.items)) {
    await withMailbox(email, box, async (c) => {
      if (box === special.trash || box === special.junk || box === special.drafts || req.body.permanent) await c.messageDelete(uids.join(','), { uid: true });
      else { await ensureFolder(email, special.trash); await c.messageMove(uids.join(','), special.trash, { uid: true }); }
    });
  }
  res.json({ ok: true });
}));

async function rspamdLearn(kind, source) {
  try {
    const r = await fetch(`${config.rspamdUrl}/learn${kind}`, { method: 'POST', body: source, signal: AbortSignal.timeout(15000) });
    if (!r.ok && r.status !== 208) log.debug('rspamd learn', { status: r.status, body: await r.text() });
  } catch (e) { log.warn('rspamd learn failed', { err: e.message }); }
}

router.post('/messages/spam', wrap(async (req, res) => {
  const email = req.user.email;
  const isSpam = !!req.body.spam;
  for (const [box, uids] of groupItems(req.body.items)) {
    await withMailbox(email, box, async (c) => {
      for await (const m of c.fetch(uids.join(','), { source: true }, { uid: true })) await rspamdLearn(isSpam ? 'spam' : 'ham', m.source);
    }, { readOnly: true });
  }
  await moveItems(email, req.body.items, isSpam ? '$junk' : '$inbox');
  res.json({ ok: true });
}));

// ---------- snooze ----------
router.post('/messages/snooze', wrap(async (req, res) => {
  const email = req.user.email;
  const until = parseInt(req.body.until, 10);
  if (!until || until < now()) return res.status(400).json({ error: 'Pick a time in the future' });
  await ensureFolder(email, 'Snoozed');
  for (const [box, uids] of groupItems(req.body.items)) {
    await withMailbox(email, box, async (c) => {
      for await (const m of c.fetch(uids.join(','), { envelope: true }, { uid: true })) {
        const mid = m.envelope?.messageId;
        if (!mid) continue;
        db.prepare('DELETE FROM snoozes WHERE user_id = ? AND message_id = ?').run(req.user.id, mid);
        db.prepare('INSERT INTO snoozes (user_id, message_id, subject, until, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(req.user.id, mid, m.envelope.subject || '', until, now());
      }
      if (box !== 'Snoozed') await c.messageMove(uids.join(','), 'Snoozed', { uid: true });
    });
  }
  res.json({ ok: true });
}));

router.post('/messages/unsnooze', wrap(async (req, res) => {
  const email = req.user.email;
  await withMailbox(email, 'Snoozed', async (c) => {
    for (const it of req.body.items || []) {
      const m = await c.fetchOne(String(it.uid), { envelope: true }, { uid: true });
      if (m?.envelope?.messageId) db.prepare('DELETE FROM snoozes WHERE user_id = ? AND message_id = ?').run(req.user.id, m.envelope.messageId);
    }
  });
  await moveItems(email, req.body.items, '$inbox');
  res.json({ ok: true });
}));

/** Called by the scheduler: wake snoozed messages that are due. */
export async function wakeSnoozed() {
  const due = db.prepare('SELECT s.*, u.email FROM snoozes s JOIN users u ON u.id = s.user_id WHERE s.until <= ? AND u.enabled = 1').all(now());
  for (const s of due) {
    try {
      await withMailbox(s.email, 'Snoozed', async (c) => {
        const uids = await c.search({ header: { 'message-id': s.message_id } }, { uid: true });
        if (uids?.length) {
          await c.messageFlagsRemove(uids.join(','), ['\\Seen'], { uid: true });
          await c.messageMove(uids.join(','), 'INBOX', { uid: true });
        }
      });
      db.prepare('DELETE FROM snoozes WHERE id = ?').run(s.id);
    } catch (e) { log.warn('unsnooze failed', { err: e.message, user: s.email }); }
  }
}

// ---------- poll for new mail ----------
router.get('/poll', wrap(async (req, res) => {
  const client = await imapFor(req.user.email);
  const st = await client.status('INBOX', { messages: true, unseen: true, uidNext: true });
  res.json({ inbox: { total: st.messages, unread: st.unseen, uidNext: st.uidNext } });
}));
