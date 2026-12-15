import type { DatabaseConfig } from './types.ts';

type Value = string | number | null;

export interface Queries {
  get<T>(sql: string, ...values: Value[]): Promise<T | undefined>;
  all<T>(sql: string, ...values: Value[]): Promise<T[]>;
  run(sql: string, ...values: Value[]): Promise<number>;
  exec(sql: string): Promise<void>;
}

export interface Database extends Queries {
  transaction<T>(work: (tx: Queries) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// The shared SQL prefixes table names with @. SQLite keeps its existing table names.
const tables = (sql: string, prefix: string) => sql.replace(/@(?=[a-z_])/g, prefix);

async function sqlite(path: string): Promise<Database> {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { timeout: 3000 });
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  const direct: Queries = {
    async get<T>(sql: string, ...args: Value[]) { return db.prepare(tables(sql, '')).get(...args) as T | undefined; },
    async all<T>(sql: string, ...args: Value[]) { return db.prepare(tables(sql, '')).all(...args) as T[]; },
    async run(sql, ...args) { return Number(db.prepare(tables(sql, '')).run(...args).changes); },
    async exec(sql) { db.exec(tables(sql, '')); },
  };
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const operation = queue.then(work);
    queue = operation.catch(() => undefined);
    return operation;
  }
  return {
    get: (sql, ...args) => serial(() => direct.get(sql, ...args)),
    all: (sql, ...args) => serial(() => direct.all(sql, ...args)),
    run: (sql, ...args) => serial(() => direct.run(sql, ...args)),
    exec: sql => serial(() => direct.exec(sql)),
    close: () => serial(async () => { db.close(); }),
    transaction: work => serial(async () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await work(direct);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }),
  };
}

async function postgres(url: string): Promise<Database> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString: url, max: 3, idleTimeoutMillis: 5000, connectionTimeoutMillis: 8000,
    types: { getTypeParser: (oid, format) => oid === 20 && format !== 'binary' ? Number : pg.types.getTypeParser(oid, format) },
  });
  pool.on('error', error => console.error('Conexión inactiva de PostgreSQL:', error.name));
  if (process.env.VERCEL === '1') {
    const { attachDatabasePool } = await import('@vercel/functions');
    attachDatabasePool(pool);
  }

  function queries(client: import('pg').Pool | import('pg').PoolClient): Queries {
    function query(sql: string, args: Value[] = []) {
      let index = 0;
      return client.query(tables(sql, 'portal_whats.').replace(/\?/g, () => `$${++index}`), args);
    }
    return {
      async get<T>(sql: string, ...args: Value[]) { return (await query(sql, args)).rows[0] as T | undefined; },
      async all<T>(sql: string, ...args: Value[]) { return (await query(sql, args)).rows as T[]; },
      async run(sql, ...args) { return (await query(sql, args)).rowCount ?? 0; },
      async exec(sql) { await query(sql); },
    };
  }

  return {
    ...queries(pool), close: () => pool.end(),
    async transaction(work) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query('BEGIN');
        // Serialize the short state changes that previously used BEGIN IMMEDIATE in SQLite.
        await client.query("SELECT pg_advisory_xact_lock(hashtext('portal-whats'), 1)");
        const result = await work(queries(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try { await client.query('ROLLBACK'); }
        catch { discard = true; }
        throw error;
      } finally {
        client.release(discard);
      }
    },
  };
}

export function openDatabase(config: DatabaseConfig) {
  return config.kind === 'postgres' ? postgres(config.url) : sqlite(config.path);
}
