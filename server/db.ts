import { chmodSync, existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { ensureParentDir, PRIVATE_FILE_MODE } from './lib/files.ts';

export type SqlParam = null | number | bigint | string | Uint8Array;

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface Db {
  /** Underlying node:sqlite connection for statements/PRAGMAs not covered by helpers. */
  readonly raw: DatabaseSync;
  /** Resolved database path, or ':memory:'. */
  readonly path: string;
  prepare(sql: string): StatementSync;
  get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): T | undefined;
  all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): T[];
  run(sql: string, ...params: SqlParam[]): RunResult;
  exec(sql: string): void;
  /**
   * Run `fn` inside a transaction (BEGIN IMMEDIATE), or a savepoint when
   * already inside one. `fn` must be synchronous; a thrown error rolls back.
   */
  transaction<T>(fn: () => T): T;
  /** Close the connection. Safe to call more than once. */
  close(): void;
}

const MIGRATION_V1 = `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  adapter TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key TEXT,
  headers_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  routing_priority INTEGER NOT NULL DEFAULT 100,
  concurrency INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_sync_at TEXT
);

CREATE TABLE models (
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  descriptor_json TEXT NOT NULL,
  overrides_json TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (connection_id, model_id)
);

CREATE TABLE generations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  target_mode TEXT NOT NULL,
  connection_id TEXT,
  model_id TEXT,
  intent_json TEXT NOT NULL,
  compiled_json TEXT,
  prompt TEXT NOT NULL,
  negative_prompt TEXT,
  params_json TEXT,
  cost_estimate_usd REAL,
  cost_actual_usd REAL,
  output_asset_ids_json TEXT NOT NULL DEFAULT '[]',
  error_json TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL UNIQUE REFERENCES generations(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_poll_at TEXT,
  provider_job_json TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  ext TEXT NOT NULL,
  path TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  duration_ms INTEGER,
  sha256 TEXT NOT NULL,
  source TEXT NOT NULL,
  generation_id TEXT,
  name TEXT NOT NULL,
  favorite INTEGER NOT NULL DEFAULT 0,
  folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_jobs_state_created_at ON jobs(state, created_at);
CREATE INDEX idx_assets_created_at ON assets(created_at);
CREATE INDEX idx_generations_created_at ON generations(created_at);
`;

const MIGRATION_V2 = `
CREATE TABLE characters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  reference_asset_ids_json TEXT NOT NULL DEFAULT '[]',
  default_look_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const MIGRATIONS: readonly string[] = [MIGRATION_V1, MIGRATION_V2];

function migrate(raw: DatabaseSync): void {
  const row = raw.prepare('PRAGMA user_version').get() as { user_version?: number | bigint } | undefined;
  let version = Number(row?.user_version ?? 0);
  if (version > MIGRATIONS.length) {
    throw new Error(
      `Database schema version ${version} is newer than this build supports (${MIGRATIONS.length}).`,
    );
  }
  while (version < MIGRATIONS.length) {
    const next = version + 1;
    const sql = MIGRATIONS[version];
    if (!sql) {
      break;
    }
    raw.exec('BEGIN IMMEDIATE');
    try {
      raw.exec(sql);
      raw.exec(`PRAGMA user_version = ${next}`);
      raw.exec('COMMIT');
    } catch (error) {
      try {
        raw.exec('ROLLBACK');
      } catch {
        // Ignore rollback failures and surface the original migration error.
      }
      throw error;
    }
    version = next;
  }
}

function isThenable(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

export function openDatabase(dbPath: string): Db {
  if (typeof dbPath !== 'string' || dbPath.length === 0) {
    throw new Error('openDatabase requires a file path or ":memory:".');
  }
  const inMemory = dbPath === ':memory:';
  const resolvedPath = inMemory ? ':memory:' : path.resolve(dbPath);
  if (!inMemory) {
    ensureParentDir(resolvedPath);
  }

  const raw = new DatabaseSync(resolvedPath);
  try {
    if (!inMemory) {
      chmodSync(resolvedPath, PRIVATE_FILE_MODE);
    }
    raw.exec('PRAGMA journal_mode = WAL');
    raw.exec('PRAGMA foreign_keys = ON');
    raw.exec('PRAGMA busy_timeout = 5000');
    raw.exec('PRAGMA synchronous = NORMAL');
    migrate(raw);
    if (!inMemory) {
      chmodSync(resolvedPath, PRIVATE_FILE_MODE);
      for (const sidecar of [`${resolvedPath}-wal`, `${resolvedPath}-shm`]) {
        if (existsSync(sidecar)) {
          chmodSync(sidecar, PRIVATE_FILE_MODE);
        }
      }
    }
  } catch (error) {
    try {
      raw.close();
    } catch {
      // Ignore close failures while propagating the original error.
    }
    throw error;
  }

  let depth = 0;

  const db: Db = {
    raw,
    path: resolvedPath,
    prepare(sql: string): StatementSync {
      return raw.prepare(sql);
    },
    get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): T | undefined {
      return raw.prepare(sql).get(...params) as unknown as T | undefined;
    },
    all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): T[] {
      return raw.prepare(sql).all(...params) as unknown as T[];
    },
    run(sql: string, ...params: SqlParam[]): RunResult {
      const result = raw.prepare(sql).run(...params);
      return {
        changes: Number(result.changes),
        lastInsertRowid: Number(result.lastInsertRowid),
      };
    },
    exec(sql: string): void {
      raw.exec(sql);
    },
    transaction<T>(fn: () => T): T {
      const outer = depth === 0;
      const savepoint = `open_field_sp_${depth}`;
      raw.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
      depth += 1;

      const rollback = (): void => {
        depth -= 1;
        try {
          if (outer) {
            raw.exec('ROLLBACK');
          } else {
            raw.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
            raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
          }
        } catch {
          // Ignore rollback failures; the original error is more useful.
        }
      };

      let result: T;
      try {
        result = fn();
      } catch (error) {
        rollback();
        throw error;
      }
      if (isThenable(result)) {
        rollback();
        throw new Error('db.transaction() callback must be synchronous.');
      }

      depth -= 1;
      try {
        raw.exec(outer ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
      } catch (error) {
        if (outer) {
          try {
            raw.exec('ROLLBACK');
          } catch {
            // Ignore rollback failures; surface the commit error.
          }
        }
        throw error;
      }
      return result;
    },
    close(): void {
      if (raw.isOpen) {
        raw.close();
      }
    },
  };

  return db;
}
