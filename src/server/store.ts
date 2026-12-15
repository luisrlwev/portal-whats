import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import type { Knowledge, KnowledgeContent } from '../types.ts';
import type { PortalConfig } from './types.ts';

const sessionLength = 8 * 60 * 60 * 1000;
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const randomToken = () => randomBytes(32).toString('hex');

export const blankKnowledge = (): KnowledgeContent => ({ services: '', terms: '', quoting: '', tone: '', humanSupport: '', faqs: [] });

function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password: string, stored: string) {
  const [salt] = stored.split(':');
  return timingSafeEqual(Buffer.from(passwordHash(password, salt)), Buffer.from(stored));
}

interface DemoThread { contact: string; name: string; texts: string[]; minutes?: number; pending?: boolean }

export function openStore(config: PortalConfig) {
  const db = new DatabaseSync(config.dbPath, { timeout: 3000 });
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS portal_mode (mode TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS businesses (
      id TEXT PRIMARY KEY, waba_id TEXT NOT NULL, phone_id TEXT UNIQUE NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      business_id TEXT PRIMARY KEY REFERENCES businesses(id), email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES users(business_id), expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS knowledge (
      business_id TEXT PRIMARY KEY REFERENCES businesses(id), content TEXT NOT NULL, version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversations (
      business_id TEXT NOT NULL REFERENCES businesses(id), id TEXT NOT NULL,
      contact TEXT NOT NULL, contact_name TEXT NOT NULL, last_inbound_at INTEGER NOT NULL,
      last_message_at INTEGER NOT NULL, human_requested_at INTEGER,
      PRIMARY KEY (business_id, id), UNIQUE (business_id, contact)
    );
    CREATE INDEX IF NOT EXISTS inbox_order ON conversations(business_id, last_message_at, id);
    CREATE TABLE IF NOT EXISTS messages (
      business_id TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      provider_id TEXT, request_id TEXT, direction TEXT NOT NULL, kind TEXT NOT NULL, body TEXT,
      status TEXT NOT NULL, occurred_at INTEGER NOT NULL,
      PRIMARY KEY (business_id, id), UNIQUE (business_id, provider_id), UNIQUE(business_id, conversation_id, request_id),
      FOREIGN KEY (business_id, conversation_id) REFERENCES conversations(business_id, id)
    );
    CREATE INDEX IF NOT EXISTS thread_order ON messages(business_id, conversation_id, occurred_at, id);
  `);

  const get = <T,>(sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args) as T | undefined;
  const all = <T,>(sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args) as T[];
  const run = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args);
  function transaction<T>(callback: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  transaction(() => {
    const columns = new Set(all<{ name: string }>('PRAGMA table_info(conversations)').map(column => column.name));
    if (!columns.has('contact_phone')) {
      db.exec(`
        ALTER TABLE conversations ADD COLUMN contact_phone TEXT;
        ALTER TABLE conversations ADD COLUMN contact_user_id TEXT;
        ALTER TABLE conversations ADD COLUMN contact_username TEXT;
        UPDATE conversations SET contact_phone=contact;
        CREATE UNIQUE INDEX IF NOT EXISTS conversation_phone ON conversations(business_id, contact_phone);
        CREATE UNIQUE INDEX IF NOT EXISTS conversation_user ON conversations(business_id, contact_user_id);
      `);
    }
    const mode = config.demo ? 'demo' : 'live';
    const existing = get<{ mode: string }>('SELECT mode FROM portal_mode');
    if (existing && existing.mode !== mode) throw new Error('Usa bases distintas para demo y operación real.');
    run('INSERT OR IGNORE INTO portal_mode VALUES (?)', mode);
    for (const business of config.businesses) {
      const record = get<{ waba_id: string; phone_id: string }>('SELECT * FROM businesses WHERE id = ?', business.id);
      if (record && (record.waba_id !== business.wabaId || record.phone_id !== business.phoneId)) {
        throw new Error('La base ya está vinculada a otros números de WhatsApp.');
      }
      run('INSERT OR IGNORE INTO businesses VALUES (?, ?, ?)', business.id, business.wabaId, business.phoneId);
      const user = get<{ email: string; password_hash: string }>('SELECT * FROM users WHERE business_id = ?', business.id);
      if (!user || user.email !== business.email || !verifyPassword(business.password, user.password_hash)) {
        run('INSERT INTO users VALUES (?, ?, ?) ON CONFLICT(business_id) DO UPDATE SET email=excluded.email, password_hash=excluded.password_hash',
          business.id, business.email, passwordHash(business.password));
        run('DELETE FROM sessions WHERE business_id = ?', business.id);
      }
      run('INSERT OR IGNORE INTO knowledge VALUES (?, ?, 1)', business.id, JSON.stringify(blankKnowledge()));
    }
    run("UPDATE messages SET status = 'unknown' WHERE status = 'sending'");
  });

  const dummyHash = passwordHash(randomToken());
  return {
    db, get, all, run, transaction,
    authenticate(email: string, password: string) {
      const user = get<{ business_id: string; password_hash: string }>('SELECT * FROM users WHERE email = ?', email);
      const valid = verifyPassword(password, user?.password_hash ?? dummyHash);
      return valid && user ? user.business_id : null;
    },
    startSession(businessId: string, previousToken: string) {
      const token = randomToken();
      const now = Date.now();
      transaction(() => {
        run('DELETE FROM sessions WHERE expires_at <= ? OR token_hash = ?', now, tokenHash(previousToken ?? ''));
        run('INSERT INTO sessions VALUES (?, ?, ?)', tokenHash(token), businessId, now + sessionLength);
      });
      return token;
    },
    session(token: string) {
      return get<{ business_id: string }>('SELECT business_id FROM sessions WHERE token_hash = ? AND expires_at > ?', tokenHash(token), Date.now())?.business_id;
    },
    endSession(token: string) {
      run('DELETE FROM sessions WHERE token_hash = ?', tokenHash(token));
    },
    readKnowledge(businessId: string): Knowledge {
      const row = get<{ content: string; version: number }>('SELECT content, version FROM knowledge WHERE business_id = ?', businessId);
      if (!row) throw new Error('Falta la guía del negocio.');
      return { version: row.version, content: JSON.parse(row.content) };
    },
    saveKnowledge(businessId: string, version: number, content: KnowledgeContent) {
      return run('UPDATE knowledge SET content = ?, version = version + 1 WHERE business_id = ? AND version = ?',
        JSON.stringify(content), businessId, version).changes;
    },
    seedDemo(businessId: string, content: KnowledgeContent, conversations: DemoThread[]) {
      transaction(() => {
        if (get('SELECT 1 FROM conversations WHERE business_id = ? LIMIT 1', businessId)) return;
        run('UPDATE knowledge SET content = ? WHERE business_id = ? AND version = 1', JSON.stringify(content), businessId);
        for (const { contact, name, texts, pending, minutes = 10 } of conversations) {
          const id = randomUUID();
          const at = Date.now() - minutes * 60_000;
          run(`INSERT INTO conversations (business_id,id,contact,contact_name,last_inbound_at,last_message_at,human_requested_at,contact_phone)
            VALUES (?,?,?,?,?,?,?,?)`, businessId, id, contact, name, at, at, pending ? at : null, contact);
          texts.forEach((text, index) => run(`INSERT INTO messages
            (business_id, id, conversation_id, direction, kind, body, status, occurred_at) VALUES (?, ?, ?, ?, 'text', ?, ?, ?)`,
          businessId, randomUUID(), id, index % 2 ? 'out' : 'in', text, index % 2 ? 'delivered' : 'received', at - (texts.length - index - 1) * 60_000));
        }
      });
    },
  };
}
