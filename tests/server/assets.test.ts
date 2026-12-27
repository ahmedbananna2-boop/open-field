import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../../server/app.ts';
import { loadConfig, type Config } from '../../server/config.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import { createEventHub, type EventHub, type ServerEvent } from '../../server/events.ts';
import { createAsset } from '../../server/stores/assets.ts';

const SUPPORTED_MESSAGE =
  'Only PNG, JPEG, WebP, GIF, MP4, WebM, MOV, MP3, WAV, M4A, OGG, and FLAC files are supported.';

let server: Server;
let db: Db;
let events: EventHub;
let config: Config;
let tempDir = '';
let baseUrl = '';
let receivedEvents: ServerEvent[];

function tinyPng(width: number, height: number): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  header[24] = 8;
  header[25] = 2;
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([header, iend]);
}

function tinyMp4(): Buffer {
  const buffer = Buffer.alloc(24);
  buffer.writeUInt32BE(24, 0);
  buffer.write('ftyp', 4, 'ascii');
  buffer.write('isom', 8, 'ascii');
  buffer.write('isommp42', 16, 'ascii');
  return buffer;
}

function tinyMp3(): Buffer {
  return Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x64]);
}

beforeEach(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'open-field-assets-'));
  const dataDir = path.join(tempDir, 'data');
  const staticDir = path.join(tempDir, 'dist');
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Open Field</title>');
  config = {
    ...loadConfig({ OPENFIELD_DATA_DIR: dataDir, PORT: '0' }, []),
    staticDir,
    maxUploadBytes: 4096,
  };
  db = openDatabase(path.join(config.dataDir, 'open-field.db'));
  events = createEventHub();
  receivedEvents = [];
  events.subscribe((event) => receivedEvents.push(event));
  server = createServer(createApp({ config, db, events }));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  db.close();
  rmSync(tempDir, { recursive: true, force: true });
});

async function api(
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: any; text: string; res: Response }> {
  const requestHeaders: Record<string, string> = { ...headers };
  let payload: string | Buffer | undefined;
  if (body !== undefined) {
    if (body instanceof Uint8Array) {
      payload = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    } else {
      requestHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: requestHeaders,
    body: payload,
  });
  const text = await res.text();
  let json: any;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  return { status: res.status, json, text, res };
}

async function upload(
  bytes: Uint8Array,
  options: { name?: string; folderId?: string; contentType?: string } = {},
): Promise<{ status: number; json: any; text: string }> {
  const query = new URLSearchParams();
  if (options.name !== undefined) {
    query.set('name', options.name);
  }
  if (options.folderId !== undefined) {
    query.set('folderId', options.folderId);
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return api('POST', `/api/uploads${suffix}`, bytes, {
    'Content-Type': options.contentType ?? 'application/octet-stream',
  });
}

function collectFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

async function uploadPng(name: string, width = 64, height = 48): Promise<any> {
  const result = await upload(tinyPng(width, height), { name });
  assert.strictEqual(result.status, 201, result.text);
  return result.json.asset;
}

function setCreatedAt(id: string, iso: string): void {
  db.run('UPDATE assets SET created_at = ? WHERE id = ?', iso, id);
}

test('uploads sniff magic bytes, persist files privately, and reject bad input', async () => {
  const png = tinyPng(640, 480);
  const forwardSlash = await upload(png, { name: 'Résumé 写真 100%.png', contentType: 'image/jpeg' });
  assert.strictEqual(forwardSlash.status, 201, forwardSlash.text);
  const asset = forwardSlash.json.asset;
  assert.match(asset.id, /^ast_/);
  assert.strictEqual(asset.kind, 'image');
  assert.strictEqual(asset.mime, 'image/png');
  assert.strictEqual(asset.ext, 'png');
  assert.strictEqual(asset.bytes, png.byteLength);
  assert.strictEqual(asset.width, 640);
  assert.strictEqual(asset.height, 480);
  assert.strictEqual(asset.durationMs, null);
  assert.match(asset.sha256, /^[0-9a-f]{64}$/);
  assert.strictEqual(asset.source, 'upload');
  assert.strictEqual(asset.generationId, null);
  assert.strictEqual(asset.name, 'Résumé 写真 100%.png');
  assert.strictEqual(asset.favorite, false);
  assert.strictEqual(asset.folderId, null);
  assert.deepEqual(asset.tags, []);
  assert.deepEqual(asset.meta, {});
  assert.ok(Number.isFinite(Date.parse(asset.createdAt)));
  assert.strictEqual(asset.url, `/api/assets/${asset.id}/file`);
  assert.strictEqual(asset.generation, null);
  assert.strictEqual('path' in asset, false);
  assert.strictEqual(forwardSlash.text.includes(config.dataDir), false);
  assert.strictEqual(forwardSlash.text.includes(path.join(config.dataDir, 'media')), false);
  assert.ok(receivedEvents.some((event) => event.type === 'asset.created' && event.assetId === asset.id));

  const mediaDir = path.join(config.dataDir, 'media');
  const files = collectFiles(mediaDir);
  assert.strictEqual(files.length, 1);
  const stored = files[0]!;
  assert.ok(stored.startsWith(mediaDir + path.sep));
  assert.strictEqual(statSync(stored).size, png.byteLength);
  assert.strictEqual(Buffer.compare(Buffer.from(await (await fetch(`${baseUrl}${asset.url}`)).arrayBuffer()), png), 0);

  // Wrong declared Content-Type and a misleading filename still sniff PNG.
  const mislabeled = await upload(tinyPng(2, 3), { name: 'photo.jpg', contentType: 'image/jpeg' });
  assert.strictEqual(mislabeled.status, 201);
  assert.strictEqual(mislabeled.json.asset.mime, 'image/png');
  assert.strictEqual(mislabeled.json.asset.ext, 'png');

  // An upload with no name falls back to "Untitled".
  const unnamed = await upload(tinyPng(2, 3));
  assert.strictEqual(unnamed.status, 201);
  assert.strictEqual(unnamed.json.asset.name, 'Untitled');

  // SVG and HTML are rejected even with an image Content-Type.
  const svg = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), {
    name: 'icon.svg',
    contentType: 'image/svg+xml',
  });
  assert.strictEqual(svg.status, 415);
  assert.strictEqual(svg.json.error.code, 'unsupported_media_type');
  assert.strictEqual(svg.json.error.message, SUPPORTED_MESSAGE);

  const html = await upload(Buffer.from('<!doctype html><html><body>hi</body></html>'), {
    name: 'page.html',
    contentType: 'image/png',
  });
  assert.strictEqual(html.status, 415);
  assert.strictEqual(html.json.error.code, 'unsupported_media_type');

  // Oversized bodies fail with 413 (cap is 4096 bytes).
  const oversized = Buffer.concat([tinyPng(1, 1), Buffer.alloc(4096)]);
  const tooLarge = await upload(oversized, { name: 'big.png' });
  assert.strictEqual(tooLarge.status, 413);
  assert.strictEqual(tooLarge.json.error.code, 'payload_too_large');

  const empty = await upload(new Uint8Array(0), { name: 'empty.png' });
  assert.strictEqual(empty.status, 400);
  assert.strictEqual(empty.json.error.code, 'invalid_request');

  // Unknown folder assignments are rejected.
  const missingFolder = await upload(tinyPng(2, 3), { name: 'x.png', folderId: 'fld_missing' });
  assert.strictEqual(missingFolder.status, 400);
  assert.strictEqual(missingFolder.json.error.code, 'invalid_request');

  // No rejected upload left files behind.
  assert.strictEqual(collectFiles(mediaDir).length, 3);
});

test('createAsset enforces declared mime against sniffed bytes and cleans up on insert failure', async () => {
  const png = tinyPng(4, 4);
  await assert.rejects(
    () =>
      createAsset(db, config.dataDir, {
        bytes: png,
        mime: 'image/jpeg',
        source: 'upload',
        name: 'wrong-mime',
      }),
    (error: any) => error?.code === 'unsupported_media_type' && error?.status === 415,
  );

  const video = await createAsset(db, config.dataDir, {
    bytes: tinyMp4(),
    source: 'generated',
    generationId: 'gen_x',
    name: 'Default mp4',
    meta: { test: true },
  });
  assert.strictEqual(video.kind, 'video');
  assert.strictEqual(video.mime, 'video/mp4');
  assert.strictEqual(video.ext, 'mp4');
  assert.strictEqual(video.width, null);
  assert.strictEqual(video.height, null);
  assert.strictEqual(video.durationMs, null);
  assert.strictEqual(video.source, 'generated');
  assert.strictEqual(video.generationId, 'gen_x');
  assert.deepEqual(video.meta, { test: true });

  const audio = await createAsset(db, config.dataDir, {
    bytes: tinyMp3(),
    mime: 'audio/mpeg',
    source: 'upload',
  });
  assert.strictEqual(audio.kind, 'audio');
  assert.strictEqual(audio.mime, 'audio/mpeg');
  assert.strictEqual(audio.ext, 'mp3');
  assert.strictEqual(audio.name, 'Untitled');

  // Tags are sanitized: trimmed, blanks dropped, duplicate-free.
  const tagged = await createAsset(db, config.dataDir, {
    bytes: png,
    source: 'upload',
    name: '  \u0000Tagged\t\n  ',
    tags: ['  beta ', 'alpha', '', 'beta', '   ', 'gamma'],
  });
  assert.strictEqual(tagged.name, 'Tagged');
  assert.deepEqual(tagged.tags, ['beta', 'alpha', 'gamma']);

  // Too many tags / too-long tags are rejected.
  await assert.rejects(
    () =>
      createAsset(db, config.dataDir, {
        bytes: png,
        source: 'upload',
        tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`),
      }),
    (error: any) => error?.status === 400 && error?.code === 'invalid_request',
  );
  await assert.rejects(
    () => createAsset(db, config.dataDir, { bytes: png, source: 'upload', tags: ['x'.repeat(33)] }),
    (error: any) => error?.status === 400 && error?.code === 'invalid_request',
  );

  // Unsupported bytes throw 415.
  await assert.rejects(
    () => createAsset(db, config.dataDir, { bytes: Buffer.from('<svg></svg>'), source: 'upload' }),
    (error: any) => error?.status === 415 && error?.code === 'unsupported_media_type',
  );

  // If the DB insert fails after the file is written, the file is removed and no row remains.
  const beforeFiles = collectFiles(path.join(config.dataDir, 'media')).length;
  const failingDb: Db = {
    ...db,
    run(sql: string, ...params) {
      if (sql.includes('INSERT INTO assets')) {
        throw new Error('injected insert failure');
      }
      return db.run(sql, ...params);
    },
  };
  await assert.rejects(
    () =>
      createAsset(failingDb, config.dataDir, {
        bytes: tinyPng(9, 9),
        source: 'upload',
        name: 'will-fail',
      }),
    /injected insert failure/,
  );
  assert.strictEqual(collectFiles(path.join(config.dataDir, 'media')).length, beforeFiles);
  const row = db.get<{ count: number }>("SELECT COUNT(*) AS count FROM assets WHERE name = 'will-fail'");
  assert.strictEqual(row?.count, 0);
});

test('library listing filters, searches, sorts, and paginates', async () => {
  const png = tinyPng(10, 10);
  const folderResult = await api('POST', '/api/folders', { name: 'Portraits' });
  assert.strictEqual(folderResult.status, 201);
  const folder = folderResult.json.folder;

  const uploadA = await uploadPng('Résumé 100%_final');
  const uploadB = await uploadPng('Other_photo');
  const audioResult = await upload(tinyMp3(), { name: 'Voice clip' });
  assert.strictEqual(audioResult.status, 201);
  const audioAsset = audioResult.json.asset;

  const connectionId = 'con_filter';
  db.run(
    `INSERT INTO connections (id, name, adapter, base_url, headers_json, created_at)
     VALUES (?, 'Seed', 'demo', 'demo://local', '{}', '2026-01-01T00:00:00.000Z')`,
    connectionId,
  );
  db.run(
    `INSERT INTO generations
      (id, kind, status, target_mode, connection_id, model_id, intent_json, compiled_json, prompt,
       params_json, cost_estimate_usd, cost_actual_usd, output_asset_ids_json, warnings_json, created_at)
     VALUES ('gen_video', 'video', 'completed', 'auto', ?, 'm_video', '{}', ?, 'waves at 山田',
       '{"n":1,"resolution":"720p"}', 0.2, 0.9, '[]', '[]', '2026-01-01T00:00:00.000Z')`,
    connectionId,
    JSON.stringify({
      finalPrompt: 'final vid',
      target: { adapter: 'openai' },
      estimate: { basis: 'estimate' },
    }),
  );
  db.run(
    `INSERT INTO generations
      (id, kind, status, target_mode, connection_id, model_id, intent_json, compiled_json, prompt,
       params_json, cost_estimate_usd, cost_actual_usd, output_asset_ids_json, warnings_json, created_at)
     VALUES ('gen_image', 'image', 'completed', 'auto', ?, 'm_image', '{}', NULL, 'CJK 山田 prompt',
       '{"n":2}', 0.3, NULL, '[]', '[]', '2026-01-01T00:00:00.000Z')`,
    connectionId,
  );
  const generatedVideo = await createAsset(db, config.dataDir, {
    bytes: tinyMp4(),
    source: 'generated',
    generationId: 'gen_video',
    name: 'Generated video',
  });
  const generatedImage = await createAsset(db, config.dataDir, {
    bytes: png,
    source: 'generated',
    generationId: 'gen_image',
    name: 'Generated image',
  });

  // Deterministic timestamps for ordering.
  setCreatedAt(uploadA.id, '2026-01-01T00:00:01.000Z');
  setCreatedAt(uploadB.id, '2026-01-01T00:00:02.000Z');
  setCreatedAt(generatedImage.id, '2026-01-01T00:00:03.000Z');
  setCreatedAt(generatedVideo.id, '2026-01-01T00:00:04.000Z');
  setCreatedAt(audioAsset.id, '2026-01-01T00:00:05.000Z');

  const patchA = await api('PATCH', `/api/assets/${uploadA.id}`, {
    tags: ['portrait', 'studio'],
    favorite: true,
    folderId: folder.id,
  });
  assert.strictEqual(patchA.status, 200, patchA.text);
  assert.deepEqual(patchA.json.asset.tags, ['portrait', 'studio']);
  assert.strictEqual(patchA.json.asset.favorite, true);
  assert.strictEqual(patchA.json.asset.folderId, folder.id);

  const ids = (result: { json: any }) => result.json.assets.map((asset: any) => asset.id);
  const list = (query = '') => api('GET', `/api/assets${query}`);

  const all = await list();
  assert.strictEqual(all.status, 200);
  assert.strictEqual(all.json.total, 5);
  assert.strictEqual(all.json.nextOffset, null);
  assert.deepEqual(ids(all), [audioAsset.id, generatedVideo.id, generatedImage.id, uploadB.id, uploadA.id]);

  const videos = await list('?kind=video');
  assert.deepEqual(ids(videos), [generatedVideo.id]);
  const audios = await list('?kind=audio');
  assert.deepEqual(ids(audios), [audioAsset.id]);
  const images = await list('?kind=image');
  assert.deepEqual(ids(images), [generatedImage.id, uploadB.id, uploadA.id]);

  const generated = await list('?source=generated');
  assert.deepEqual(ids(generated), [generatedVideo.id, generatedImage.id]);
  const uploads = await list('?source=upload');
  assert.deepEqual(ids(uploads), [audioAsset.id, uploadB.id, uploadA.id]);

  const byUnicodeName = await list(`?q=${encodeURIComponent('ésumé')}`);
  assert.deepEqual(ids(byUnicodeName), [uploadA.id]);
  const byPercent = await list(`?q=${encodeURIComponent('%')}`);
  assert.deepEqual(ids(byPercent), [uploadA.id]);
  const byUnderscore = await list(`?q=${encodeURIComponent('_')}`);
  assert.deepEqual(ids(byUnderscore), [uploadB.id, uploadA.id]);
  const byPrompt = await list(`?q=${encodeURIComponent('山田')}`);
  assert.deepEqual(ids(byPrompt), [generatedVideo.id, generatedImage.id]);
  const byCompiledPromptOnly = await list(`?q=${encodeURIComponent('final vid')}`);
  assert.deepEqual(ids(byCompiledPromptOnly), []);
  const byTag = await list(`?q=${encodeURIComponent('studio')}`);
  assert.deepEqual(ids(byTag), [uploadA.id]);

  const favorites = await list('?favorite=true');
  assert.deepEqual(ids(favorites), [uploadA.id]);
  const notFavorites = await list('?favorite=false');
  assert.strictEqual(notFavorites.json.total, 4);

  const inFolder = await list(`?folderId=${folder.id}`);
  assert.deepEqual(ids(inFolder), [uploadA.id]);
  const unfiled = await list('?folderId=none');
  assert.strictEqual(unfiled.json.total, 4);
  const unknownFolder = await list('?folderId=fld_unknown');
  assert.deepEqual(unknownFolder.json, { assets: [], total: 0, nextOffset: null });

  const oldest = await list('?sort=oldest');
  assert.deepEqual(ids(oldest), [uploadA.id, uploadB.id, generatedImage.id, generatedVideo.id, audioAsset.id]);
  const byCost = await list('?sort=cost');
  assert.deepEqual(ids(byCost), [generatedVideo.id, generatedImage.id, audioAsset.id, uploadB.id, uploadA.id]);

  const page1 = await list('?limit=1&offset=0');
  assert.strictEqual(page1.json.assets.length, 1);
  assert.strictEqual(page1.json.total, 5);
  assert.strictEqual(page1.json.nextOffset, 1);
  const page2 = await list('?limit=2&offset=1');
  assert.deepEqual(ids(page2), [generatedVideo.id, generatedImage.id]);
  assert.strictEqual(page2.json.nextOffset, 3);
  const lastPage = await list('?limit=2&offset=4');
  assert.deepEqual(ids(lastPage), [uploadA.id]);
  assert.strictEqual(lastPage.json.total, 5);
  assert.strictEqual(lastPage.json.nextOffset, null);
  const pastEnd = await list('?offset=99');
  assert.deepEqual(pastEnd.json, { assets: [], total: 5, nextOffset: null });

  // Invalid query values are rejected with 400.
  for (const query of [
    '?kind=svg',
    '?source=demo',
    '?favorite=maybe',
    '?sort=popular',
    '?limit=0',
    '?limit=101',
    '?limit=abc',
    '?offset=-1',
    '?offset=1.5',
  ]) {
    const bad = await list(query);
    assert.strictEqual(bad.status, 400, query);
    assert.strictEqual(bad.json.error.code, 'invalid_request', query);
  }

  // Asset view includes generation metadata and never filesystem paths.
  const videoDetail = await api('GET', `/api/assets/${generatedVideo.id}`);
  assert.strictEqual(videoDetail.status, 200);
  assert.deepEqual(videoDetail.json.asset.generation, {
    id: 'gen_video',
    kind: 'video',
    prompt: 'waves at 山田',
    compiledPrompt: 'final vid',
    connectionId,
    connectionName: 'Seed',
    modelId: 'm_video',
    params: { n: 1, resolution: '720p' },
    costEstimateUsd: 0.2,
    costActualUsd: 0.9,
    adapter: 'openai',
    estimateBasis: 'estimate',
  });
  assert.strictEqual(videoDetail.text.includes(config.dataDir), false);
  const imageDetail = await api('GET', `/api/assets/${generatedImage.id}`);
  assert.strictEqual(imageDetail.json.asset.generation.compiledPrompt, null);
  assert.strictEqual(imageDetail.json.asset.generation.costActualUsd, null);
  assert.strictEqual(imageDetail.json.asset.generation.adapter, null);
  assert.strictEqual(imageDetail.json.asset.generation.estimateBasis, null);
  assert.deepEqual(imageDetail.json.asset.generation.params, { n: 2 });
  assert.strictEqual((await api('GET', '/api/assets/ast_missing')).status, 404);
});

test('asset PATCH is strict and leaves the row unchanged on failure', async () => {
  const asset = await uploadPng('Initial');
  const folderA = (await api('POST', '/api/folders', { name: 'A' })).json.folder;
  const folderB = (await api('POST', '/api/folders', { name: 'B' })).json.folder;
  receivedEvents = [];

  const updated = await api('PATCH', `/api/assets/${asset.id}`, {
    name: '  New\u0001 Name  ',
    favorite: true,
    folderId: folderA.id,
    tags: [' one ', 'two', 'one', ''],
  });
  assert.strictEqual(updated.status, 200, updated.text);
  assert.strictEqual(updated.json.asset.name, 'New Name');
  assert.strictEqual(updated.json.asset.favorite, true);
  assert.strictEqual(updated.json.asset.folderId, folderA.id);
  assert.deepEqual(updated.json.asset.tags, ['one', 'two']);
  assert.strictEqual(updated.json.asset.updatedAt, undefined);
  assert.ok(receivedEvents.some((event) => event.type === 'asset.updated' && event.assetId === asset.id));

  // Move between folders and clear the folder.
  const moved = await api('PATCH', `/api/assets/${asset.id}`, { folderId: folderB.id });
  assert.strictEqual(moved.status, 200);
  assert.strictEqual(moved.json.asset.folderId, folderB.id);
  const cleared = await api('PATCH', `/api/assets/${asset.id}`, { folderId: null });
  assert.strictEqual(cleared.status, 200);
  assert.strictEqual(cleared.json.asset.folderId, null);

  const atLimit = await api('PATCH', `/api/assets/${asset.id}`, { name: 'n'.repeat(200) });
  assert.strictEqual(atLimit.status, 200);

  const badBodies: unknown[] = [
    { unknown: true },
    { favorite: 'yes' },
    { favorite: 1 },
    { tags: 'not-an-array' },
    { tags: [1] },
    { tags: Array.from({ length: 21 }, (_, index) => `t${index}`) },
    { tags: ['x'.repeat(33)] },
    { name: '' },
    { name: '   ' },
    { name: 'n'.repeat(201) },
    { name: 5 },
    { folderId: 5 },
    { folderId: 'fld_missing' },
    { favorite: true, name: '' },
    { favorite: true, folderId: 'fld_missing' },
  ];
  for (const body of badBodies) {
    const result = await api('PATCH', `/api/assets/${asset.id}`, body);
    assert.strictEqual(result.status, 400, JSON.stringify(body));
    assert.strictEqual(result.json.error.code, 'invalid_request', JSON.stringify(body));
  }
  const unchanged = await api('GET', `/api/assets/${asset.id}`);
  assert.strictEqual(unchanged.json.asset.name, 'n'.repeat(200));
  assert.strictEqual(unchanged.json.asset.favorite, true);
  assert.deepEqual(unchanged.json.asset.tags, ['one', 'two']);
  assert.strictEqual(unchanged.json.asset.folderId, null);

  const missing = await api('PATCH', '/api/assets/ast_missing', { favorite: true });
  assert.strictEqual(missing.status, 404);
  assert.strictEqual(missing.json.error.code, 'not_found');
});

test('asset files serve inline with range support and safe path handling', async () => {
  const png = tinyPng(16, 12);
  const asset = await uploadPng('Résumé image', 16, 12);
  // Ensure the uploaded bytes are exactly the tiny PNG we built.
  const bytesOnDisk = await (await fetch(`${baseUrl}${asset.url}`)).arrayBuffer();
  assert.strictEqual(bytesOnDisk.byteLength, png.byteLength);

  const full = await fetch(`${baseUrl}${asset.url}`);
  assert.strictEqual(full.status, 200);
  assert.strictEqual(full.headers.get('content-type'), 'image/png');
  assert.strictEqual(full.headers.get('content-length'), String(png.byteLength));
  assert.strictEqual(full.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(full.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.strictEqual(full.headers.get('accept-ranges'), 'bytes');
  const disposition = full.headers.get('content-disposition') ?? '';
  assert.ok(disposition.startsWith('inline; filename="'), disposition);
  assert.ok(disposition.includes("filename*=UTF-8''R%C3%A9sum%C3%A9%20image.png"), disposition);
  assert.strictEqual(Buffer.compare(Buffer.from(await full.arrayBuffer()), png), 0);

  const download = await fetch(`${baseUrl}${asset.url}?download=1`);
  assert.strictEqual(download.status, 200);
  const downloadDisposition = download.headers.get('content-disposition') ?? '';
  assert.ok(downloadDisposition.startsWith('attachment; filename="'), downloadDisposition);

  const head = await fetch(`${baseUrl}${asset.url}`, { method: 'HEAD' });
  assert.strictEqual(head.status, 200);
  assert.strictEqual(head.headers.get('content-length'), String(png.byteLength));
  assert.strictEqual((await head.arrayBuffer()).byteLength, 0);

  const range = await fetch(`${baseUrl}${asset.url}`, { headers: { Range: 'bytes=0-7' } });
  assert.strictEqual(range.status, 206);
  assert.strictEqual(range.headers.get('content-range'), `bytes 0-7/${png.byteLength}`);
  assert.strictEqual(range.headers.get('content-length'), '8');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), png.subarray(0, 8));

  const suffixRange = await fetch(`${baseUrl}${asset.url}`, { headers: { Range: 'bytes=6-' } });
  assert.strictEqual(suffixRange.status, 206);
  assert.strictEqual(
    suffixRange.headers.get('content-range'),
    `bytes 6-${png.byteLength - 1}/${png.byteLength}`,
  );

  const badRange = await fetch(`${baseUrl}${asset.url}`, { headers: { Range: 'bytes=9999-' } });
  assert.strictEqual(badRange.status, 416);
  assert.strictEqual(badRange.headers.get('content-range'), `bytes */${png.byteLength}`);
  assert.strictEqual(badRange.headers.get('content-type'), 'application/json; charset=utf-8');
  const badRangeJson = (await badRange.json()) as { error: { code: string } };
  assert.strictEqual(badRangeJson.error.code, 'invalid_request');

  const multiRange = await fetch(`${baseUrl}${asset.url}`, { headers: { Range: 'bytes=0-2,4-5' } });
  assert.strictEqual(multiRange.status, 416);

  const missing = await api('GET', '/api/assets/ast_missing/file');
  assert.strictEqual(missing.status, 404);
  assert.strictEqual(missing.json.error.code, 'not_found');

  for (const route of [
    '/api/assets/..%2F..%2Fpackage.json/file',
    '/api/assets/%2e%2e%2fpackage.json/file',
    '/api/assets/%2e%2e/file',
    '/api/assets/..%5C..%5Cpackage.json/file',
  ]) {
    const traversal = await api('GET', route);
    assert.strictEqual(traversal.status, 404, route);
    assert.strictEqual(traversal.json?.error?.code, 'not_found', route);
    assert.strictEqual(traversal.text.includes('"name": "higgsfield"'), false, route);
    assert.strictEqual(traversal.res.headers.get('content-type'), 'application/json; charset=utf-8', route);
  }

  // A row whose file vanished returns 404 and DELETE still succeeds best-effort.
  const row = db.get<{ path: string }>('SELECT path FROM assets WHERE id = ?', asset.id);
  const filePath = path.join(config.dataDir, 'media', row!.path);
  rmSync(filePath);
  const missingFile = await api('GET', asset.url);
  assert.strictEqual(missingFile.status, 404);
  assert.strictEqual(missingFile.json.error.code, 'not_found');

  receivedEvents = [];
  const deleted = await api('DELETE', `/api/assets/${asset.id}`);
  assert.strictEqual(deleted.status, 204);
  assert.strictEqual(deleted.text, '');
  assert.ok(receivedEvents.some((event) => event.type === 'asset.deleted' && event.assetId === asset.id));
  assert.equal(db.get('SELECT id FROM assets WHERE id = ?', asset.id), undefined);
  assert.strictEqual((await api('GET', asset.url)).status, 404);
  assert.strictEqual((await api('DELETE', `/api/assets/${asset.id}`)).status, 404);
});

test('DELETE removes the stored file, and folder routes publish folder events only', async () => {
  const asset = await uploadPng('Disposable');
  const mediaDir = path.join(config.dataDir, 'media');
  const before = collectFiles(mediaDir);
  assert.strictEqual(before.length, 1);
  receivedEvents = [];

  const removed = await api('DELETE', `/api/assets/${asset.id}`);
  assert.strictEqual(removed.status, 204);
  assert.strictEqual(collectFiles(mediaDir).length, 0);
  assert.ok(receivedEvents.some((event) => event.type === 'asset.deleted' && event.assetId === asset.id));

  // Folder CRUD publishes folders.updated and never asset events.
  receivedEvents = [];
  assert.equal(receivedEvents.some((event) => event.type.startsWith('asset.')), false);
  const created = await api('POST', '/api/folders', { name: '  Portraits  ' });
  assert.strictEqual(created.status, 201);
  assert.strictEqual(created.json.folder.name, 'Portraits');
  assert.strictEqual(created.json.folder.parentId, null);
  const root = created.json.folder;

  const child = await api('POST', '/api/folders', { name: 'Studio', parentId: root.id });
  assert.strictEqual(child.status, 201);
  assert.strictEqual(child.json.folder.parentId, root.id);

  const renamed = await api('PATCH', `/api/folders/${root.id}`, { name: 'Portrait Studio' });
  assert.strictEqual(renamed.status, 200);
  assert.strictEqual(renamed.json.folder.name, 'Portrait Studio');

  const cycle = await api('PATCH', `/api/folders/${root.id}`, { parentId: child.json.folder.id });
  assert.strictEqual(cycle.status, 400);
  assert.strictEqual(cycle.json.error.code, 'invalid_request');
  const self = await api('PATCH', `/api/folders/${root.id}`, { parentId: root.id });
  assert.strictEqual(self.status, 400);
  const badName = await api('POST', '/api/folders', { name: 'a'.repeat(81) });
  assert.strictEqual(badName.status, 400);
  assert.strictEqual(badName.json.error.code, 'invalid_request');
  const missingParent = await api('POST', '/api/folders', { name: 'Orphan', parentId: 'fld_missing' });
  assert.strictEqual(missingParent.status, 400);

  const listed = await api('GET', '/api/folders');
  assert.strictEqual(listed.status, 200);
  assert.deepEqual(
    listed.json.folders.map((folder: any) => ({ id: folder.id, name: folder.name, parentId: folder.parentId })),
    [
      { id: root.id, name: 'Portrait Studio', parentId: null },
      { id: child.json.folder.id, name: 'Studio', parentId: root.id },
    ],
  );

  const deletedRoot = await api('DELETE', `/api/folders/${root.id}`);
  assert.strictEqual(deletedRoot.status, 204);
  const remaining = await api('GET', '/api/folders');
  assert.deepEqual(
    remaining.json.folders.map((folder: any) => ({ id: folder.id, parentId: folder.parentId })),
    [{ id: child.json.folder.id, parentId: null }],
  );
  assert.strictEqual((await api('DELETE', '/api/folders/fld_missing')).status, 404);

  assert.ok(receivedEvents.some((event) => event.type === 'folders.updated'));
  assert.equal(receivedEvents.some((event) => event.type.startsWith('asset.')), false);
});
