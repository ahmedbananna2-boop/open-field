import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import type {
  Character,
  CompileReport,
  GenerationView,
  ModelDescriptor,
} from '../../shared/types.ts';
import type { ProviderResult } from '../../server/adapters/types.ts';
import { createAsset } from '../../server/stores/assets.ts';
import { createCharacter, getCharacter } from '../../server/stores/characters.ts';
import { createConnection } from '../../server/stores/connections.ts';
import { replaceDiscoveredModels } from '../../server/stores/models.ts';
import { bootTestApp, type BootedApp } from '../helpers/boot.ts';
import {
  createFakeAdapter,
  pngOutput,
  tinyPngBytes,
  type FakeAdapterHarness,
} from '../helpers/fake-adapter.ts';
import { deferred, waitFor } from '../helpers/wait.ts';

const NOW = '2026-06-01T12:00:00.000Z';
const API_KEY = 'sk-characters-compile-secret-123456';

function makeDescriptor(
  connectionId: string,
  modelId: string,
  displayName: string,
  partial: Partial<ModelDescriptor>,
): ModelDescriptor {
  return {
    connectionId,
    modelId,
    displayName,
    source: 'discovered',
    updatedAt: NOW,
    ...partial,
  };
}

let ctx: BootedApp;
let harness: FakeAdapterHarness;
let connectionId = '';
let ids: { a: string; b: string; c: string; d: string };
let mira: Character;
let pair: Character;
let single: Character;
let zero: Character;

beforeEach(async () => {
  harness = createFakeAdapter();
  ctx = await bootTestApp({ registry: { openai: harness.adapter } });
  const connection = createConnection(ctx.db, {
    name: 'Local Fake',
    adapter: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    apiKey: API_KEY,
  });
  connectionId = connection.id;
  replaceDiscoveredModels(
    ctx.db,
    connectionId,
    [
      makeDescriptor(connectionId, 'image-edit', 'Image Edit', {
        image: {
          generate: true,
          edit: { references: { min: 1, max: 2 } },
          maxN: 1,
          aspectRatios: ['1:1'],
        },
        pricing: { image: { perImageUsd: 0.04 } },
      }),
      makeDescriptor(connectionId, 'text-only', 'Text Only', {
        image: { generate: true, maxN: 1, aspectRatios: ['1:1'] },
        pricing: { image: { perImageUsd: 0.02 } },
      }),
      makeDescriptor(connectionId, 'pair-model', 'Pair Model', {
        image: {
          generate: true,
          edit: { references: { min: 2, max: 3 } },
          maxN: 1,
          aspectRatios: ['1:1'],
        },
        pricing: { image: { perImageUsd: 0.04 } },
      }),
      makeDescriptor(connectionId, 'video-ref', 'Video Ref', {
        video: {
          textToVideo: true,
          imageToVideo: true,
          frameInputs: ['first_frame'],
          referenceToVideo: true,
          maxReferenceImages: 2,
          aspectRatios: ['16:9'],
          resolutions: ['720p'],
        },
        pricing: {
          video: {
            perSecond: [{ resolutions: ['720p'], audio: false, usdPerSecond: 0.1 }],
          },
        },
      }),
    ],
    NOW,
  );

  const seedAsset = async (name: string): Promise<string> => {
    const asset = await createAsset(ctx.db, ctx.config.dataDir, {
      bytes: tinyPngBytes(),
      source: 'upload',
      name,
    });
    return asset.id;
  };
  ids = {
    a: await seedAsset('A'),
    b: await seedAsset('B'),
    c: await seedAsset('C'),
    d: await seedAsset('D'),
  };
  mira = createCharacter(ctx.db, {
    name: 'Mira',
    description: '29, tall and dark hair!',
    referenceAssetIds: [ids.a, ids.b, ids.c],
    defaultLookId: null,
  });
  pair = createCharacter(ctx.db, {
    name: 'Tess',
    description: 'curly hair and freckles',
    referenceAssetIds: [ids.a, ids.b],
    defaultLookId: null,
  });
  single = createCharacter(ctx.db, {
    name: 'Sol',
    description: 'short silver hair',
    referenceAssetIds: [ids.c],
    defaultLookId: null,
  });
  const created = createCharacter(ctx.db, {
    name: 'Zed',
    description: 'wears a red coat',
    referenceAssetIds: [ids.d],
    defaultLookId: null,
  });
  const deleted = await ctx.request('DELETE', `/api/assets/${ids.d}`);
  assert.equal(deleted.status, 204, deleted.text);
  zero = getCharacter(ctx.db, created.id)!;
  assert.deepEqual(zero.referenceAssetIds, []);
});

afterEach(async () => {
  if (ctx) {
    await ctx.close();
  }
  ctx = undefined as unknown as BootedApp;
});

function pinned(modelId: string): { mode: 'pinned'; connectionId: string; modelId: string } {
  return { mode: 'pinned', connectionId, modelId };
}

function imageIntent(
  characterId: string | undefined,
  modelId = 'image-edit',
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: 'image',
    prompt: 'A portrait',
    ...(characterId !== undefined ? { characterId } : {}),
    output: { n: 1, aspectRatio: '1:1' },
    target: pinned(modelId),
    ...extra,
  };
}

function videoIntent(
  characterId: string | undefined,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: 'video',
    prompt: 'A walk',
    ...(characterId !== undefined ? { characterId } : {}),
    output: {},
    target: pinned('video-ref'),
    ...extra,
  };
}

async function preview(intent: Record<string, unknown>): Promise<{
  report: CompileReport;
  intent: Record<string, unknown>;
  text: string;
}> {
  const res = await ctx.request('POST', '/api/compile/preview', { intent });
  assert.equal(res.status, 200, res.text);
  return { report: res.json.report, intent: res.json.intent, text: res.text };
}

async function postGeneration(intent: Record<string, unknown>): Promise<GenerationView> {
  const res = await ctx.request('POST', '/api/generations', { intent });
  assert.equal(res.status, 201, res.text);
  return res.json.generation;
}

async function fetchGeneration(id: string): Promise<GenerationView> {
  const res = await ctx.request('GET', `/api/generations/${id}`);
  assert.equal(res.status, 200, res.text);
  return res.json.generation;
}

async function waitGeneration(
  id: string,
  predicate: (generation: GenerationView) => boolean,
  label = 'generation state',
): Promise<GenerationView> {
  return waitFor(
    async () => {
      const generation = await fetchGeneration(id);
      return predicate(generation) ? generation : null;
    },
    { label, timeoutMs: 4000 },
  );
}

function requestInputs(report: CompileReport): unknown {
  assert.equal(typeof report.request.body, 'object');
  return (report.request.body as Record<string, unknown>).inputs;
}

function generationCount(): number {
  const row = ctx.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM generations');
  return Number(row?.count ?? 0);
}

test('references mode preview and generation attach capped character references and keep intent inputs clean', async () => {
  const intent = imageIntent(mira.id);
  const { report, intent: normalized } = await preview(intent);
  assert.deepEqual(report.character, {
    id: mira.id,
    name: 'Mira',
    mode: 'references',
    referenceCount: 2,
  });
  assert.deepEqual(report.inputs, [
    { assetId: ids.a, role: 'reference', kind: 'image' },
    { assetId: ids.b, role: 'reference', kind: 'image' },
  ]);
  assert.equal(
    report.finalPrompt,
    'A portrait The subject matches the reference images of Mira: 29, tall and dark hair.',
  );
  assert.deepEqual(report.warnings, [
    'Character "Mira" has 3 reference image(s); Image Edit accepts 2 with the current inputs — using 2 of them.',
  ]);
  assert.deepEqual(report.promptGuided, []);
  assert.deepEqual(requestInputs(report), [ids.a, ids.b]);
  assert.equal(normalized.characterId, mira.id);
  assert.equal('inputs' in normalized, false);

  const submitted = await postGeneration(intent);
  assert.equal(submitted.status, 'queued');
  const done = await waitGeneration(submitted.id, (view) => view.status === 'completed');
  assert.equal(harness.executeCalls.length, 1);
  assert.deepEqual(
    harness.executeCalls[0]!.inputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.equal(done.intent.characterId, mira.id);
  assert.equal('inputs' in done.intent, false);
  assert.deepEqual(
    done.compiled.inputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.deepEqual(done.compiled.character, {
    id: mira.id,
    name: 'Mira',
    mode: 'references',
    referenceCount: 2,
  });
  assert.equal(done.outputAssetIds.length, 1);
});

test('character references already present in caller inputs count as shared slots without duplication', async () => {
  const intent = imageIntent(pair.id, 'image-edit', {
    inputs: [{ assetId: ids.a, role: 'reference' }],
  });
  const { report, intent: normalized } = await preview(intent);
  assert.deepEqual(report.character, {
    id: pair.id,
    name: 'Tess',
    mode: 'references',
    referenceCount: 2,
  });
  assert.deepEqual(
    report.inputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.deepEqual(report.warnings, []);
  assert.equal(
    report.finalPrompt,
    'A portrait The subject matches the reference images of Tess: curly hair and freckles.',
  );
  assert.deepEqual(requestInputs(report), [ids.a, ids.b]);
  // Only the caller's own input is stored on the intent.
  assert.deepEqual(normalized.inputs, [{ assetId: ids.a, role: 'reference' }]);
});

test('occupied reference slots fall back to description-only prompt mode', async () => {
  const intent = imageIntent(single.id, 'image-edit', {
    inputs: [
      { assetId: ids.a, role: 'reference' },
      { assetId: ids.b, role: 'reference' },
    ],
  });
  const { report } = await preview(intent);
  assert.deepEqual(report.character, {
    id: single.id,
    name: 'Sol',
    mode: 'prompt',
    referenceCount: 0,
  });
  assert.deepEqual(
    report.inputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.equal(
    report.finalPrompt,
    'A portrait Keep the subject consistent with the character Sol: short silver hair.',
  );
  assert.deepEqual(report.promptGuided, ['character']);
  assert.deepEqual(report.warnings, [
    'Character "Sol" is applied through prompt guidance for Image Edit: the reference slots are already in use.',
  ]);
});

test('text-only model falls back to prompt guidance for the character', async () => {
  const { report } = await preview(imageIntent(pair.id, 'text-only'));
  assert.deepEqual(report.character, {
    id: pair.id,
    name: 'Tess',
    mode: 'prompt',
    referenceCount: 0,
  });
  assert.equal(
    report.finalPrompt,
    'A portrait Keep the subject consistent with the character Tess: curly hair and freckles.',
  );
  assert.deepEqual(report.promptGuided, ['character']);
  assert.deepEqual(report.warnings, [
    'Character "Tess" is applied through prompt guidance for Text Only: the model does not support reference image inputs.',
  ]);
  assert.deepEqual(report.inputs, []);
  assert.deepEqual(requestInputs(report), []);
});

test('model minimum unmet falls back to prompt guidance', async () => {
  const { report } = await preview(imageIntent(single.id, 'pair-model'));
  assert.deepEqual(report.character, {
    id: single.id,
    name: 'Sol',
    mode: 'prompt',
    referenceCount: 0,
  });
  assert.equal(
    report.finalPrompt,
    'A portrait Keep the subject consistent with the character Sol: short silver hair.',
  );
  assert.deepEqual(report.promptGuided, ['character']);
  assert.deepEqual(report.warnings, [
    'Character "Sol" is applied through prompt guidance for Pair Model: the model needs at least 2 reference images.',
  ]);
  assert.deepEqual(report.inputs, []);
});

test('character left with zero references is applied through prompt guidance', async () => {
  const { report } = await preview(imageIntent(zero.id));
  assert.deepEqual(report.character, {
    id: zero.id,
    name: 'Zed',
    mode: 'prompt',
    referenceCount: 0,
  });
  assert.equal(
    report.finalPrompt,
    'A portrait Keep the subject consistent with the character Zed: wears a red coat.',
  );
  assert.deepEqual(report.promptGuided, ['character']);
  assert.deepEqual(report.warnings, [
    'Character "Zed" is applied through prompt guidance for Image Edit: the character has no reference images left.',
  ]);
  assert.deepEqual(report.inputs, []);
});

test('video model with reference support attaches character references', async () => {
  const { report } = await preview(videoIntent(pair.id));
  assert.deepEqual(report.character, {
    id: pair.id,
    name: 'Tess',
    mode: 'references',
    referenceCount: 2,
  });
  assert.deepEqual(
    report.inputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.deepEqual(requestInputs(report), [ids.a, ids.b]);
  assert.equal(
    report.finalPrompt,
    'A walk The subject matches the reference images of Tess: curly hair and freckles.',
  );
  assert.deepEqual(report.promptGuided, []);
  assert.equal(
    report.warnings.some((warning) => warning.includes('Character "Tess"')),
    false,
  );
});

test('video frame input falls back to prompt guidance and keeps only the frame input', async () => {
  const { report } = await preview(
    videoIntent(pair.id, { inputs: [{ assetId: ids.c, role: 'first_frame' }] }),
  );
  assert.deepEqual(report.character, {
    id: pair.id,
    name: 'Tess',
    mode: 'prompt',
    referenceCount: 0,
  });
  assert.deepEqual(report.inputs, [{ assetId: ids.c, role: 'first_frame', kind: 'image' }]);
  assert.equal(
    report.finalPrompt,
    'A walk Keep the subject consistent with the character Tess: curly hair and freckles.',
  );
  assert.deepEqual(report.promptGuided, ['character']);
  const characterWarnings = report.warnings.filter((warning) =>
    warning.startsWith('Character "Tess"'),
  );
  assert.deepEqual(characterWarnings, [
    'Character "Tess" is applied through prompt guidance for Video Ref: frame inputs cannot be combined with reference images.',
  ]);
});

test('missing character returns 404 for preview and generation without creating rows', async () => {
  const before = generationCount();
  const intent = imageIntent('char_missing');
  for (const [route, body] of [
    ['/api/compile/preview', { intent }],
    ['/api/generations', { intent }],
  ] as const) {
    const res = await ctx.request('POST', route, body);
    assert.equal(res.status, 404, res.text);
    assert.equal(res.json.error.code, 'not_found');
    assert.equal(res.json.error.message, 'Character not found.');
  }
  assert.equal(generationCount(), before);
});

test('intent without a character keeps the legacy report shape and input behavior', async () => {
  const intent = {
    kind: 'image',
    prompt: 'A portrait',
    inputs: [{ assetId: ids.a, role: 'reference' }],
    output: { n: 1, aspectRatio: '1:1' },
    target: pinned('image-edit'),
  };
  const { report, intent: normalized } = await preview(intent);
  assert.equal('character' in report, false);
  assert.deepEqual(report.inputs, [{ assetId: ids.a, role: 'reference', kind: 'image' }]);
  assert.equal(report.finalPrompt, 'A portrait');
  assert.deepEqual(report.promptGuided, []);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(requestInputs(report), [ids.a]);
  assert.deepEqual(normalized.inputs, [{ assetId: ids.a, role: 'reference' }]);
  assert.equal('characterId' in normalized, false);
});

test('deleting the character mid-flight does not disturb a queued generation with stored compiled inputs', async () => {
  const before = harness.executeCalls.length;
  const gate = deferred<ProviderResult>();
  harness.setExecuteHandler(() => gate.promise);
  const submitted = await postGeneration(imageIntent(mira.id));
  try {
    await waitFor(() => harness.executeCalls.length === before + 1, {
      label: 'deferred execute call',
      timeoutMs: 4000,
    });
    const removed = await ctx.request('DELETE', `/api/characters/${mira.id}`);
    assert.equal(removed.status, 204, removed.text);
  } finally {
    gate.resolve({ outputs: [pngOutput()], costActualUsd: 0.2 });
  }
  const done = await waitGeneration(submitted.id, (view) => view.status === 'completed');
  assert.equal(done.outputAssetIds.length, 1);
  assert.deepEqual(
    done.compiled.inputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.deepEqual(done.compiled.character, {
    id: mira.id,
    name: 'Mira',
    mode: 'references',
    referenceCount: 2,
  });
});

test('retry after character edits reuses the stored compiled report and inputs', async () => {
  harness.setExecuteHandler(() => {
    throw new ApiError(500, 'provider_error', 'boom');
  });
  const submitted = await postGeneration(imageIntent(mira.id));
  const failed = await waitGeneration(submitted.id, (view) => view.status === 'failed');
  assert.equal(failed.error?.code, 'provider_error');
  assert.equal(harness.executeCalls.length, 1);
  const first = harness.executeCalls[0]!;
  const originalPrompt = first.report.finalPrompt;
  const originalInputs = first.report.inputs;
  const originalCharacter = first.report.character;
  assert.equal(
    originalPrompt,
    'A portrait The subject matches the reference images of Mira: 29, tall and dark hair.',
  );
  assert.deepEqual(
    originalInputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.deepEqual(originalCharacter, {
    id: mira.id,
    name: 'Mira',
    mode: 'references',
    referenceCount: 2,
  });

  const patched = await ctx.request('PATCH', `/api/characters/${mira.id}`, {
    description: 'Changed description.',
    referenceAssetIds: [ids.c],
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.json.character.description, 'Changed description.');
  assert.deepEqual(patched.json.character.referenceAssetIds, [ids.c]);

  const retry = await ctx.request('POST', `/api/generations/${submitted.id}/retry`);
  assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.json.generation.status, 'queued');

  const failedAgain = await waitGeneration(
    submitted.id,
    (view) => view.status === 'failed' && harness.executeCalls.length === 2,
    'retried generation failure',
  );
  assert.equal(harness.executeCalls.length, 2);
  const second = harness.executeCalls[1]!;
  assert.equal(second.report.finalPrompt, originalPrompt);
  assert.deepEqual(second.report.inputs, originalInputs);
  assert.deepEqual(second.report.character, originalCharacter);
  assert.deepEqual(
    second.inputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.deepEqual(
    failedAgain.compiled.inputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.deepEqual(failedAgain.compiled.character, originalCharacter);
  assert.equal(failedAgain.compiled.finalPrompt, originalPrompt);
});

test('retry after a stored reference asset is deleted fails on input loading without recompiling', async () => {
  harness.setExecuteHandler(() => {
    throw new ApiError(500, 'provider_error', 'boom');
  });
  const submitted = await postGeneration(imageIntent(mira.id));
  const failed = await waitGeneration(submitted.id, (view) => view.status === 'failed');
  assert.equal(failed.error?.code, 'provider_error');
  assert.equal(harness.executeCalls.length, 1);

  const deleted = await ctx.request('DELETE', `/api/assets/${ids.a}`);
  assert.equal(deleted.status, 204, deleted.text);
  const updatedMira = await ctx.request('GET', `/api/characters/${mira.id}`);
  assert.deepEqual(updatedMira.json.character.referenceAssetIds, [ids.b, ids.c]);
  assert.deepEqual(
    updatedMira.json.character.references.map((ref: { assetId: string }) => ref.assetId),
    [ids.b, ids.c],
  );
  const updatedPair = await ctx.request('GET', `/api/characters/${pair.id}`);
  assert.deepEqual(updatedPair.json.character.referenceAssetIds, [ids.b]);
  assert.deepEqual(
    updatedPair.json.character.references.map((ref: { assetId: string }) => ref.assetId),
    [ids.b],
  );

  const retry = await ctx.request('POST', `/api/generations/${submitted.id}/retry`);
  assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.json.generation.status, 'queued');

  const failedAgain = await waitGeneration(
    submitted.id,
    (view) => view.status === 'failed' && view.error?.code === 'invalid_request',
    'retried generation input failure',
  );
  assert.equal(failedAgain.error?.message, 'An input asset was not found.');
  assert.equal(harness.executeCalls.length, 1);
  assert.deepEqual(
    failedAgain.compiled.inputs.map((input) => input.assetId),
    [ids.a, ids.b],
  );
  assert.deepEqual(failedAgain.compiled.character, {
    id: mira.id,
    name: 'Mira',
    mode: 'references',
    referenceCount: 2,
  });
  assert.equal(
    failedAgain.compiled.finalPrompt,
    'A portrait The subject matches the reference images of Mira: 29, tall and dark hair.',
  );
});
