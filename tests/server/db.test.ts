import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { openDatabase, type Db } from '../../server/db.ts';

const tempDirs: string[] = [];
const openDbs: Db[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'open-field-db-'));
  tempDirs.push(dir);
  return dir;
}

function open(dbPath: string): Db {
  const db = openDatabase(dbPath);
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    try {
      db?.close();
    } catch {
      // already closed by the test
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

type ColumnInfo = { name: string };

function columns(db: Db, table: string): string[] {
  return db.all<ColumnInfo>(`PRAGMA table_info(${table})`).map((row) => row.name);
}

function indexesOn(db: Db, table: string): string[][] {
  const list = db.all<{ name: string }>(`PRAGMA index_list(${table})`);
  return list.map((index) =>
    db.all<{ seqno: number; name: string }>(`PRAGMA index_info(${index.name})`).map((col) => col.name),
  );
}

test('migrates a fresh file database to user_version 2 with the exact tables', () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'data', 'open-field.db');
  const db = open(dbPath);

  assert.equal(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version, 2);
  const tables = db
    .all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map((row) => row.name);
  assert.deepEqual(tables, [
    'assets',
    'characters',
    'connections',
    'folders',
    'generations',
    'jobs',
    'models',
    'settings',
  ]);

  assert.deepEqual(columns(db, 'settings'), ['key', 'value_json', 'updated_at']);
  assert.deepEqual(columns(db, 'connections'), [
    'id',
    'name',
    'adapter',
    'base_url',
    'api_key',
    'headers_json',
    'enabled',
    'routing_priority',
    'concurrency',
    'created_at',
    'last_sync_at',
  ]);
  assert.deepEqual(columns(db, 'models'), [
    'connection_id',
    'model_id',
    'descriptor_json',
    'overrides_json',
    'sort_order',
    'updated_at',
  ]);
  assert.deepEqual(columns(db, 'generations'), [
    'id',
    'kind',
    'status',
    'target_mode',
    'connection_id',
    'model_id',
    'intent_json',
    'compiled_json',
    'prompt',
    'negative_prompt',
    'params_json',
    'cost_estimate_usd',
    'cost_actual_usd',
    'output_asset_ids_json',
    'error_json',
    'warnings_json',
    'created_at',
    'started_at',
    'finished_at',
  ]);
  assert.deepEqual(columns(db, 'jobs'), [
    'id',
    'generation_id',
    'connection_id',
    'state',
    'attempts',
    'next_poll_at',
    'provider_job_json',
    'cancel_requested',
    'last_error',
    'created_at',
    'updated_at',
  ]);
  assert.deepEqual(columns(db, 'assets'), [
    'id',
    'kind',
    'mime',
    'ext',
    'path',
    'bytes',
    'width',
    'height',
    'duration_ms',
    'sha256',
    'source',
    'generation_id',
    'name',
    'favorite',
    'folder_id',
    'tags_json',
    'meta_json',
    'created_at',
  ]);
  assert.deepEqual(columns(db, 'folders'), ['id', 'name', 'parent_id', 'created_at']);
  assert.deepEqual(columns(db, 'characters'), [
    'id',
    'name',
    'description',
    'reference_asset_ids_json',
    'default_look_id',
    'created_at',
    'updated_at',
  ]);

  assert.ok(indexesOn(db, 'jobs').some((cols) => cols.join(',') === 'state,created_at'));
  assert.ok(indexesOn(db, 'assets').some((cols) => cols.join(',') === 'created_at'));
  assert.ok(indexesOn(db, 'generations').some((cols) => cols.join(',') === 'created_at'));
});

test('sets WAL, foreign_keys, busy_timeout, and private permissions', () => {
  const dir = makeTempDir();
  const dataDir = path.join(dir, 'data');
  const dbPath = path.join(dataDir, 'open-field.db');
  const db = open(dbPath);

  assert.equal(db.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode, 'wal');
  assert.equal(db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys, 1);
  assert.equal(db.get<{ timeout: number }>('PRAGMA busy_timeout')?.timeout, 5000);
  assert.equal(db.raw.isOpen, true);

  assert.equal(statSync(dataDir).mode & 0o777, 0o700);
  assert.equal(statSync(dbPath).mode & 0o777, 0o600);
  for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(sidecar)) {
      assert.equal(statSync(sidecar).mode & 0o777, 0o600, sidecar);
    }
  }
});

test('reopening a database keeps data and does not re-run migrations', () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'open-field.db');
  const first = open(dbPath);
  first.run(
    'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)',
    'routing',
    '{"preferLocal":true}',
    '2026-01-01T00:00:00.000Z',
  );
  first.close();

  const second = open(dbPath);
  const row = second.get<{ key: string; value_json: string; updated_at: string }>(
    'SELECT key, value_json, updated_at FROM settings WHERE key = ?',
    'routing',
  );
  assert.deepEqual(row ? { ...row } : row, {
    key: 'routing',
    value_json: '{"preferLocal":true}',
    updated_at: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(second.get<{ user_version: number }>('PRAGMA user_version')?.user_version, 2);
});

test('enforces foreign keys and cascades models and jobs', () => {
  const dir = makeTempDir();
  const db = open(path.join(dir, 'open-field.db'));
  const now = '2026-01-01T00:00:00.000Z';

  db.run(
    'INSERT INTO connections (id, name, adapter, base_url, created_at) VALUES (?, ?, ?, ?, ?)',
    'con_1',
    'Local',
    'openai',
    'http://127.0.0.1:1234/v1',
    now,
  );
  db.run(
    'INSERT INTO models (connection_id, model_id, descriptor_json, updated_at) VALUES (?, ?, ?, ?)',
    'con_1',
    'flux',
    '{}',
    now,
  );
  db.run(
    `INSERT INTO generations (id, kind, status, target_mode, connection_id, model_id, intent_json, prompt, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    'gen_1',
    'image',
    'queued',
    'auto',
    'con_1',
    'flux',
    '{}',
    'a red fox',
    now,
  );
  db.run(
    `INSERT INTO jobs (id, generation_id, connection_id, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    'job_1',
    'gen_1',
    'con_1',
    'queued',
    now,
    now,
  );

  assert.throws(() =>
    db.run(
      `INSERT INTO jobs (id, generation_id, connection_id, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      'job_orphan',
      'gen_missing',
      'con_1',
      'queued',
      now,
      now,
    ),
  );

  db.run('DELETE FROM connections WHERE id = ?', 'con_1');
  assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM models')?.n, 0);

  db.run('DELETE FROM generations WHERE id = ?', 'gen_1');
  assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM jobs')?.n, 0);
});

test('assets folder reference is cleared when the folder is deleted', () => {
  const dir = makeTempDir();
  const db = open(path.join(dir, 'open-field.db'));
  const now = '2026-01-01T00:00:00.000Z';

  db.run('INSERT INTO folders (id, name, created_at) VALUES (?, ?, ?)', 'fld_1', 'Shoots', now);
  db.run(
    `INSERT INTO assets (id, kind, mime, ext, path, bytes, sha256, source, name, folder_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    'ast_1',
    'image',
    'image/png',
    'png',
    'ast_1.png',
    10,
    'abc',
    'upload',
    'Test',
    'fld_1',
    now,
  );

  db.run('DELETE FROM folders WHERE id = ?', 'fld_1');
  const asset = db.get<{ folder_id: string | null }>('SELECT folder_id FROM assets WHERE id = ?', 'ast_1');
  assert.equal(asset?.folder_id, null);
});

test('transaction commits, rolls back on error, and supports nesting via savepoints', () => {
  const dir = makeTempDir();
  const db = open(path.join(dir, 'open-field.db'));
  const now = '2026-01-01T00:00:00.000Z';

  const result = db.transaction(() => {
    db.run(
      'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)',
      'a',
      '1',
      now,
    );
    db.run(
      'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)',
      'b',
      '2',
      now,
    );
    return 'ok';
  });
  assert.equal(result, 'ok');
  assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM settings')?.n, 2);

  assert.throws(() => {
    db.transaction(() => {
      db.run(
        'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)',
        'c',
        '3',
        now,
      );
      throw new Error('rollback please');
    });
  }, /rollback please/);
  assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM settings')?.n, 2);

  db.transaction(() => {
    db.run(
      'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)',
      'outer',
      '4',
      now,
    );
    try {
      db.transaction(() => {
        db.run(
          'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)',
          'inner',
          '5',
          now,
        );
        throw new Error('inner failure');
      });
    } catch {
      // inner savepoint rolled back; outer transaction continues
    }
  });
  const keys = db.all<{ key: string }>('SELECT key FROM settings ORDER BY key').map((row) => row.key);
  assert.deepEqual(keys, ['a', 'b', 'outer']);
});

test('run reports changes and lastInsertRowid, and supports typed get/all', () => {
  const dir = makeTempDir();
  const db = open(path.join(dir, 'open-field.db'));
  const now = '2026-01-01T00:00:00.000Z';

  const changes = db.run(
    'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)',
    'k',
    '"v"',
    now,
  );
  assert.equal(Number(changes.changes), 1);
  assert.equal(typeof changes.lastInsertRowid, 'number');
  assert.equal(
    db.get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', 'k')?.value_json,
    '"v"',
  );
  assert.equal(db.get('SELECT value_json FROM settings WHERE key = ?', 'missing'), undefined);
  assert.deepEqual(
    db.all<{ key: string }>('SELECT key FROM settings').map((row) => ({ ...row })),
    [{ key: 'k' }],
  );
});

test('supports :memory: databases for tests', () => {
  const db = open(':memory:');
  assert.equal(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version, 2);
  assert.equal(db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys, 1);
  assert.equal(
    db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'assets'",
    )?.n,
    1,
  );
  db.close();
  assert.equal(db.raw.isOpen, false);
  db.close();
});
