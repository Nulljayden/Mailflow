// Users, aliases and the lookup files that Postfix and Dovecot read.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, now, tx } from './db.js';
import { config, isOurDomain } from './config.js';
import { log } from './log.js';

export const DEFAULT_SETTINGS = {
  displayName: '',
  signature: '',
  signatureOnReplies: true,
  theme: 'system',
  density: 'comfortable',
  readingPane: 'right',
  pageSize: 50,
  undoSendSeconds: 5,
  remoteImages: 'ask', // ask | always | contacts
  conversationView: true,
  shortcuts: true,
  desktopNotifications: false,
  notifyPreview: true, // show sender + subject in push notifications (off = just "New mail")
  defaultFrom: '',
  replyAll: false,
  vacation: { enabled: false, subject: 'Out of office', body: '', start: '', end: '', days: 1 },
  forwarding: { enabled: false, address: '', keepCopy: true },
  filters: [],
};

const USERNAME_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

export function normalizeLocal(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, '.');
}
export function validLocal(s) { return USERNAME_RE.test(s); }
export function validEmail(s) { return /^[^\s@<>()",;:]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(String(s || '')); }

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, email: u.email, username: u.username, name: u.display_name || u.username,
    isAdmin: !!u.is_admin, enabled: !!u.enabled, source: u.source,
    quotaMb: u.quota_mb ?? config.defaultQuotaMb, createdAt: u.created_at, lastLogin: u.last_login,
  };
}

export function getUser(id) { return db.prepare('SELECT * FROM users WHERE id = ?').get(id); }
export function getUserByEmail(email) { return db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).toLowerCase()); }

export function userSettings(u) {
  let s = {};
  try { s = JSON.parse(u.settings || '{}'); } catch { /* ignore */ }
  return { ...DEFAULT_SETTINGS, ...s, displayName: s.displayName || u.display_name || u.username };
}
export function saveUserSettings(userId, settings) {
  db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(settings), userId);
}

export function listUsers() { return db.prepare('SELECT * FROM users ORDER BY email').all(); }

export function createUser({ email, username, name = '', source = 'manual', isAdmin = false, sub = null }) {
  email = String(email).toLowerCase();
  const [local, domain] = email.split('@');
  if (!validLocal(local) || !isOurDomain(domain)) throw new Error(`Invalid mailbox address ${email}`);
  if (db.prepare('SELECT 1 FROM aliases WHERE address = ?').get(email)) throw new Error(`${email} is already used by an alias`);
  const r = db.prepare(`INSERT INTO users (email, username, display_name, oidc_sub, source, is_admin, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(email, username || local, name, sub, source, isAdmin ? 1 : 0, now());
  regenerateMaps();
  return getUser(r.lastInsertRowid);
}

export function updateUser(id, fields) {
  const map = { name: 'display_name', isAdmin: 'is_admin', enabled: 'enabled', quotaMb: 'quota_mb' };
  for (const [k, col] of Object.entries(map)) {
    if (fields[k] === undefined) continue;
    let v = fields[k];
    if (typeof v === 'boolean') v = v ? 1 : 0;
    db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(v, id);
  }
  if (fields.enabled !== undefined) db.prepare('UPDATE users SET disabled_reason = ? WHERE id = ?').run(fields.enabled ? null : 'admin', id);
  if (fields.enabled === false) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  regenerateMaps();
  return getUser(id);
}

export function deleteUser(id, { purgeMail = false } = {}) {
  const u = getUser(id);
  if (!u) return;
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  if (purgeMail) {
    const home = mailHome(u.email);
    if (home.startsWith(`${config.dataDir}/mail/`)) fs.rmSync(home, { recursive: true, force: true });
  }
  regenerateMaps();
}

export function mailHome(email) {
  const [local, domain] = String(email).toLowerCase().split('@');
  return path.join(config.dataDir, 'mail', domain, local);
}

// ---------- aliases ----------
export function listAliases() {
  return db.prepare('SELECT * FROM aliases ORDER BY address').all().map((a) => ({ ...a, targets: a.targets.split(',') }));
}
export function saveAlias({ id, address, targets, description = '' }) {
  address = String(address).toLowerCase().trim();
  const [local, domain] = address.split('@');
  if (!(local === '*' || validLocal(local)) || !isOurDomain(domain)) throw new Error('Alias must be on one of this server\'s domains');
  targets = (Array.isArray(targets) ? targets : String(targets).split(/[,\s]+/)).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!targets.length || !targets.every(validEmail)) throw new Error('Alias needs at least one valid destination address');
  if (getUserByEmail(address)) throw new Error('That address already belongs to a user');
  const stored = local === '*' ? `@${domain}` : address;
  if (id) db.prepare('UPDATE aliases SET address = ?, targets = ?, description = ? WHERE id = ?').run(stored, targets.join(','), description, id);
  else db.prepare('INSERT INTO aliases (address, targets, description, created_at) VALUES (?, ?, ?, ?)').run(stored, targets.join(','), description, now());
  regenerateMaps();
}
export function deleteAlias(id) { db.prepare('DELETE FROM aliases WHERE id = ?').run(id); regenerateMaps(); }

/** Addresses a user may send as: own mailbox + aliases that deliver to them. */
export function sendAsAddresses(user) {
  const out = [user.email];
  for (const a of listAliases()) {
    if (a.address.startsWith('@')) continue;
    if (a.targets.includes(user.email)) out.push(a.address);
  }
  return out;
}

// ---------- lookup tables ----------
function writeAtomic(file, content, mode = 0o644) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
}

export function regenerateMaps() {
  const dir = path.join(config.dataDir, 'generated');
  fs.mkdirSync(dir, { recursive: true });
  const users = db.prepare('SELECT * FROM users WHERE enabled = 1 ORDER BY email').all();
  const aliases = listAliases();
  const admins = users.filter((u) => u.is_admin).map((u) => u.email);

  const mailboxes = users.map((u) => `${u.email} OK`);
  const aliasLines = aliases.map((a) => `${a.address} ${a.targets.join(',')}`);
  // RFC-required role addresses go to the admins unless an alias says otherwise.
  if (admins.length) {
    for (const d of config.domains) {
      for (const role of ['postmaster', 'abuse', 'dmarc-reports', 'tls-reports']) {
        const addr = `${role}@${d}`;
        if (!aliases.find((a) => a.address === addr) && !users.find((u) => u.email === addr)) aliasLines.push(`${addr} ${admins.join(',')}`);
      }
    }
  }
  // Mailboxes must map to themselves so a catch-all alias does not swallow them.
  for (const u of users) aliasLines.push(`${u.email} ${u.email}`);

  const senders = new Map();
  for (const u of users) senders.set(u.email, new Set([u.email]));
  for (const a of aliases) {
    if (a.address.startsWith('@')) continue;
    const owners = a.targets.filter((t) => senders.has(t));
    if (owners.length) senders.set(a.address, new Set(owners));
  }
  const senderLines = [...senders].map(([addr, set]) => `${addr} ${[...set].join(',')}`);

  const dovecot = users.map((u) => {
    const quota = u.quota_mb ?? config.defaultQuotaMb;
    const extra = quota > 0 ? `userdb_quota_rule=*:storage=${quota}M` : 'userdb_quota_rule=*:ignore';
    return `${u.email}::5000:5000::${mailHome(u.email)}::${extra}`;
  });

  const header = '# Generated by Mailflow - do not edit, changes are overwritten\n';
  writeAtomic(path.join(dir, 'postfix-mailboxes'), header + mailboxes.join('\n') + '\n');
  writeAtomic(path.join(dir, 'postfix-aliases'), header + aliasLines.join('\n') + '\n');
  writeAtomic(path.join(dir, 'postfix-senders'), header + senderLines.join('\n') + '\n');
  writeAtomic(path.join(dir, 'dovecot-users'), dovecot.join('\n') + '\n');
  log.debug('lookup maps regenerated', { users: users.length, aliases: aliases.length });
}

// ---------- app passwords (IMAP/SMTP clients) ----------
const APP_PW_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export function hashToken(t) { return crypto.createHash('sha256').update(t).digest('hex'); }

export function createAppPassword(userId, name) {
  const bytes = crypto.randomBytes(20);
  let pw = '';
  for (const b of bytes) pw += APP_PW_ALPHABET[b % APP_PW_ALPHABET.length];
  pw = pw.match(/.{4}/g).join('-'); // 20 chars from 31 symbols ~ 99 bits
  db.prepare('INSERT INTO app_passwords (user_id, name, hash, created_at) VALUES (?, ?, ?, ?)')
    .run(userId, String(name || 'Mail app').slice(0, 80), hashToken(pw.replace(/-/g, '')), now());
  return pw;
}

export function checkAppPassword(token) {
  const clean = String(token || '').trim().toLowerCase().replace(/[-\s]/g, '');
  if (clean.length < 16) return null;
  const row = db.prepare(`SELECT ap.id, u.email FROM app_passwords ap JOIN users u ON u.id = ap.user_id
                          WHERE ap.hash = ? AND u.enabled = 1 AND u.sso_suspended = 0`).get(hashToken(clean));
  if (!row) return null;
  db.prepare('UPDATE app_passwords SET last_used = ? WHERE id = ?').run(now(), row.id);
  return row.email;
}

// ---------- SSO provisioning ----------
export function provisionFromClaims(claims) {
  const groups = [].concat(claims[config.oidc.groupsClaim] || []).map(String);
  if (config.oidc.allowedGroup && !groups.includes(config.oidc.allowedGroup)) {
    const e = new Error('Your account is not in the group that is allowed to use mail.');
    e.status = 403; throw e;
  }
  const username = normalizeLocal(claims[config.oidc.usernameClaim] || claims.preferred_username || claims.nickname || String(claims.email || '').split('@')[0]);
  let email;
  const claimEmail = String(claims.email || '').toLowerCase();
  if (config.mailboxNaming === 'email' && claimEmail && isOurDomain(claimEmail.split('@')[1])) email = claimEmail;
  else email = `${username}@${config.primaryDomain}`;
  const name = claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(' ') || username;

  const wantsAdmin = (config.oidc.adminGroup && groups.includes(config.oidc.adminGroup))
    || config.adminUsers.includes(username) || config.adminUsers.includes(email) || (claimEmail && config.adminUsers.includes(claimEmail));
  const noAdminConfigured = !config.oidc.adminGroup && !config.adminUsers.length;

  return tx(() => {
    // Match by the SSO account's unique ID only. A mailbox with the same name is used only if it was
    // created by an admin / LDAP and has never been claimed by an SSO account; one that belongs to a
    // different SSO account is never taken over just because the username matches.
    let u = db.prepare('SELECT * FROM users WHERE oidc_sub = ?').get(String(claims.sub));
    if (!u) {
      const byName = getUserByEmail(email);
      if (byName?.oidc_sub) {
        log.warn('sso login refused: mailbox belongs to another SSO account', { email, sub: String(claims.sub) });
        const e = new Error(`The mailbox ${email} belongs to a different account. Ask an administrator.`); e.status = 409; throw e;
      }
      if (byName) log.warn('linking pre-created mailbox to SSO account', { email, sub: String(claims.sub) });
      u = byName;
    }
    if (!u) {
      if (!validLocal(email.split('@')[0])) {
        const e = new Error(`Your username "${username}" can't be used as an email address.`); e.status = 400; throw e;
      }
      // Bootstrap: with no admin configured, the very first user becomes admin.
      const firstUser = !db.prepare('SELECT 1 FROM users LIMIT 1').get();
      u = createUser({ email, username, name, source: 'oidc', isAdmin: wantsAdmin || (noAdminConfigured && firstUser), sub: String(claims.sub) });
      log.info('provisioned new mailbox', { email });
    } else {
      if (!u.enabled) { const e = new Error('Your mailbox has been disabled by an administrator.'); e.status = 403; throw e; }
      db.prepare('UPDATE users SET oidc_sub = COALESCE(oidc_sub, ?), display_name = ? WHERE id = ?').run(String(claims.sub), name, u.id);
      if (!noAdminConfigured) db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(wantsAdmin ? 1 : 0, u.id);
      regenerateMaps();
    }
    db.prepare('UPDATE users SET last_login = ?, sso_suspended = 0 WHERE id = ?').run(now(), u.id);
    return getUser(u.id);
  });
}

// ---------- LDAP sync (optional) ----------
export async function syncLdap() {
  const L = config.ldap;
  if (!L.url) return null;
  const { Client } = await import('ldapts');
  const opts = { url: L.url, timeout: 15000, connectTimeout: 10000 };
  if (L.url.startsWith('ldaps://')) opts.tlsOptions = { rejectUnauthorized: !L.tlsInsecure };
  const client = new Client(opts);
  const attrs = [L.attrUsername, L.attrName, L.attrEmail, L.attrPhoto].filter(Boolean);
  try {
    if (L.bindDn) await client.bind(L.bindDn, L.bindPassword);
    const { searchEntries } = await client.search(L.baseDn, { scope: 'sub', filter: L.filter, attributes: attrs, paged: true });
    const seen = new Set();
    let created = 0;
    for (const e of searchEntries) {
      const first = (v) => (Array.isArray(v) ? v[0] : v);
      const username = normalizeLocal(first(e[L.attrUsername]));
      if (!username || !validLocal(username)) continue;
      const ldapMail = String(first(e[L.attrEmail]) || '').toLowerCase();
      const email = config.mailboxNaming === 'email' && ldapMail && isOurDomain(ldapMail.split('@')[1]) ? ldapMail : `${username}@${config.primaryDomain}`;
      seen.add(email);
      const name = String(first(e[L.attrName]) || username);
      const existing = getUserByEmail(email);
      if (!existing) {
        try { createUser({ email, username, name, source: 'ldap' }); created++; } catch (err) { log.warn('ldap: skip', { email, err: err.message }); }
      } else {
        db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, existing.id);
        if (!existing.enabled && existing.disabled_reason === 'ldap') db.prepare('UPDATE users SET enabled = 1, disabled_reason = NULL WHERE id = ?').run(existing.id);
      }
    }
    // LDAP-sourced users that vanished from the directory get disabled (mail is kept).
    let disabled = 0;
    for (const u of db.prepare("SELECT * FROM users WHERE source = 'ldap' AND enabled = 1").all()) {
      if (!seen.has(u.email)) { db.prepare("UPDATE users SET enabled = 0, disabled_reason = 'ldap' WHERE id = ?").run(u.id); disabled++; }
    }
    regenerateMaps();
    const result = { at: now(), found: searchEntries.length, created, disabled };
    log.info('ldap sync complete', result);
    return result;
  } finally {
    await client.unbind().catch(() => {});
  }
}

/** Everyone on the server, for autocomplete and the directory page. */
export function directoryEntries() {
  const users = db.prepare('SELECT email, display_name, username FROM users WHERE enabled = 1 ORDER BY display_name, email').all()
    .map((u) => ({ email: u.email, name: u.display_name || u.username, kind: 'user' }));
  const groups = listAliases().filter((a) => !a.address.startsWith('@'))
    .map((a) => ({ email: a.address, name: a.description || a.address.split('@')[0], kind: a.targets.length > 1 ? 'group' : 'alias' }));
  return [...users, ...groups];
}
