import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import { sanitizeCapabilityOverrides } from '../../shared/capabilities.ts';
import type {
  AppSettings,
  CapabilityOverrides,
  GenerationIntent,
  ModelDescriptor,
} from '../../shared/types.ts';
import { listRouteCandidates, resolveTarget } from '../../server/capabilities/resolve.ts';
import { effectiveDescriptor, isOverridden } from '../../server/capabilities/merge.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import {
  createConnection,
  getConnectionSecret,
  updateConnection,
} from '../../server/stores/connections.ts';
import {
  getModelRecord,
  listModelRecords,
  replaceDiscoveredModels,
  setModelOverrides,
} from '../../server/stores/models.ts';

const DEFAULT_SETTINGS: AppSettings = {
  preferLocal: true,
  favoriteModels: [],
  workspaceTargets: {},
};

let tempDir = '';
let db: Db;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'open-field-models-'));
  db = openDatabase(path.join(tempDir, 'open-field.db'));
});

afterEach(() => {
  db.close();
  rmSync(tempDir, { recursive: true, force: true });
});

function descriptor(
  connectionId: string,
  modelId: string,
  extra: Partial<ModelDescriptor> = {},
): ModelDescriptor {
  return {
    connectionId,
    modelId,
    displayName: modelId,
    source: 'discovered',
    updatedAt: '2026-01-01T00:00:00.000Z',
    image: {
      generate: true,
      maxN: 4,
      aspectRatios: ['1:1', '16:9'],
      resolutions: ['1K'],
      seed: true,
    },
    ...extra,
  };
}

function modelIds(records: Array<{ modelId: string }>): string[] {
  return records.map((record) => record.modelId);
}

function expectApiError(fn: () => unknown, status: number, code: string): ApiError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ApiError, `expected ApiError, got ${String(error)}`);
    assert.strictEqual(error.status, status);
    assert.strictEqual(error.code, code);
    return error;
  }
  assert.fail('expected function to throw');
}

test('replaceDiscoveredModels preserves order, overrides, and manual flags across resyncs', () => {
  const connection = createConnection(db, { adapter: 'openai', baseUrl: 'http://localhost:1234/v1' });
  const first = replaceDiscoveredModels(
    db,
    connection.id,
    [
      descriptor(connection.id, 'model-a'),
      descriptor(connection.id, 'model-b', { source: 'inferred', chat: { tools: true } }),
    ],
    '2026-01-01T00:00:00.000Z',
  );
  assert.deepEqual(modelIds(first), ['model-a', 'model-b']);
  assert.strictEqual(first[0]!.discoveredSource, 'discovered');
  assert.strictEqual(first[1]!.discoveredSource, 'inferred');
  assert.strictEqual(first[0]!.descriptor.source, 'discovered');
  assert.strictEqual(first[0]!.overrides, null);

  const overridden = setModelOverrides(db, connection.id, 'model-a', {
    image: { generate: false, aspectRatios: [], maxN: 2 },
  });
  assert.deepEqual(overridden.overrides, {
    image: { generate: false, aspectRatios: [], maxN: 2 },
  });
  assert.strictEqual(overridden.descriptor.source, 'manual');
  assert.deepEqual(overridden.descriptor.image, {
    generate: false,
    aspectRatios: [],
    maxN: 2,
  });

  // Base descriptor is stored untouched; the effective record applies overrides.
  const rawBase = db.get<{ descriptor_json: string }>(
    'SELECT descriptor_json FROM models WHERE connection_id = ? AND model_id = ?',
    connection.id,
    'model-a',
  );
  const storedBase = JSON.parse(rawBase!.descriptor_json) as ModelDescriptor;
  assert.strictEqual(storedBase.source, 'discovered');
  assert.deepEqual(storedBase.image, {
    generate: true,
    maxN: 4,
    aspectRatios: ['1:1', '16:9'],
    resolutions: ['1K'],
    seed: true,
  });

  // Resync: model-b is dropped, model-c is added, model-a's manual override survives.
  const second = replaceDiscoveredModels(
    db,
    connection.id,
    [
      descriptor(connection.id, 'model-a', {
        updatedAt: '2026-02-02T00:00:00.000Z',
        source: 'inferred',
        displayName: 'Renamed A',
      }),
      descriptor(connection.id, 'model-c'),
    ],
    '2026-02-02T00:00:00.000Z',
  );
  assert.deepEqual(modelIds(second), ['model-a', 'model-c']);
  assert.strictEqual(second[0]!.discoveredSource, 'inferred');
  assert.strictEqual(second[0]!.descriptor.source, 'manual');
  assert.strictEqual(second[0]!.descriptor.displayName, 'Renamed A');
  assert.deepEqual(second[0]!.descriptor.image, {
    generate: false,
    aspectRatios: [],
    maxN: 2,
  });
  assert.deepEqual(second[0]!.overrides, {
    image: { generate: false, aspectRatios: [], maxN: 2 },
  });
  assert.strictEqual(second[1]!.descriptor.source, 'discovered');
  assert.equal(getModelRecord(db, connection.id, 'model-b'), null);

  const rows = db.all<{ model_id: string; sort_order: number }>(
    'SELECT model_id, sort_order FROM models WHERE connection_id = ? ORDER BY sort_order',
    connection.id,
  );
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      { model_id: 'model-a', sort_order: 0 },
      { model_id: 'model-c', sort_order: 1 },
    ],
  );
});

test('setModelOverrides(null) and an empty override object restore the discovered descriptor', () => {
  const connection = createConnection(db, { adapter: 'openai', baseUrl: 'http://localhost:1234/v1' });
  replaceDiscoveredModels(db, connection.id, [descriptor(connection.id, 'model-a')], '2026-01-01T00:00:00.000Z');

  const clearedEmpty = setModelOverrides(db, connection.id, 'model-a', {} as CapabilityOverrides);
  assert.strictEqual(clearedEmpty.overrides, null);
  assert.strictEqual(clearedEmpty.descriptor.source, 'discovered');
  assert.deepEqual(clearedEmpty.descriptor.image, {
    generate: true,
    maxN: 4,
    aspectRatios: ['1:1', '16:9'],
    resolutions: ['1K'],
    seed: true,
  });

  setModelOverrides(db, connection.id, 'model-a', { image: { generate: false } });
  const row = db.get<{ overrides_json: string | null }>(
    'SELECT overrides_json FROM models WHERE connection_id = ? AND model_id = ?',
    connection.id,
    'model-a',
  );
  assert.strictEqual(row?.overrides_json !== null, true);

  const restored = setModelOverrides(db, connection.id, 'model-a', null);
  assert.strictEqual(restored.overrides, null);
  assert.strictEqual(restored.descriptor.source, 'discovered');
  assert.deepEqual(restored.descriptor.image, {
    generate: true,
    maxN: 4,
    aspectRatios: ['1:1', '16:9'],
    resolutions: ['1K'],
    seed: true,
  });
  const clearedRow = db.get<{ overrides_json: string | null }>(
    'SELECT overrides_json FROM models WHERE connection_id = ? AND model_id = ?',
    connection.id,
    'model-a',
  );
  assert.strictEqual(clearedRow?.overrides_json, null);
});

test('setModelOverrides rejects unknown models with 404 not_found', () => {
  const connection = createConnection(db, { adapter: 'openai', baseUrl: 'http://localhost:1234/v1' });
  assert.equal(getModelRecord(db, connection.id, 'missing'), null);
  const error = expectApiError(
    () => setModelOverrides(db, connection.id, 'missing', { image: { generate: true } }),
    404,
    'not_found',
  );
  assert.match(error.message, /model/i);
});

test('sanitizeCapabilityOverrides validates every section and reports the offending path', () => {
  const valid = {
    chat: { vision: true, tools: false, streaming: true },
    image: {
      generate: false,
      edit: { references: { min: 1, max: 3 }, mask: true, strength: false },
      maxN: 4,
      aspectRatios: ['1:1', '4:5'],
      resolutions: ['1K'],
      sizes: ['1024x1024'],
      seed: false,
      negativePrompt: false,
      quality: ['high'],
      outputFormats: ['png'],
    },
    video: {
      textToVideo: true,
      imageToVideo: true,
      referenceToVideo: false,
      frameInputs: ['first_frame', 'last_frame'],
      maxReferenceImages: 2,
      maxReferenceVideos: 1,
      referenceAudio: true,
      tasks: ['generate', 'edit', 'extend'],
      durationsSec: [4, 6.5],
      aspectRatios: ['16:9'],
      resolutions: ['720p'],
      generateAudio: true,
      seed: false,
    },
    audio: {
      speech: { voices: ['alloy'], formats: ['mp3'] },
      music: false,
      sfx: false,
      voiceClone: false,
    },
    pricing: {
      image: {
        perImageUsd: 0.05,
        byResolutionUsd: { '2K': 0.08 },
        perMegapixelUsd: 0.02,
      },
      video: {
        perSecond: [{ resolutions: ['720p'], audio: false, usdPerSecond: 0.1 }],
      },
      chat: { inputPerMTokUsd: 1, outputPerMTokUsd: 2 },
    },
  };
  assert.deepEqual(sanitizeCapabilityOverrides(valid), valid);
  assert.equal(sanitizeCapabilityOverrides(null), null);
  assert.equal(sanitizeCapabilityOverrides(undefined), null);
  assert.equal(sanitizeCapabilityOverrides({}), null);

  const malformed: Array<[unknown, string]> = [
    [{ image: { aspectRatios: '16:9' } }, 'image.aspectRatios'],
    [{ image: { aspectRatios: ['16:9', 4] } }, 'image.aspectRatios[1]'],
    [{ image: { unknownField: true } }, 'image.unknownField'],
    [{ image: { maxN: -1 } }, 'image.maxN'],
    [{ image: { maxN: 1.5 } }, 'image.maxN'],
    [{ image: { generate: 'yes' } }, 'image.generate'],
    [{ image: { edit: { references: { min: 3, max: 1 } } } }, 'image.edit.references.min'],
    [{ image: { edit: { mask: true } } }, 'image.edit.references'],
    [{ chat: { vision: 'true' } }, 'chat.vision'],
    [{ video: { frameInputs: ['first_frame', 'middle'] } }, 'video.frameInputs[1]'],
    [{ video: { tasks: ['generate', 'explode'] } }, 'video.tasks[1]'],
    [{ video: { durationsSec: [4, -1] } }, 'video.durationsSec[1]'],
    [{ video: { maxReferenceImages: -1 } }, 'video.maxReferenceImages'],
    [{ audio: { speech: { voices: [1] } } }, 'audio.speech.voices[0]'],
    [{ pricing: { image: { perImageUsd: -0.1 } } }, 'pricing.image.perImageUsd'],
    [{ pricing: { video: { perSecond: [{ usdPerSecond: -1 }] } } }, 'pricing.video.perSecond[0].usdPerSecond'],
    [{ pricing: { video: { perSecond: [{ audio: 'no', usdPerSecond: 1 }] } } }, 'pricing.video.perSecond[0].audio'],
    [{ pricing: { chat: { inputPerMTokUsd: '1' } } }, 'pricing.chat.inputPerMTokUsd'],
    [{ bogus: true }, 'bogus'],
    ['not-an-object', 'overrides'],
  ];

  for (const [input, expectedPath] of malformed) {
    const error = expectApiError(() => sanitizeCapabilityOverrides(input), 400, 'invalid_request');
    assert.strictEqual((error.details as { path?: string }).path, expectedPath, JSON.stringify(input));
    assert.ok(error.message.includes(expectedPath), error.message);
  }
});

test('malformed overrides fail with 400 and a path without changing the stored row', () => {
  const connection = createConnection(db, { adapter: 'openai', baseUrl: 'http://localhost:1234/v1' });
  replaceDiscoveredModels(db, connection.id, [descriptor(connection.id, 'model-a')], '2026-01-01T00:00:00.000Z');
  setModelOverrides(db, connection.id, 'model-a', { image: { generate: false, aspectRatios: ['4:5'] } });

  const error = expectApiError(
    () =>
      setModelOverrides(db, connection.id, 'model-a', {
        image: { aspectRatios: 'nope' },
      } as unknown as CapabilityOverrides),
    400,
    'invalid_request',
  );
  assert.strictEqual((error.details as { path?: string }).path, 'image.aspectRatios');
  assert.ok(error.message.includes('image.aspectRatios'));

  const unchanged = getModelRecord(db, connection.id, 'model-a');
  assert.deepEqual(unchanged?.overrides, { image: { generate: false, aspectRatios: ['4:5'] } });
  assert.deepEqual(unchanged?.descriptor.image, { generate: false, aspectRatios: ['4:5'] });
});

test('replaceDiscoveredModels rolls back the whole transaction when an insert fails', () => {
  const connection = createConnection(db, { adapter: 'openai', baseUrl: 'http://localhost:1234/v1' });
  replaceDiscoveredModels(
    db,
    connection.id,
    [descriptor(connection.id, 'model-a'), descriptor(connection.id, 'model-b')],
    '2026-01-01T00:00:00.000Z',
  );
  setModelOverrides(db, connection.id, 'model-a', { image: { generate: false } });

  const updatedBefore = db.get<{ updated_at: string }>(
    'SELECT updated_at FROM models WHERE connection_id = ? AND model_id = ?',
    connection.id,
    'model-a',
  )?.updated_at;
  const failingDb: Db = {
    ...db,
    run(sql: string, ...params) {
      if (sql.includes('INSERT INTO models') && params[1] === 'model-b') {
        throw new Error('injected insert failure');
      }
      return db.run(sql, ...params);
    },
  };

  assert.throws(
    () =>
      replaceDiscoveredModels(
        failingDb,
        connection.id,
        [descriptor(connection.id, 'model-c'), descriptor(connection.id, 'model-b')],
        '2026-03-03T00:00:00.000Z',
      ),
    /injected insert failure/,
  );

  const records = listModelRecords(db, connection.id);
  assert.deepEqual(modelIds(records), ['model-a', 'model-b']);
  assert.deepEqual(records[0]?.overrides, { image: { generate: false } });
  assert.deepEqual(records[1]?.overrides, null);
  const row = db.get<{ updated_at: string }>(
    'SELECT updated_at FROM models WHERE connection_id = ? AND model_id = ?',
    connection.id,
    'model-a',
  );
  assert.strictEqual(row?.updated_at, updatedBefore);
});

test('merge helpers apply overrides without mutating the base descriptor', () => {
  const base = descriptor('con_1', 'model-a');
  const effective = effectiveDescriptor(base, { image: { generate: false, aspectRatios: [] } });
  assert.strictEqual(effective.source, 'manual');
  assert.deepEqual(effective.image, { generate: false, aspectRatios: [] });
  assert.deepEqual(effective.chat, undefined);
  assert.strictEqual(base.source, 'discovered');
  assert.strictEqual(effectiveDescriptor(base, null), base);
  assert.strictEqual(isOverridden(null), false);
  assert.strictEqual(isOverridden(undefined), false);
  assert.strictEqual(isOverridden({}), false);
  assert.strictEqual(isOverridden({ video: { textToVideo: false } }), true);
});

function imageIntent(overrides: Partial<GenerationIntent> = {}): GenerationIntent {
  return { kind: 'image', prompt: 'a red fox', output: {}, target: { mode: 'auto' }, ...overrides };
}

test('listRouteCandidates returns enabled connections in list order with effective records', () => {
  const local = createConnection(db, {
    adapter: 'openai',
    name: 'Local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    routingPriority: 50,
  });
  const cloud = createConnection(db, {
    adapter: 'openrouter',
    name: 'Cloud',
    apiKey: 'sk-or-secret',
    routingPriority: 10,
  });
  const disabled = createConnection(db, {
    adapter: 'openai',
    name: 'Paused',
    baseUrl: 'http://localhost:8080/v1',
    routingPriority: 0,
    enabled: false,
  });

  replaceDiscoveredModels(db, local.id, [descriptor(local.id, 'local-model')], '2026-01-01T00:00:00.000Z');
  replaceDiscoveredModels(db, cloud.id, [descriptor(cloud.id, 'cloud-model')], '2026-01-01T00:00:00.000Z');
  replaceDiscoveredModels(db, disabled.id, [descriptor(disabled.id, 'paused-model')], '2026-01-01T00:00:00.000Z');
  setModelOverrides(db, cloud.id, 'cloud-model', { image: { generate: true, aspectRatios: ['4:5'] } });

  const candidates = listRouteCandidates(db);
  // List order is connection priority ascending: cloud (10) then local (50); disabled is skipped.
  assert.deepEqual(
    candidates.map((entry) => `${entry.connection.id}/${entry.model.modelId}`),
    [`${cloud.id}/cloud-model`, `${local.id}/local-model`],
  );
  assert.deepEqual(candidates[0]!.connection, {
    id: cloud.id,
    name: 'Cloud',
    adapter: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    enabled: true,
    routingPriority: 10,
  });
  assert.strictEqual(candidates[0]!.connectionIndex, 0);
  assert.strictEqual(candidates[1]!.connectionIndex, 1);
  assert.strictEqual(candidates[0]!.model.descriptor.source, 'manual');
  assert.deepEqual(candidates[0]!.model.descriptor.image, { generate: true, aspectRatios: ['4:5'] });
});

test('resolveTarget auto-routes by preference and pinned targets bypass ranking', () => {
  const local = createConnection(db, {
    adapter: 'openai',
    name: 'Local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    routingPriority: 100,
  });
  const cloud = createConnection(db, {
    adapter: 'openrouter',
    name: 'Cloud',
    apiKey: 'sk-or-secret',
    routingPriority: 0,
  });
  const demo = createConnection(db, { adapter: 'demo' });

  replaceDiscoveredModels(db, local.id, [descriptor(local.id, 'local-image')], '2026-01-01T00:00:00.000Z');
  replaceDiscoveredModels(db, cloud.id, [descriptor(cloud.id, 'cloud-image')], '2026-01-01T00:00:00.000Z');
  replaceDiscoveredModels(db, demo.id, [descriptor(demo.id, 'demo-image')], '2026-01-01T00:00:00.000Z');

  const localFirst = resolveTarget(db, imageIntent(), DEFAULT_SETTINGS);
  assert.strictEqual(localFirst.connection.id, local.id);
  assert.strictEqual(localFirst.record.modelId, 'local-image');
  assert.strictEqual(localFirst.descriptor.modelId, 'local-image');
  assert.strictEqual(localFirst.connection.apiKey, null);

  const priorityOnly = resolveTarget(db, imageIntent(), {
    ...DEFAULT_SETTINGS,
    preferLocal: false,
  });
  assert.strictEqual(priorityOnly.connection.id, cloud.id);
  assert.strictEqual(priorityOnly.connection.apiKey, 'sk-or-secret');
  assert.strictEqual(priorityOnly.record.modelId, 'cloud-image');

  const pinned = resolveTarget(
    db,
    imageIntent({ target: { mode: 'pinned', connectionId: cloud.id, modelId: 'cloud-image' } }),
    DEFAULT_SETTINGS,
  );
  assert.strictEqual(pinned.connection.id, cloud.id);
  assert.strictEqual(pinned.record.modelId, 'cloud-image');

  const pinnedDemo = resolveTarget(
    db,
    imageIntent({ target: { mode: 'pinned', connectionId: demo.id, modelId: 'demo-image' } }),
    DEFAULT_SETTINGS,
  );
  assert.strictEqual(pinnedDemo.connection.id, demo.id);
});

test('resolveTarget reports not_found for missing or disabled pinned targets and rejects demo auto-route', () => {
  const connection = createConnection(db, { adapter: 'openai', baseUrl: 'http://localhost:1234/v1' });
  const demo = createConnection(db, { adapter: 'demo' });
  replaceDiscoveredModels(db, connection.id, [descriptor(connection.id, 'model-a')], '2026-01-01T00:00:00.000Z');
  replaceDiscoveredModels(db, demo.id, [descriptor(demo.id, 'demo-image')], '2026-01-01T00:00:00.000Z');

  expectApiError(
    () =>
      resolveTarget(
        db,
        imageIntent({ target: { mode: 'pinned', connectionId: 'con_missing', modelId: 'model-a' } }),
        DEFAULT_SETTINGS,
      ),
    404,
    'not_found',
  );
  expectApiError(
    () =>
      resolveTarget(
        db,
        imageIntent({ target: { mode: 'pinned', connectionId: connection.id, modelId: 'missing-model' } }),
        DEFAULT_SETTINGS,
      ),
    404,
    'not_found',
  );

  updateConnection(db, connection.id, { enabled: false });
  expectApiError(
    () =>
      resolveTarget(
        db,
        imageIntent({ target: { mode: 'pinned', connectionId: connection.id, modelId: 'model-a' } }),
        DEFAULT_SETTINGS,
      ),
    404,
    'not_found',
  );

  // Only the Demo connection is enabled: auto-routing must never select it.
  const error = expectApiError(
    () => resolveTarget(db, imageIntent(), DEFAULT_SETTINGS),
    422,
    'missing_capability',
  );
  assert.deepEqual(error.details, { kind: 'image' });
  assert.strictEqual(
    error.message,
    'No connected model supports this request. Add a suitable model or adjust the settings.',
  );
});

test('resolveTarget maps pinned validation errors to ApiError', () => {
  const connection = createConnection(db, { adapter: 'openai', baseUrl: 'http://localhost:1234/v1' });
  replaceDiscoveredModels(db, connection.id, [descriptor(connection.id, 'model-a')], '2026-01-01T00:00:00.000Z');

  const target = { mode: 'pinned' as const, connectionId: connection.id, modelId: 'model-a' };
  const unsupported = expectApiError(
    () => resolveTarget(db, imageIntent({ output: { aspectRatio: '3:2' }, target }), DEFAULT_SETTINGS),
    422,
    'unsupported_value',
  );
  assert.deepEqual(unsupported.details, { supported: ['1:1', '16:9'] });

  const tooMany = expectApiError(
    () => resolveTarget(db, imageIntent({ output: { n: 5 }, target }), DEFAULT_SETTINGS),
    422,
    'unsupported_value',
  );
  assert.deepEqual(tooMany.details, { supported: 4 });

  const video = expectApiError(
    () =>
      resolveTarget(
        db,
        { kind: 'video', prompt: 'waves', output: {}, target },
        DEFAULT_SETTINGS,
      ),
    422,
    'missing_capability',
  );
  assert.match(video.message, /video/i);

  const invalid = expectApiError(
    () => resolveTarget(db, imageIntent({ prompt: '   ', target }), DEFAULT_SETTINGS),
    400,
    'invalid_request',
  );
  assert.match(invalid.message, /prompt/i);
});

test('getConnectionSecret is only returned by resolveTarget, never as a public connection', () => {
  const connection = createConnection(db, {
    adapter: 'openrouter',
    apiKey: 'sk-or-secret',
  });
  replaceDiscoveredModels(db, connection.id, [descriptor(connection.id, 'model-a')], '2026-01-01T00:00:00.000Z');
  const resolved = resolveTarget(
    db,
    imageIntent({ target: { mode: 'pinned', connectionId: connection.id, modelId: 'model-a' } }),
    DEFAULT_SETTINGS,
  );
  assert.strictEqual(resolved.connection.apiKey, 'sk-or-secret');
  assert.strictEqual(getConnectionSecret(db, connection.id)?.apiKey, 'sk-or-secret');
});
