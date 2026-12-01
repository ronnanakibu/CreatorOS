import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

export type SqliteRuntime = 'bun' | 'node';
export type SqliteParam = string | number | bigint | Uint8Array | null;
export type SqliteInputParam = SqliteParam | boolean | undefined;

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface SqliteStatement {
  get<T = Record<string, unknown>>(...params: SqliteInputParam[]): T | undefined;
  all<T = Record<string, unknown>>(...params: SqliteInputParam[]): T[];
  run(...params: SqliteInputParam[]): SqliteRunResult;
}

export interface SqliteDatabase {
  readonly runtime: SqliteRuntime;
  readonly dbPath: string;
  readonly isOpen: boolean;
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  pragma(statement: string): unknown;
  transaction<T>(fn: () => T, mode?: 'DEFERRED' | 'IMMEDIATE' | 'EXCLUSIVE'): T;
  close(): void;
}

interface RawStatementLike {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes?: number; lastInsertRowid?: number | bigint } | void;
}

interface RawDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): RawStatementLike;
  close(): void;
}

type BunSqliteConstructor = new (
  filename: string,
  options?: { create?: boolean; readwrite?: boolean; readonly?: boolean }
) => RawDatabaseLike;

type NodeSqliteConstructor = new (
  location: string,
  options?: { open?: boolean; readOnly?: boolean }
) => RawDatabaseLike;

let cachedDriver:
  | { runtime: 'bun'; Database: BunSqliteConstructor }
  | { runtime: 'node'; DatabaseSync: NodeSqliteConstructor }
  | null = null;

function resolveSqliteDriver():
  | { runtime: 'bun'; Database: BunSqliteConstructor }
  | { runtime: 'node'; DatabaseSync: NodeSqliteConstructor } {
  if (cachedDriver) return cachedDriver;

  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
  const req = createRequire(import.meta.url);

  if (isBun) {
    const bunSqlite = req('bun:sqlite') as { Database: BunSqliteConstructor };
    cachedDriver = { runtime: 'bun', Database: bunSqlite.Database };
    return cachedDriver;
  }

  const processWithBuiltin = process as typeof process & {
    getBuiltinModule?: (id: string) => unknown;
  };
  const nodeSqlite = (
    processWithBuiltin.getBuiltinModule
      ? processWithBuiltin.getBuiltinModule('node:sqlite')
      : req('node:sqlite')
  ) as { DatabaseSync: NodeSqliteConstructor } | undefined;

  if (!nodeSqlite?.DatabaseSync) {
    throw new Error(
      'SQLITE_RUNTIME_UNAVAILABLE: Neither bun:sqlite nor node:sqlite (Node >= 22.5) is available in this runtime.'
    );
  }

  cachedDriver = { runtime: 'node', DatabaseSync: nodeSqlite.DatabaseSync };
  return cachedDriver;
}

export function detectSqliteRuntime(): SqliteRuntime {
  return resolveSqliteDriver().runtime;
}

function normalizeParam(value: SqliteInputParam): SqliteParam {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function normalizeParams(params: SqliteInputParam[]): SqliteParam[] {
  return params.map(normalizeParam);
}

function normalizeRow<T>(row: unknown): T | undefined {
  if (row === undefined || row === null) return undefined;
  if (typeof row === 'object') {
    return Object.assign({}, row) as T;
  }
  return row as T;
}

class UnifiedSqliteStatement implements SqliteStatement {
  constructor(private readonly raw: RawStatementLike) {}

  get<T = Record<string, unknown>>(...params: SqliteInputParam[]): T | undefined {
    const row = this.raw.get(...normalizeParams(params));
    return normalizeRow<T>(row);
  }

  all<T = Record<string, unknown>>(...params: SqliteInputParam[]): T[] {
    const rows = this.raw.all(...normalizeParams(params));
    if (!Array.isArray(rows)) return [];
    return rows.map((row) => normalizeRow<T>(row) as T);
  }

  run(...params: SqliteInputParam[]): SqliteRunResult {
    const res = this.raw.run(...normalizeParams(params));
    return {
      changes: typeof res?.changes === 'number' ? res.changes : 0,
      lastInsertRowid: res?.lastInsertRowid ?? 0,
    };
  }
}

class UnifiedSqliteDatabase implements SqliteDatabase {
  private closed = false;
  private txDepth = 0;

  constructor(
    public readonly runtime: SqliteRuntime,
    public readonly dbPath: string,
    private readonly raw: RawDatabaseLike
  ) {}

  get isOpen(): boolean {
    return !this.closed;
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    return new UnifiedSqliteStatement(this.raw.prepare(sql));
  }

  pragma(statement: string): unknown {
    const trimmed = statement.trim().replace(/^PRAGMA\s+/i, '').replace(/;+$/, '');
    const stmt = this.raw.prepare(`PRAGMA ${trimmed}`);
    const row = stmt.get();
    return normalizeRow(row);
  }

  transaction<T>(fn: () => T, mode: 'DEFERRED' | 'IMMEDIATE' | 'EXCLUSIVE' = 'IMMEDIATE'): T {
    if (this.txDepth > 0) {
      const spName = `sp_${this.txDepth}`;
      this.txDepth += 1;
      this.raw.exec(`SAVEPOINT ${spName}`);
      try {
        const result = fn();
        this.raw.exec(`RELEASE SAVEPOINT ${spName}`);
        return result;
      } catch (err) {
        try {
          this.raw.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
          this.raw.exec(`RELEASE SAVEPOINT ${spName}`);
        } catch {
          // ignore secondary rollback failure
        }
        throw err;
      } finally {
        this.txDepth -= 1;
      }
    }

    this.txDepth += 1;
    this.raw.exec(`BEGIN ${mode}`);
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // ignore secondary rollback failure
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.raw.close();
  }
}

export function openSqliteConnection(
  dbPath: string,
  options: { readonly?: boolean; enforcePragmas?: boolean } = {}
): SqliteDatabase {
  const isMemory = dbPath === ':memory:' || dbPath.startsWith('file:');
  const resolvedPath = isMemory ? dbPath : path.resolve(dbPath);
  const existedBefore = !isMemory && fs.existsSync(resolvedPath);

  if (!isMemory && !options.readonly) {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true, mode: 0o700 });
  }

  const driver = resolveSqliteDriver();
  const raw =
    driver.runtime === 'bun'
      ? new driver.Database(resolvedPath, {
          create: !options.readonly,
          readwrite: !options.readonly,
          readonly: Boolean(options.readonly),
        })
      : new driver.DatabaseSync(resolvedPath, {
          open: true,
          readOnly: Boolean(options.readonly),
        });

  if (!isMemory && !existedBefore && !options.readonly) {
    try {
      fs.chmodSync(resolvedPath, 0o600);
    } catch {
      // ignore chmod failures on unsupported filesystems (e.g., Windows)
    }
  }

  const db = new UnifiedSqliteDatabase(driver.runtime, resolvedPath, raw);

  if (options.enforcePragmas !== false) {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA foreign_keys = ON;');
    if (!options.readonly && !isMemory) {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
    }
    db.exec('PRAGMA temp_store = MEMORY;');
  }

  return db;
}
