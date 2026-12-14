// One IMAP connection per signed-in user, logged in to Dovecot through the master user.
import { ImapFlow } from 'imapflow';
import { config } from './config.js';
import { log } from './log.js';

const pool = new Map(); // email -> { client, connecting, lastUsed }
const IDLE_CLOSE_MS = 5 * 60 * 1000;

function makeClient(email) {
  return new ImapFlow({
    host: config.imapHost,
    port: config.imapPort,
    secure: false,
    doSTARTTLS: false, // loopback only
    auth: { user: `${email}*${config.masterUser}`, pass: config.masterPassword },
    logger: false,
    disableAutoIdle: true,
    emitLogs: false,
  });
}

export async function imapFor(email) {
  let entry = pool.get(email);
  if (entry?.client?.usable) { entry.lastUsed = Date.now(); return entry.client; }
  if (entry?.connecting) return entry.connecting;
  const client = makeClient(email);
  entry = { client, lastUsed: Date.now() };
  entry.connecting = (async () => {
    client.on('error', (e) => log.debug('imap error', { email, err: e.message }));
    client.on('close', () => { if (pool.get(email)?.client === client) pool.delete(email); });
    await client.connect();
    entry.connecting = null;
    return client;
  })();
  pool.set(email, entry);
  try { return await entry.connecting; } catch (e) { pool.delete(email); throw e; }
}

/** Run fn with the mailbox selected and locked. */
export async function withMailbox(email, path, fn, { readOnly = false } = {}) {
  const client = await imapFor(email);
  const alreadyOpen = client.mailbox?.path === path;
  const lock = await client.getMailboxLock(path, { readOnly });
  try {
    // A folder that stays selected only learns about new mail when we ask the server.
    if (alreadyOpen) await client.noop();
    return await fn(client, client.mailbox);
  } finally { lock.release(); }
}

export async function dropConnection(email) {
  const e = pool.get(email);
  pool.delete(email);
  if (e?.client) await e.client.logout().catch(() => {});
}

setInterval(() => {
  const cutoff = Date.now() - IDLE_CLOSE_MS;
  for (const [email, e] of pool) if (e.lastUsed < cutoff && !e.connecting) dropConnection(email);
}, 60 * 1000).unref();

/** Map special-use mailboxes so the UI can show Inbox/Sent/... in a stable order. */
export async function specialFolders(email) {
  const client = await imapFor(email);
  const list = await client.list();
  const out = { inbox: 'INBOX', sent: 'Sent', drafts: 'Drafts', trash: 'Trash', junk: 'Junk', archive: 'Archive' };
  for (const m of list) {
    const su = (m.specialUse || '').toLowerCase();
    if (su === '\\sent') out.sent = m.path;
    if (su === '\\drafts') out.drafts = m.path;
    if (su === '\\trash') out.trash = m.path;
    if (su === '\\junk') out.junk = m.path;
    if (su === '\\archive') out.archive = m.path;
  }
  return out;
}

export async function ensureFolder(email, path) {
  const client = await imapFor(email);
  const list = await client.list();
  if (!list.find((m) => m.path === path)) await client.mailboxCreate(path).catch(() => {});
}
