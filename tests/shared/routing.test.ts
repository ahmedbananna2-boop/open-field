import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  favoriteKey,
  type AdapterKind,
  type AppSettings,
  type GenerationIntent,
  type ModelDescriptor,
  type ModelRecord,
} from '../../shared/types.ts';
import { autoRoute, rankRouteCandidates, type RouteCandidate } from '../../shared/routing.ts';

const DEFAULT_SETTINGS: AppSettings = {
  preferLocal: true,
  favoriteModels: [],
  workspaceTargets: {},
};

function imageDescriptor(
  modelId: string,
  connectionId: string,
  overrides: Partial<ModelDescriptor['image']> = {},
): ModelDescriptor {
  return {
    connectionId,
    modelId,
    displayName: modelId,
    source: 'discovered',
    updatedAt: '2026-12-26T00:00:00.000Z',
    image: {
      generate: true,
      maxN: 1,
      aspectRatios: ['1:1'],
      ...overrides,
    },
  };
}

function videoDescriptor(modelId: string, connectionId: string): ModelDescriptor {
  return {
    connectionId,
    modelId,
    displayName: modelId,
    source: 'discovered',
    updatedAt: '2026-12-26T00:00:00.000Z',
    video: { textToVideo: true, durationsSec: [4], aspectRatios: ['16:9'] },
  };
}

function candidate(options: {
  connectionId: string;
  modelId?: string;
  adapter?: AdapterKind;
  baseUrl?: string;
  priority?: number;
  enabled?: boolean;
  connectionIndex?: number;
  descriptor?: ModelDescriptor;
}): RouteCandidate {
  const modelId = options.modelId ?? `${options.connectionId}-model`;
  const connectionId = options.connectionId;
  const model: ModelRecord = {
    connectionId,
    modelId,
    descriptor: options.descriptor ?? imageDescriptor(modelId, connectionId),
    overrides: null,
    discoveredSource: 'discovered',
  };
  return {
    connection: {
      id: connectionId,
      name: connectionId,
      adapter: options.adapter ?? 'openrouter',
      baseUrl: options.baseUrl ?? 'https://openrouter.ai/api/v1',
      enabled: options.enabled ?? true,
      routingPriority: options.priority ?? 100,
    },
    model,
    connectionIndex: options.connectionIndex ?? 0,
  };
}

function ids(candidates: RouteCandidate[]): string[] {
  return candidates.map((entry) => `${entry.connection.id}/${entry.model.modelId}`);
}

function imageIntent(output: GenerationIntent['output'] = {}): GenerationIntent {
  return { kind: 'image', prompt: 'a red fox', output, target: { mode: 'auto' } };
}

test('rankRouteCandidates prefers local connections when preferLocal is true', () => {
  const cloud = candidate({
    connectionId: 'cloud',
    baseUrl: 'https://openrouter.ai/api/v1',
    priority: 0,
    connectionIndex: 0,
  });
  const local = candidate({
    connectionId: 'local',
    baseUrl: 'http://localhost:11434/v1',
    priority: 100,
    connectionIndex: 1,
  });

  assert.deepEqual(ids(rankRouteCandidates([cloud, local], DEFAULT_SETTINGS)), [
    'local/local-model',
    'cloud/cloud-model',
  ]);
  assert.deepEqual(
    ids(
      rankRouteCandidates([cloud, local], {
        ...DEFAULT_SETTINGS,
        preferLocal: false,
      }),
    ),
    ['cloud/cloud-model', 'local/local-model'],
  );
});

test('rankRouteCandidates falls back to priority order when preferLocal is false', () => {
  const cloud = candidate({
    connectionId: 'cloud',
    baseUrl: 'https://openrouter.ai/api/v1',
    priority: 0,
    connectionIndex: 0,
  });
  const local = candidate({
    connectionId: 'local',
    baseUrl: 'http://127.0.0.1:1234/v1',
    priority: 5,
    connectionIndex: 1,
  });

  assert.deepEqual(
    ids(
      rankRouteCandidates([local, cloud], {
        ...DEFAULT_SETTINGS,
        preferLocal: false,
      }),
    ),
    ['cloud/cloud-model', 'local/local-model'],
  );
  // With preferLocal true the local connection wins despite the higher priority number.
  assert.deepEqual(ids(rankRouteCandidates([cloud, local], DEFAULT_SETTINGS)), [
    'local/local-model',
    'cloud/cloud-model',
  ]);
});

test('rankRouteCandidates excludes Demo and disabled connections', () => {
  const demo = candidate({
    connectionId: 'demo',
    adapter: 'demo',
    baseUrl: 'demo://local',
    priority: 0,
  });
  const disabled = candidate({ connectionId: 'off', enabled: false, priority: 0 });
  const enabled = candidate({ connectionId: 'on', priority: 50 });

  assert.deepEqual(ids(rankRouteCandidates([demo, disabled, enabled], DEFAULT_SETTINGS)), [
    'on/on-model',
  ]);
});

test('rankRouteCandidates orders pinned favorites ahead of non-favorites', () => {
  const first = candidate({ connectionId: 'first', priority: 50, connectionIndex: 0 });
  const second = candidate({ connectionId: 'second', priority: 50, connectionIndex: 1 });
  const third = candidate({ connectionId: 'third', priority: 50, connectionIndex: 2 });

  const settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    preferLocal: false,
    favoriteModels: [
      favoriteKey('third', 'third-model'),
      favoriteKey('first', 'first-model'),
    ],
  };
  assert.deepEqual(ids(rankRouteCandidates([first, second, third], settings)), [
    'third/third-model',
    'first/first-model',
    'second/second-model',
  ]);
});

test('rankRouteCandidates preserves each connection model order for ties', () => {
  const firstA = candidate({
    connectionId: 'first',
    modelId: 'a',
    priority: 20,
    connectionIndex: 0,
  });
  const firstB = candidate({
    connectionId: 'first',
    modelId: 'b',
    priority: 20,
    connectionIndex: 0,
  });
  const secondA = candidate({
    connectionId: 'second',
    modelId: 'a',
    priority: 20,
    connectionIndex: 1,
  });

  assert.deepEqual(ids(rankRouteCandidates([firstA, firstB, secondA], DEFAULT_SETTINGS)), [
    'first/a',
    'first/b',
    'second/a',
  ]);

  const favoriteSettings: AppSettings = {
    ...DEFAULT_SETTINGS,
    favoriteModels: [favoriteKey('first', 'b')],
  };
  assert.deepEqual(ids(rankRouteCandidates([firstA, firstB, secondA], favoriteSettings)), [
    'first/b',
    'first/a',
    'second/a',
  ]);
});

test('autoRoute skips capability-ineligible candidates and applies validation defaults', () => {
  const limited = candidate({
    connectionId: 'limited',
    modelId: 'single',
    priority: 0,
    connectionIndex: 0,
    descriptor: imageDescriptor('single', 'limited', { maxN: 1 }),
  });
  const capable = candidate({
    connectionId: 'capable',
    modelId: 'batch',
    priority: 10,
    connectionIndex: 1,
    descriptor: imageDescriptor('batch', 'capable', { maxN: 4, aspectRatios: ['16:9'] }),
  });

  const decision = autoRoute(
    imageIntent({ n: 2, aspectRatio: '16:9' }),
    [limited, capable],
    DEFAULT_SETTINGS,
  );
  assert.deepEqual(decision, {
    ok: true,
    connectionId: 'capable',
    modelId: 'batch',
  });

  // Missing output.n defaults to 1, so the limited model qualifies.
  const defaults = autoRoute(imageIntent(), [limited, capable], DEFAULT_SETTINGS);
  assert.deepEqual(defaults, { ok: true, connectionId: 'limited', modelId: 'single' });
});

test('autoRoute never selects Demo or disabled candidates and reports no-candidate errors', () => {
  const demo = candidate({
    connectionId: 'demo',
    modelId: 'demo-image',
    adapter: 'demo',
    baseUrl: 'demo://local',
    priority: 0,
    descriptor: imageDescriptor('demo-image', 'demo', { maxN: 4 }),
  });
  const disabled = candidate({
    connectionId: 'off',
    enabled: false,
    priority: 1,
    descriptor: imageDescriptor('off-model', 'off', { maxN: 4 }),
  });

  const decision = autoRoute(imageIntent({ n: 2 }), [demo, disabled], DEFAULT_SETTINGS);
  assert.deepEqual(decision, {
    ok: false,
    code: 'missing_capability',
    message: 'No connected model supports this request. Add a suitable model or adjust the settings.',
    details: { kind: 'image' },
  });

  const noVideo = autoRoute(
    { kind: 'video', prompt: 'waves', output: {}, target: { mode: 'auto' } },
    [candidate({ connectionId: 'img-only' })],
    DEFAULT_SETTINGS,
  );
  assert.deepEqual(noVideo, {
    ok: false,
    code: 'missing_capability',
    message: 'No connected model supports this request. Add a suitable model or adjust the settings.',
    details: { kind: 'video' },
  });

  const video = candidate({
    connectionId: 'vid',
    modelId: 'veo',
    adapter: 'openrouter',
    connectionIndex: 0,
    descriptor: videoDescriptor('veo', 'vid'),
  });
  assert.deepEqual(
    autoRoute(
      { kind: 'video', prompt: 'waves', output: { durationSec: 4 }, target: { mode: 'auto' } },
      [video],
      DEFAULT_SETTINGS,
    ),
    { ok: true, connectionId: 'vid', modelId: 'veo' },
  );
});
