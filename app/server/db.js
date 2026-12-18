// SQLite storage (Node's built-in driver - no native modules to compile).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(`${config.dataDir}/mailflow.db`);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const migrations = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY,
     email TEXT NOT NULL UNIQUE,
     username TEXT NOT NULL,
     display_name TEXT NOT NULL DEFAULT '',
     oidc_sub TEXT UNIQUE,
     source TEXT NOT NULL DEFAULT 'manual',
     is_admin INTEGER NOT NULL DEFAULT 0,
     enabled INTEGER NOT NULL DEFAULT 1,
     quota_mb INTEGER,
     settings TEXT NOT NULL DEFAULT '{}',
     created_at INTEGER NOT NULL,
     last_login INTEGER
   );
   CREATE TABLE aliases (
     id INTEGER PRIMARY KEY,
     address TEXT NOT NULL UNIQUE,
     targets TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     created_at INTEGER NOT NULL
   );
   CREATE TABLE app_passwords (
     id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     hash TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL,
     last_used INTEGER
   );
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     id_token TEXT,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   );
   CREATE TABLE contacts (
     id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL DEFAULT '',
     email TEXT NOT NULL,
     phone TEXT NOT NULL DEFAULT '',
     company TEXT NOT NULL DEFAULT '',
     notes TEXT NOT NULL DEFAULT '',
     created_at INTEGER NOT NULL
   );
   CREATE INDEX contacts_user ON contacts(user_id);
   CREATE TABLE recents (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     email TEXT NOT NULL,
     name TEXT NOT NULL DEFAULT '',
     uses INTEGER NOT NULL DEFAULT 1,
     last_used INTEGER NOT NULL,
     PRIMARY KEY (user_id, email)
   );
   CREATE TABLE outbox (
     id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     send_at INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'pending',
     envelope TEXT NOT NULL,
     raw BLOB NOT NULL,
     summary TEXT NOT NULL DEFAULT '{}',
     reply_ref TEXT,
     error TEXT,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX outbox_due ON outbox(status, send_at);
   CREATE TABLE snoozes (
     id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     message_id TEXT NOT NULL,
     subject TEXT NOT NULL DEFAULT '',
     until INTEGER NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE snippets (
     user_id INTEGER NOT NULL,
     mailbox TEXT NOT NULL,
     uidvalidity TEXT NOT NULL,
     uid INTEGER NOT NULL,
     snippet TEXT NOT NULL,
     PRIMARY KEY (user_id, mailbox, uidvalidity, uid)
   );
   CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  `ALTER TABLE users ADD COLUMN disabled_reason TEXT;`,
  `ALTER TABLE outbox ADD COLUMN sent_copy BLOB;`,
  `CREATE TABLE push_subscriptions (
     id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     endpoint TEXT NOT NULL UNIQUE,
     p256dh TEXT NOT NULL,
     auth TEXT NOT NULL,
     device TEXT NOT NULL DEFAULT '',
     created_at INTEGER NOT NULL,
     last_success INTEGER,
     failures INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);`,
  `ALTER TABLE users ADD COLUMN oidc_refresh TEXT;
   ALTER TABLE users ADD COLUMN oidc_checked INTEGER;
   ALTER TABLE users ADD COLUMN sso_suspended INTEGER NOT NULL DEFAULT 0;`,
];

db.exec('CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)');
let version = db.prepare('SELECT v FROM schema_version').get()?.v;
if (version === undefined) { db.prepare('INSERT INTO schema_version (v) VALUES (0)').run(); version = 0; }
for (let i = version; i < migrations.length; i++) {
  db.exec('BEGIN');
  try {
    db.exec(migrations[i]);
    db.prepare('UPDATE schema_version SET v = ?').run(i + 1);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const now = () => Date.now();

export function kvGet(key, fallback = null) {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}
export function kvSet(key, value) {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

export function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
