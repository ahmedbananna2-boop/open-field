import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { loadConfig } from '../../server/config.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'open-field-config-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function envWith(dataDir: string, extra: Record<string, string> = {}): Record<string, string> {
  return { OPENFIELD_DATA_DIR: dataDir, ...extra };
}

test('defaults: loopback host, port 4780, env data dir, no auth', () => {
  const dataDir = path.join(makeTempDir(), 'data');
  const config = loadConfig(envWith(dataDir), []);

  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 4780);
  assert.equal(config.dataDir, path.resolve(dataDir));
  assert.equal(config.authRequired, false);
  assert.equal(config.token, null);
  assert.equal(config.tokenGenerated, false);
  assert.equal(config.version, '0.1.0');
  assert.equal(config.maxUploadBytes, 200 * 1024 * 1024);
  assert.equal(config.maxMediaBytes, 200 * 1024 * 1024);
  assert.equal(path.isAbsolute(config.staticDir), true);
  assert.equal(path.basename(config.staticDir), 'dist');
  assert.equal(statSync(config.dataDir).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(config.dataDir, 'media')).mode & 0o777, 0o700);
});

test('reads port, host, token, and size limits from env', () => {
  const dataDir = path.join(makeTempDir(), 'data');
  const config = loadConfig(
    envWith(dataDir, {
      PORT: '5123',
      HOST: 'localhost',
      OPENFIELD_TOKEN: 'loopback-token',
      OPENFIELD_MAX_UPLOAD_BYTES: '4096',
      OPENFIELD_MAX_MEDIA_BYTES: '8192',
    }),
    [],
  );

  assert.equal(config.host, 'localhost');
  assert.equal(config.port, 5123);
  assert.equal(config.token, 'loopback-token');
  assert.equal(config.tokenGenerated, false);
  assert.equal(config.authRequired, false);
  assert.equal(config.maxUploadBytes, 4096);
  assert.equal(config.maxMediaBytes, 8192);
});

test('argv flags override env and accept --flag=value', () => {
  const dataDir = path.join(makeTempDir(), 'data');
  const config = loadConfig(envWith(dataDir, { PORT: '9000', HOST: '0.0.0.0' }), [
    '--port=0',
    '--host',
    '127.0.0.1',
  ]);

  assert.equal(config.port, 0);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.authRequired, false);
  assert.equal(existsSync(path.join(dataDir, 'access-token')), false);
});

test('rejects invalid port values', () => {
  const dataDir = path.join(makeTempDir(), 'data');
  for (const bad of ['abc', '-1', '65536', '1.5', '']) {
    if (bad === '') {
      continue;
    }
    assert.throws(() => loadConfig(envWith(dataDir, { PORT: bad }), []), /PORT|port/);
  }
  assert.throws(() => loadConfig(envWith(dataDir), ['--port', 'abc']), /port/i);
  assert.throws(() => loadConfig(envWith(dataDir), ['--port']), /port/i);
  assert.throws(() => loadConfig(envWith(dataDir), ['--host']), /host/i);
});

test('rejects invalid size limits', () => {
  const dataDir = path.join(makeTempDir(), 'data');
  for (const bad of ['0', '-1', 'abc', '1.5']) {
    assert.throws(
      () => loadConfig(envWith(dataDir, { OPENFIELD_MAX_UPLOAD_BYTES: bad }), []),
      /OPENFIELD_MAX_UPLOAD_BYTES/,
    );
    assert.throws(
      () => loadConfig(envWith(dataDir, { OPENFIELD_MAX_MEDIA_BYTES: bad }), []),
      /OPENFIELD_MAX_MEDIA_BYTES/,
    );
  }
});

test('non-loopback host generates and persists an access token (0600)', () => {
  const dataDir = path.join(makeTempDir(), 'data');
  const previousUmask = process.umask(0o000);
  let first;
  let second;
  try {
    first = loadConfig(envWith(dataDir), ['--host', '0.0.0.0']);
    second = loadConfig(envWith(dataDir), ['--host', '0.0.0.0']);
  } finally {
    process.umask(previousUmask);
  }

  const tokenPath = path.join(dataDir, 'access-token');
  assert.equal(first.authRequired, true);
  assert.equal(first.tokenGenerated, true);
  assert.equal(typeof first.token, 'string');
  assert.ok((first.token ?? '').length >= 32);
  assert.equal(existsSync(tokenPath), true);
  assert.equal(statSync(tokenPath).mode & 0o777, 0o600);
  assert.equal(readFileSync(tokenPath, 'utf8').trim(), first.token);
  assert.equal(statSync(dataDir).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(dataDir, 'media')).mode & 0o777, 0o700);

  assert.equal(second.authRequired, true);
  assert.equal(second.token, first.token);
  assert.equal(second.tokenGenerated, false);
});

test('non-loopback host uses OPENFIELD_TOKEN when non-empty and does not create a token file', () => {
  const dataDir = path.join(makeTempDir(), 'data');
  const config = loadConfig(envWith(dataDir, { OPENFIELD_TOKEN: 'env-secret-token' }), [
    '--host',
    '0.0.0.0',
  ]);

  assert.equal(config.authRequired, true);
  assert.equal(config.token, 'env-secret-token');
  assert.equal(config.tokenGenerated, false);
  assert.equal(existsSync(path.join(dataDir, 'access-token')), false);
});

test('empty OPENFIELD_TOKEN is treated as unset', () => {
  const dataDir = path.join(makeTempDir(), 'data');
  const config = loadConfig(envWith(dataDir, { OPENFIELD_TOKEN: '' }), ['--host', '0.0.0.0']);

  assert.equal(config.authRequired, true);
  assert.equal(config.tokenGenerated, true);
  assert.ok((config.token ?? '').length >= 32);
  assert.equal(existsSync(path.join(dataDir, 'access-token')), true);
});

test('all loopback spellings are unauthenticated and never create a token file', () => {
  for (const host of ['127.0.0.1', 'localhost', '::1']) {
    const dataDir = path.join(makeTempDir(), 'data');
    const config = loadConfig(envWith(dataDir), ['--host', host]);
    assert.equal(config.authRequired, false, host);
    assert.equal(config.tokenGenerated, false, host);
    assert.equal(config.token, null, host);
    assert.equal(existsSync(path.join(dataDir, 'access-token')), false, host);
  }
});
