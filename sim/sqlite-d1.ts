/**
 * Runs our D1 store on Node's built-in SQLite, so tests and the simulator use the real SQL
 * and the real migration file without any Cloudflare account. Node only, never deployed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { D1Database, D1PreparedStatement, D1Result } from '../src/store/d1';

type Param = null | number | bigint | string;

function toParam(v: unknown): Param {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'string') return v;
  return JSON.stringify(v);
}

class Statement implements D1PreparedStatement {
  constructor(
    private db: DatabaseSync,
    private sql: string,
    private params: Param[] = [],
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new Statement(this.db, this.sql, values.map(toParam));
  }

  async first<T>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params);
    return (row as T | undefined) ?? null;
  }

  async all<T>(): Promise<D1Result<T>> {
    const rows = this.db.prepare(this.sql).all(...this.params) as T[];
    return { results: rows, success: true, meta: {} };
  }

  async run(): Promise<D1Result> {
    const info = this.db.prepare(this.sql).run(...this.params);
    return { success: true, meta: { changes: Number(info.changes) } };
  }
}

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

/** Opens an SQLite database (in memory by default) and applies every migration. */
export function createSqliteD1(path = ':memory:'): D1Database & { close(): void } {
  const db = new DatabaseSync(path);
  // A file database may be shared by the local server and `npm run sim -- --save`: wait instead of failing.
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  // Like Cloudflare, remember which migration files already ran, so a saved local database
  // (npm run local) gets each new file exactly once. 0001 is safe to run again on old databases.
  db.exec('CREATE TABLE IF NOT EXISTS _sim_migrations (name TEXT PRIMARY KEY)');
  const done = new Set(db.prepare('SELECT name FROM _sim_migrations').all().map((r) => String((r as { name: unknown }).name)));
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
    db.prepare('INSERT INTO _sim_migrations (name) VALUES (?)').run(file);
  }
  return {
    prepare: (sql: string) => new Statement(db, sql),
    exec: async (sql: string) => db.exec(sql),
    close: () => db.close(),
  };
}
