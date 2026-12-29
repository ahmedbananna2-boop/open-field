import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateIntent } from '../../shared/capabilities.ts';
import { costLabel } from '../../src/lib/format.ts';
import {
  addComposerInput,
  buildIntent,
  buildRouteCandidates,
  cameraMovesById,
  changeComposerInputRole,
  composerEstimate,
  composerStatesEqual,
  defaultLookForKind,
  hydrateComposer,
  inputLimits,
  newComposer,
  reconcileComposer,
  removeComposerInput,
  resolveComposerTarget,
  selectComposerCharacter,
  type ComposerState,
} from '../../src/features/create/composer-logic.ts';
import type { RouteCandidate } from '../../shared/routing.ts';
import type {
  AppSettings,
  Connection,
  GenerationIntent,
  ModelDescriptor,
} from '../../shared/types.ts';

const NOW = '2026-12-26T00:00:00.000Z';

function connection(id: string, overrides: Partial<Connection> = {}): Connection {
  return {
    id,
    name: id,
    adapter: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    hasKey: false,
    keyLast4: null,
    headers: {},
    enabled: true,
    routingPriority: 100,
    concurrency: 1,
    createdAt: NOW,
    lastSyncAt: NOW,
    ...overrides,
  };
}

function descriptor(
  connectionId: string,
  modelId: string,
  overrides: Partial<ModelDescriptor> = {},
): ModelDescriptor {
  return {
    connectionId,
    modelId,
    ...overrides,
  } as ModelDescriptor;
}

function candidate(
  conn: Connection,
  desc: Partial<Omit<ModelDescriptor, 'connectionId' | 'modelId'>>,
  connectionIndex = 0,
  modelId = 'model',
): RouteCandidate {
  const full = descriptor(conn.id, modelId, desc);
  return {
    connection: {
      id: conn.id,
      name: conn.name,
      adapter: conn.adapter,
      baseUrl: conn.baseUrl,
      enabled: conn.enabled,
      routingPriority: conn.routingPriority,
    },
    model: {
      connectionId: conn.id,
      modelId,
      descriptor: full,
      overrides: null,
      discoveredSource: 'discovered',
    },
    connectionIndex,
  };
}

function settings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    preferLocal: false,
    favoriteModels: [],
    workspaceTargets: {},
    ...overrides,
  };
}

const IMAGE_FIELDS: Partial<Omit<ModelDescriptor, 'connectionId' | 'modelId'>> = {
  image: {
    generate: true,
    edit: { references: { min: 1, max: 3 }, mask: true, strength: true },
    maxN: 4,
    aspectRatios: ['16:9', '4:5', '1:1'],
    resolutions: ['1K', '2K'],
    sizes: ['1024x1024'],
    quality: ['standard', 'high'],
    outputFormats: ['png', 'jpeg'],
    seed: true,
    negativePrompt: true,
  },
  pricing: {
    image: { perImageUsd: 0.04, byResolutionUsd: { '2K': 0.08 } },
  },
};

const seedream = descriptor('cloud', 'seedream', {
  displayName: 'Seedream',
  ...IMAGE_FIELDS,
});

const editOnly = descriptor('cloud', 'edit-only', {
  displayName: 'Edit Only',
  image: {
    generate: false,
    edit: { references: { min: 1, max: 2 } },
    aspectRatios: ['1:1'],
  },
  pricing: { image: { perImageUsd: 0.05 } },
});

const openAiInferred = descriptor('local', 'gpt-image', {
  displayName: 'GPT Image',
  source: 'inferred',
  image: {
    generate: true,
    maxN: 1,
    aspectRatios: ['1:1'],
  },
  pricing: { image: { perMegapixelUsd: 0.02 } },
});

const veo = descriptor('cloud', 'veo', {
  displayName: 'Veo',
  video: {
    textToVideo: true,
    imageToVideo: true,
    referenceToVideo: true,
    frameInputs: ['first_frame', 'last_frame'],
    maxReferenceImages: 2,
    tasks: ['generate', 'extend'],
    durationsSec: [4, 6, 8],
    aspectRatios: ['16:9', '9:16'],
    resolutions: ['720p', '1080p'],
    generateAudio: true,
    seed: true,
  },
  pricing: {
    video: {
      perSecond: [
        { usdPerSecond: 0.2 },
        { resolutions: ['1080p'], usdPerSecond: 0.3 },
        { audio: true, resolutions: ['1080p'], usdPerSecond: 0.5 },
      ],
    },
  },
});

const frameOnlyVideo = descriptor('cloud', 'frame-video', {
  displayName: 'Frame Video',
  video: {
    textToVideo: true,
    imageToVideo: true,
    frameInputs: ['first_frame'],
    durationsSec: [5],
  },
  pricing: { video: { perSecond: [{ usdPerSecond: 0.1 }] } },
});

const refOnlyVideo = descriptor('cloud', 'ref-video', {
  displayName: 'Ref Video',
  video: {
    textToVideo: true,
    referenceToVideo: true,
    maxReferenceImages: 2,
    frameInputs: [],
    durationsSec: [4],
    aspectRatios: ['16:9'],
  },
});

const baseState = (): ComposerState => ({
  target: { mode: 'auto' },
  prompt: 'A lighthouse at dusk',
  negativePrompt: '',
  inputs: [],
  characterId: null,
  lookId: null,
  cameraMoveIds: [],
  output: {},
});

// ---------------------------------------------------------------------------
// newComposer
// ---------------------------------------------------------------------------

test('newComposer uses workspace target when set and starts blank with kind defaults', () => {
  const pinned = { mode: 'pinned' as const, connectionId: 'c1', modelId: 'm1' };
  const s = settings({ workspaceTargets: { image: pinned } });
  const image = newComposer('image', s);
  assert.deepEqual(image.target, pinned);
  assert.notEqual(image.target, pinned);
  assert.equal(image.prompt, '');
  assert.equal(image.negativePrompt, '');
  assert.deepEqual(image.inputs, []);
  assert.equal(image.characterId, null);
  assert.equal(image.lookId, null);
  assert.deepEqual(image.cameraMoveIds, []);
  assert.deepEqual(image.output, { n: 1 });

  const video = newComposer('video', settings({ workspaceTargets: { video: pinned } }));
  assert.deepEqual(video.target, pinned);
  assert.deepEqual(video.output, {});

  const auto = newComposer('image', settings());
  assert.deepEqual(auto.target, { mode: 'auto' });
  assert.deepEqual(auto.output, { n: 1 });
});

// ---------------------------------------------------------------------------
// resolveComposerTarget
// ---------------------------------------------------------------------------

test('resolveComposerTarget auto skips demo and disabled connections and honors local-first ordering', () => {
  const disabled = connection('disabled', { enabled: false, baseUrl: 'http://localhost:9999/v1' });
  const demo = connection('demo', { adapter: 'demo', baseUrl: 'demo://local', routingPriority: 0 });
  const cloud = connection('cloud', {
    adapter: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    routingPriority: 0,
  });
  const local = connection('local', { baseUrl: 'http://localhost:1234/v1', routingPriority: 20 });
  const candidates = [
    candidate(disabled, IMAGE_FIELDS, 0, 'disabled-image'),
    candidate(demo, IMAGE_FIELDS, 1, 'demo-image'),
    candidate(cloud, IMAGE_FIELDS, 2, 'cloud-favorite'),
    candidate(local, IMAGE_FIELDS, 3, 'local-image'),
  ];

  const localFirst = resolveComposerTarget(
    baseState(),
    'image',
    candidates,
    settings({ preferLocal: true, favoriteModels: ['cloud::cloud-favorite'] }),
  );
  assert.equal(localFirst.ok, true);
  if (localFirst.ok) {
    assert.equal(localFirst.candidate.connection.id, 'local');
    assert.equal(localFirst.candidate.model.modelId, 'local-image');
  }

  const priorityOnly = resolveComposerTarget(
    baseState(),
    'image',
    candidates,
    settings({ preferLocal: false, favoriteModels: ['cloud::cloud-favorite'] }),
  );
  assert.equal(priorityOnly.ok, true);
  if (priorityOnly.ok) {
    assert.equal(priorityOnly.candidate.connection.id, 'cloud');
    assert.equal(priorityOnly.candidate.model.modelId, 'cloud-favorite');
  }
});

test('resolveComposerTarget auto skips models without the kind capability and falls back to edit-only', () => {
  const chat = connection('chat');
  const edit = connection('edit');
  const candidates = [
    candidate(chat, { chat: { vision: false } }, 0, 'chat-model'),
    candidate(edit, { image: { generate: false, edit: { references: { min: 1, max: 2 } } } }, 1, 'edit-model'),
  ];
  const result = resolveComposerTarget(baseState(), 'image', candidates, settings());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.candidate.model.modelId, 'edit-model');
  }

  const none = resolveComposerTarget(baseState(), 'video', candidates, settings());
  assert.deepEqual(none, {
    ok: false,
    message: 'No connected model supports this yet. Add or enable one in Connections.',
  });
});

test('resolveComposerTarget auto includes candidates from disabled connections in the pool only when enabled', () => {
  const off = connection('off', { enabled: false });
  const candidates = [candidate(off, IMAGE_FIELDS, 0, 'off-image')];
  const result = resolveComposerTarget(baseState(), 'image', candidates, settings());
  assert.equal(result.ok, false);

  const demo = connection('demo', { adapter: 'demo', baseUrl: 'demo://local' });
  const demoOnly = resolveComposerTarget(baseState(), 'image', [candidate(demo, IMAGE_FIELDS, 0, 'demo-image')], settings());
  assert.equal(demoOnly.ok, false);
});

test('resolveComposerTarget pinned returns candidate or friendly missing/disabled error', () => {
  const cloud = connection('cloud');
  const candidateA = candidate(cloud, IMAGE_FIELDS, 0, 'seedream');
  const pinnedState: ComposerState = {
    ...baseState(),
    target: { mode: 'pinned', connectionId: 'cloud', modelId: 'seedream' },
  };
  const found = resolveComposerTarget(pinnedState, 'image', [candidateA], settings());
  assert.equal(found.ok, true);
  if (found.ok) {
    assert.equal(found.candidate.model.modelId, 'seedream');
  }

  const missing = resolveComposerTarget(
    { ...pinnedState, target: { mode: 'pinned', connectionId: 'cloud', modelId: 'gone' } },
    'image',
    [candidateA],
    settings(),
  );
  assert.deepEqual(missing, {
    ok: false,
    message: 'The selected model is no longer connected. Pick another model.',
  });

  const disabled = connection('cloud', { enabled: false });
  const gone = resolveComposerTarget(pinnedState, 'image', [candidate(disabled, IMAGE_FIELDS, 0, 'seedream')], settings());
  assert.equal(gone.ok, false);
  if (!gone.ok) {
    assert.match(gone.message, /no longer connected/);
  }

  // Pinned Demo models remain selectable even though Auto never chooses them.
  const demo = connection('demo', { adapter: 'demo', baseUrl: 'demo://local' });
  const demoPinned = resolveComposerTarget(
    { ...pinnedState, target: { mode: 'pinned', connectionId: 'demo', modelId: 'demo-image' } },
    'image',
    [candidate(demo, IMAGE_FIELDS, 0, 'demo-image')],
    settings(),
  );
  assert.equal(demoPinned.ok, true);
});

test('buildRouteCandidates flattens disabled and enabled connections with stable indices', () => {
  const first = connection('first');
  const second = connection('second', { enabled: false });
  const candidates = buildRouteCandidates(
    [first, second],
    {
      first: [{ connectionId: 'first', modelId: 'a', descriptor: seedream, overrides: null, discoveredSource: 'discovered' }],
      second: [{ connectionId: 'second', modelId: 'b', descriptor: veo, overrides: null, discoveredSource: 'discovered' }],
    },
  );
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0]!.connectionIndex, 0);
  assert.equal(candidates[1]!.connectionIndex, 1);
  assert.equal(candidates[1]!.connection.enabled, false);
});

// ---------------------------------------------------------------------------
// inputLimits and input operations
// ---------------------------------------------------------------------------

test('inputLimits describes image edit capability and text-only fallback', () => {
  const image = inputLimits('image', seedream);
  assert.equal(image.enabled, true);
  assert.equal(image.imageMode, 'references');
  assert.deepEqual(image.roles, ['reference']);
  assert.equal(image.min, 1);
  assert.equal(image.max, 3);
  assert.equal(image.allowsFrames, false);
  assert.equal(image.allowsReferences, true);
  assert.equal(image.refsMax, 3);
  assert.deepEqual(image.frameInputs, []);

  const textOnly = inputLimits('image', openAiInferred);
  assert.equal(textOnly.enabled, false);
  assert.deepEqual(textOnly.roles, []);
  assert.equal(textOnly.allowsReferences, false);
  assert.match(textOnly.note, /text only/i);
});

test('inputLimits describes video frame, reference, mixed, and text-only modes', () => {
  const mixed = inputLimits('video', veo);
  assert.equal(mixed.enabled, true);
  assert.equal(mixed.allowsFrames, true);
  assert.equal(mixed.allowsReferences, true);
  assert.deepEqual(mixed.frameInputs, ['first_frame', 'last_frame']);
  assert.deepEqual(mixed.roles, ['first_frame', 'last_frame', 'reference']);
  assert.equal(mixed.min, 0);
  assert.equal(mixed.max, 2);
  assert.equal(mixed.refsMax, 2);
  assert.match(mixed.note, /first\/last frame/i);

  const frameOnly = inputLimits('video', frameOnlyVideo);
  assert.equal(frameOnly.enabled, true);
  assert.equal(frameOnly.allowsFrames, true);
  assert.equal(frameOnly.allowsReferences, false);
  assert.deepEqual(frameOnly.roles, ['first_frame']);
  assert.equal(frameOnly.refsMax, 0);
  assert.equal(frameOnly.max, 1);

  const refsOnly = inputLimits('video', refOnlyVideo);
  assert.equal(refsOnly.enabled, true);
  assert.equal(refsOnly.allowsFrames, false);
  assert.equal(refsOnly.allowsReferences, true);
  assert.deepEqual(refsOnly.roles, ['reference']);
  assert.equal(refsOnly.refsMax, 2);
  assert.equal(refsOnly.max, 2);

  const textOnly = inputLimits('video', descriptor('cloud', 't2v', { video: { textToVideo: true } }));
  assert.equal(textOnly.enabled, false);
  assert.equal(textOnly.allowsFrames, false);
  assert.equal(textOnly.allowsReferences, false);
  assert.deepEqual(textOnly.roles, []);
  assert.match(textOnly.note, /text only/i);
});

test('addComposerInput enforces image reference rules and never mutates prior state', () => {
  const start = baseState();
  const added = addComposerInput(start, 'image', seedream, 'ast_1', 'reference');
  assert.equal(added.ok, true);
  assert.equal(start.inputs.length, 0);
  assert.deepEqual(added.ok ? added.state.inputs : [], [{ assetId: 'ast_1', role: 'reference' }]);

  const duplicate = addComposerInput(added.ok ? added.state : start, 'image', seedream, 'ast_1', 'reference');
  assert.equal(duplicate.ok, false);

  const wrongRole = addComposerInput(start, 'image', seedream, 'ast_1', 'first_frame');
  assert.equal(wrongRole.ok, false);

  const noEdit = addComposerInput(start, 'image', openAiInferred, 'ast_1', 'reference');
  assert.equal(noEdit.ok, false);

  const first = addComposerInput(start, 'image', seedream, 'ast_1', 'reference');
  const second = addComposerInput(first.ok ? first.state : start, 'image', seedream, 'ast_2', 'reference');
  const two = addComposerInput(second.ok ? second.state : start, 'image', seedream, 'ast_3', 'reference');
  assert.equal(two.ok, true);
  if (two.ok) {
    assert.equal(two.state.inputs.length, 3);
    const over = addComposerInput(two.state, 'image', seedream, 'ast_4', 'reference');
    assert.equal(over.ok, false);
    assert.match(over.ok ? '' : over.message, /at most 3/i);
    assert.equal(two.state.inputs.length, 3);
  }

  const removed = removeComposerInput(two.ok ? two.state : start, 'ast_2');
  assert.deepEqual(removed.inputs, [
    { assetId: 'ast_1', role: 'reference' },
    { assetId: 'ast_3', role: 'reference' },
  ]);
  const removedAbsent = removeComposerInput(removed, 'missing');
  assert.deepEqual(removedAbsent.inputs, removed.inputs);
});

test('addComposerInput enforces video frame/reference mixing, replacement, and reference limits', () => {
  const start: ComposerState = { ...baseState(), target: { mode: 'pinned', connectionId: 'cloud', modelId: 'veo' } };
  const withFirst = addComposerInput(start, 'video', veo, 'frame_a', 'first_frame');
  assert.equal(withFirst.ok, true);

  // Same frame role replaces the previous first frame.
  const replaced = addComposerInput(withFirst.ok ? withFirst.state : start, 'video', veo, 'frame_b', 'first_frame');
  assert.equal(replaced.ok, true);
  if (replaced.ok) {
    assert.deepEqual(replaced.state.inputs, [{ assetId: 'frame_b', role: 'first_frame' }]);
  }

  // Adding a last frame alongside a first frame works.
  const bothFrames = addComposerInput(replaced.ok ? replaced.state : start, 'video', veo, 'frame_c', 'last_frame');
  assert.equal(bothFrames.ok, true);
  if (bothFrames.ok) {
    assert.deepEqual(bothFrames.state.inputs, [
      { assetId: 'frame_b', role: 'first_frame' },
      { assetId: 'frame_c', role: 'last_frame' },
    ]);
    const mixRef = addComposerInput(bothFrames.state, 'video', veo, 'ref_a', 'reference');
    assert.deepEqual(mixRef, {
      ok: false,
      message: 'Use either a first/last frame or reference images, not both.',
    });
  }

  const noFramesModel = addComposerInput(start, 'video', refOnlyVideo, 'frame_a', 'first_frame');
  assert.equal(noFramesModel.ok, false);

  const refs1 = addComposerInput(start, 'video', veo, 'ref_a', 'reference');
  assert.equal(refs1.ok, true);
  const mixFrame = addComposerInput(refs1.ok ? refs1.state : start, 'video', veo, 'frame_a', 'first_frame');
  assert.deepEqual(mixFrame, {
    ok: false,
    message: 'Use either a first/last frame or reference images, not both.',
  });

  const refs2 = addComposerInput(refs1.ok ? refs1.state : start, 'video', veo, 'ref_b', 'reference');
  assert.equal(refs2.ok, true);
  const refs3 = addComposerInput(refs2.ok ? refs2.state : start, 'video', veo, 'ref_c', 'reference');
  assert.equal(refs3.ok, false);
  if (!refs3.ok) {
    assert.match(refs3.message, /at most 2/i);
  }
  const dup = addComposerInput(refs2.ok ? refs2.state : start, 'video', veo, 'ref_a', 'last_frame');
  assert.equal(dup.ok, false);
});

test('changeComposerInputRole applies remove-then-add semantics without partial changes', () => {
  const start: ComposerState = { ...baseState(), target: { mode: 'pinned', connectionId: 'cloud', modelId: 'veo' } };
  const refsFirst = addComposerInput(start, 'video', veo, 'ref_a', 'reference');
  const refs = addComposerInput(
    refsFirst.ok ? refsFirst.state : start,
    'video',
    veo,
    'ref_b',
    'reference',
  );
  if (!refs.ok) {
    throw new Error('setup failed');
  }

  // Switching one reference to a frame while another reference remains mixes groups.
  const blocked = changeComposerInputRole(refs.state, 'video', veo, 'ref_a', 'first_frame');
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.message, 'Use either a first/last frame or reference images, not both.');
  }

  // With only one reference, switching it to first_frame succeeds.
  const single = addComposerInput(start, 'video', veo, 'ref_a', 'reference');
  if (!single.ok) throw new Error('setup failed');
  const switched = changeComposerInputRole(single.state, 'video', veo, 'ref_a', 'first_frame');
  assert.equal(switched.ok, true);
  if (switched.ok) {
    assert.deepEqual(switched.state.inputs, [{ assetId: 'ref_a', role: 'first_frame' }]);
  }

  // Changing first_frame into last_frame replaces an existing last_frame.
  const framesFirst = addComposerInput(start, 'video', veo, 'frame_a', 'first_frame');
  const frames = addComposerInput(
    framesFirst.ok ? framesFirst.state : start,
    'video',
    veo,
    'frame_b',
    'last_frame',
  );
  if (!frames.ok) throw new Error('setup failed');
  const roleSwap = changeComposerInputRole(frames.state, 'video', veo, 'frame_a', 'last_frame');
  assert.equal(roleSwap.ok, true);
  if (roleSwap.ok) {
    assert.deepEqual(roleSwap.state.inputs, [{ assetId: 'frame_a', role: 'last_frame' }]);
  }

  const missing = changeComposerInputRole(frames.state, 'video', veo, 'nope', 'reference');
  assert.equal(missing.ok, false);

  const unknownRole = changeComposerInputRole(
    frames.state,
    'video',
    veo,
    'frame_a',
    'sideways' as unknown as 'reference',
  );
  assert.equal(unknownRole.ok, false);
  // Original state was not mutated by any failed call.
  assert.deepEqual(frames.state.inputs, [
    { assetId: 'frame_a', role: 'first_frame' },
    { assetId: 'frame_b', role: 'last_frame' },
  ]);
});

// ---------------------------------------------------------------------------
// reconcileComposer
// ---------------------------------------------------------------------------

test('reconcileComposer image applies defaults, clamps n, prunes unsupported fields, and is idempotent', () => {
  const start: ComposerState = {
    ...baseState(),
    prompt: '  Keep me  ',
    negativePrompt: 'blur',
    inputs: [
      { assetId: 'a', role: 'reference' },
      { assetId: 'b', role: 'first_frame' },
      { assetId: 'c', role: 'reference' },
      { assetId: 'd', role: 'reference' },
      { assetId: 'e', role: 'reference' },
    ],
    lookId: 'film-noir',
    cameraMoveIds: ['slow-push-in'],
    output: {
      n: 99,
      aspectRatio: '99:1',
      resolution: '8K',
      quality: 'ultra',
      outputFormat: 'tiff',
      seed: 0,
      generateAudio: true,
      durationSec: 6,
    },
  };
  const snapshot = JSON.stringify(start);
  const next = reconcileComposer(start, 'image', { ...seedream, image: { ...seedream.image!, outputFormats: undefined } });
  assert.equal(JSON.stringify(start), snapshot);
  assert.equal(next.prompt, '  Keep me  ');
  assert.equal(next.negativePrompt, 'blur');
  assert.deepEqual(next.inputs, [
    { assetId: 'a', role: 'reference' },
    { assetId: 'c', role: 'reference' },
    { assetId: 'd', role: 'reference' },
  ]);
  assert.equal(next.output.n, 4);
  assert.equal(next.output.aspectRatio, '16:9');
  assert.equal(next.output.resolution, '1K');
  assert.equal(next.output.quality, 'standard');
  assert.equal(next.output.outputFormat, undefined);
  assert.equal(next.output.seed, 0);
  assert.equal('generateAudio' in next.output, false);
  assert.equal('durationSec' in next.output, false);
  assert.equal(next.lookId, 'film-noir');
  assert.deepEqual(next.cameraMoveIds, []);

  const again = reconcileComposer(next, 'image', { ...seedream, image: { ...seedream.image!, outputFormats: undefined } });
  assert.deepEqual(again, next);
  assert.equal(composerStatesEqual(next, again), true);
  assert.equal(composerStatesEqual(start, next), false);
});

test('reconcileComposer image works for missing lists, maxN default, and no-edit models', () => {
  const start: ComposerState = {
    ...baseState(),
    inputs: [{ assetId: 'a', role: 'reference' }],
    lookId: 'not-a-look',
    output: { aspectRatio: '16:9', resolution: '1K', quality: 'high', seed: 12 },
  };
  const next = reconcileComposer(start, 'image', openAiInferred);
  assert.deepEqual(next.inputs, []);
  assert.equal(next.lookId, null);
  assert.deepEqual(next.output, { n: 1, aspectRatio: '1:1' });

  const noChoices = descriptor('cloud', 'bare', { image: { generate: true } });
  const bare = reconcileComposer({ ...baseState(), output: { n: 5, seed: 0 } }, 'image', noChoices);
  assert.deepEqual(bare.output, { n: 1 });
  assert.deepEqual(reconcileComposer(bare, 'image', noChoices), bare);
});

test('reconcileComposer video defaults, prunes, preserves false audio and seed 0, and is idempotent', () => {
  const start: ComposerState = {
    ...baseState(),
    prompt: 'Ocean at dawn',
    inputs: [
      { assetId: 'first', role: 'first_frame' },
      { assetId: 'last', role: 'last_frame' },
      { assetId: 'ref', role: 'reference' },
    ],
    lookId: 'golden-hour-skin',
    cameraMoveIds: ['slow-push-in', 'orbit-left', 'slow-push-in', 'unknown-move'],
    output: {
      n: 2,
      quality: 'high',
      outputFormat: 'png',
      durationSec: 99,
      aspectRatio: '1:1',
      resolution: '4K',
      generateAudio: false,
      seed: 0,
    },
  };
  const snapshot = JSON.stringify(start);
  const next = reconcileComposer(start, 'video', veo);
  assert.equal(JSON.stringify(start), snapshot);
  assert.deepEqual(next.inputs, [
    { assetId: 'first', role: 'first_frame' },
    { assetId: 'last', role: 'last_frame' },
  ]);
  assert.equal(next.lookId, 'golden-hour-skin');
  assert.deepEqual(next.cameraMoveIds, ['slow-push-in', 'orbit-left']);
  assert.deepEqual(next.output, {
    durationSec: 4,
    aspectRatio: '16:9',
    resolution: '720p',
    generateAudio: false,
    seed: 0,
  });
  assert.equal('n' in next.output, false);
  assert.equal('quality' in next.output, false);
  assert.equal('outputFormat' in next.output, false);

  const again = reconcileComposer(next, 'video', veo);
  assert.deepEqual(again, next);
  assert.equal(composerStatesEqual(next, again), true);
});

test('reconcileComposer video keeps references only for reference-capable models and drops unsupported options', () => {
  const multiRefState: ComposerState = {
    ...baseState(),
    inputs: [
      { assetId: 'r1', role: 'reference' },
      { assetId: 'r2', role: 'reference' },
      { assetId: 'r3', role: 'reference' },
    ],
    output: { durationSec: 6, aspectRatio: '9:16', resolution: '1080p', generateAudio: true, seed: 7 },
  };
  const onMulti = reconcileComposer(multiRefState, 'video', veo);
  assert.deepEqual(onMulti.inputs, [
    { assetId: 'r1', role: 'reference' },
    { assetId: 'r2', role: 'reference' },
  ]);
  assert.deepEqual(onMulti.output, {
    durationSec: 6,
    aspectRatio: '9:16',
    resolution: '1080p',
    generateAudio: true,
    seed: 7,
  });

  const onFrameOnly = reconcileComposer(onMulti, 'video', frameOnlyVideo);
  assert.deepEqual(onFrameOnly.inputs, []);
  assert.deepEqual(onFrameOnly.output, { durationSec: 5 });
  assert.deepEqual(onFrameOnly.cameraMoveIds, []);

  // If both frames and references somehow exist, frames win.
  const mixed = reconcileComposer(
    {
      ...multiRefState,
      inputs: [
        { assetId: 'r1', role: 'reference' },
        { assetId: 'f1', role: 'first_frame' },
        { assetId: 'r2', role: 'reference' },
        { assetId: 'f2', role: 'first_frame' },
      ],
    },
    'video',
    veo,
  );
  assert.deepEqual(mixed.inputs, [{ assetId: 'f1', role: 'first_frame' }]);

  // No durations/aspect/resolution/generateAudio/seed support leaves output empty.
  const minimal = descriptor('cloud', 'minimal-video', { video: { textToVideo: true } });
  const bare = reconcileComposer(
    { ...multiRefState, inputs: [{ assetId: 'r1', role: 'reference' }], lookId: 'film-noir' },
    'video',
    minimal,
  );
  assert.deepEqual(bare.inputs, []);
  assert.deepEqual(bare.output, {});
  assert.equal(bare.lookId, 'film-noir');
  assert.deepEqual(reconcileComposer(bare, 'video', minimal), bare);
});

// ---------------------------------------------------------------------------
// buildIntent + composerEstimate
// ---------------------------------------------------------------------------

test('buildIntent keeps the prompt verbatim, omits blanks, copies inputs, and passes the target through', () => {
  const state: ComposerState = {
    target: { mode: 'pinned', connectionId: 'cloud', modelId: 'seedream' },
    prompt: '  A café at 3am — 写真  ',
    negativePrompt: '   ',
    inputs: [{ assetId: 'a1', role: 'reference' }],
    characterId: null,
    lookId: null,
    cameraMoveIds: ['orbit-left'],
    output: { n: 2, aspectRatio: '4:5', resolution: '2K', seed: 0 },
  };
  const snapshot = JSON.stringify(state);
  const intent = buildIntent(state, 'image', seedream);
  assert.equal(JSON.stringify(state), snapshot);
  assert.equal(intent.kind, 'image');
  assert.equal(intent.prompt, '  A café at 3am — 写真  ');
  assert.equal('negativePrompt' in intent, false);
  assert.deepEqual(intent.inputs, [{ assetId: 'a1', role: 'reference' }]);
  assert.notEqual(intent.inputs, state.inputs);
  assert.equal('controls' in intent, false);
  assert.deepEqual(intent.output, {
    n: 2,
    aspectRatio: '4:5',
    resolution: '2K',
    quality: 'standard',
    outputFormat: 'png',
    seed: 0,
  });
  assert.deepEqual(intent.target, state.target);

  const withControls: ComposerState = {
    ...state,
    negativePrompt: '  blurry, text ',
    lookId: 'film-noir',
  };
  const imageIntent = buildIntent(withControls, 'image', seedream);
  assert.equal(imageIntent.negativePrompt, 'blurry, text');
  assert.deepEqual(imageIntent.controls, { lookId: 'film-noir' });

  const videoState: ComposerState = {
    target: { mode: 'auto' },
    prompt: 'Slow push through a canyon',
    negativePrompt: '',
    inputs: [],
    characterId: null,
    lookId: 'film-noir',
    cameraMoveIds: ['slow-push-in', 'orbit-left'],
    output: { generateAudio: false },
  };
  const videoIntent = buildIntent(videoState, 'video', veo);
  assert.deepEqual(videoIntent.controls, { lookId: 'film-noir', cameraMoveIds: ['slow-push-in', 'orbit-left'] });
  assert.deepEqual(videoIntent.output, {
    durationSec: 4,
    aspectRatio: '16:9',
    resolution: '720p',
    generateAudio: false,
  });
  assert.equal('inputs' in videoIntent, false);
  assert.deepEqual(videoIntent.target, { mode: 'auto' });

  const noCameras: ComposerState = { ...videoState, lookId: null, cameraMoveIds: ['unknown'] };
  const bareIntent = buildIntent(noCameras, 'video', veo);
  assert.equal('controls' in bareIntent, false);
});

test('validateIntent and composerEstimate catch missing min refs, bad prompts, and unsupported values', () => {
  const editOnlyState: ComposerState = {
    ...baseState(),
    target: { mode: 'pinned', connectionId: 'cloud', modelId: 'edit-only' },
    prompt: 'Make it rain',
  };
  const noRefs = buildIntent(editOnlyState, 'image', editOnly);
  const validation = validateIntent(noRefs, editOnly);
  assert.equal(validation.ok, false);
  if (!validation.ok) {
    assert.equal(validation.error.code, 'missing_capability');
  }
  const estimateFail = composerEstimate(editOnlyState, 'image', editOnly, false);
  assert.equal(estimateFail.ok, false);
  if (!estimateFail.ok) {
    assert.equal(estimateFail.error.code, 'missing_capability');
  }

  // A min of 2 references is not met by a single reference.
  const minTwo = descriptor('cloud', 'two-ref', {
    image: { generate: false, edit: { references: { min: 2, max: 3 } } },
    pricing: { image: { perImageUsd: 0.1 } },
  });
  const oneRefState: ComposerState = {
    ...editOnlyState,
    inputs: [{ assetId: 'a1', role: 'reference' }],
    target: { mode: 'pinned', connectionId: 'cloud', modelId: 'two-ref' },
  };
  const oneRef = composerEstimate(oneRefState, 'image', minTwo, false);
  assert.equal(oneRef.ok, false);
  if (!oneRef.ok) {
    assert.equal(oneRef.error.code, 'unsupported_value');
  }

  const duplicateRef = addComposerInput(oneRefState, 'image', minTwo, 'a1', 'reference');
  assert.equal(duplicateRef.ok, false);

  const twoRefsState: ComposerState = {
    ...oneRefState,
    inputs: [
      { assetId: 'a1', role: 'reference' },
      { assetId: 'a2', role: 'reference' },
    ],
  };
  const okEstimate = composerEstimate(twoRefsState, 'image', minTwo, false);
  assert.equal(okEstimate.ok, true);
  if (okEstimate.ok) {
    assert.deepEqual(okEstimate.estimate, { usd: 0.1, basis: 'estimate' });
    assert.equal(okEstimate.intent.prompt, 'Make it rain');
  }

  const blankPrompt: ComposerState = { ...baseState(), prompt: '   ' };
  const blank = composerEstimate(blankPrompt, 'image', seedream, false);
  assert.equal(blank.ok, false);
  if (!blank.ok) {
    assert.equal(blank.error.code, 'invalid_request');
  }

  const rawBad: GenerationIntent = {
    kind: 'image',
    prompt: 'x',
    output: { aspectRatio: '99:1' },
    target: { mode: 'pinned', connectionId: 'cloud', modelId: 'seedream' },
  };
  const badValidation = validateIntent(rawBad, seedream);
  assert.equal(badValidation.ok, false);
  if (!badValidation.ok) {
    assert.equal(badValidation.error.code, 'unsupported_value');
  }

  const rawBadSeed: GenerationIntent = {
    kind: 'image',
    prompt: 'x',
    output: { seed: 1.5 },
    target: { mode: 'pinned', connectionId: 'cloud', modelId: 'seedream' },
  };
  assert.equal(validateIntent(rawBadSeed, seedream).ok, false);
});

test('composerEstimate computes estimates and cost labels for cloud, local, demo, and unknown pricing', () => {
  const cloudState: ComposerState = {
    ...baseState(),
    target: { mode: 'pinned', connectionId: 'cloud', modelId: 'seedream' },
    output: { n: 2, aspectRatio: '16:9', resolution: '2K' },
  };
  const cloud = composerEstimate(cloudState, 'image', seedream, false);
  assert.equal(cloud.ok, true);
  if (cloud.ok) {
    assert.deepEqual(cloud.estimate, { usd: 0.16, basis: 'estimate' });
    assert.equal(costLabel(cloud.estimate, null, 'openrouter'), '~$0.16');
  }

  const local = composerEstimate(cloudState, 'image', openAiInferred, true);
  assert.equal(local.ok, true);
  if (local.ok) {
    assert.deepEqual(local.estimate, { usd: 0, basis: 'local' });
    assert.equal(costLabel(local.estimate, null, 'openai'), 'Local');
    assert.equal(costLabel(local.estimate, null, 'openai').includes('$'), false);
  }

  const unknown = composerEstimate(
    { ...cloudState, target: { mode: 'pinned', connectionId: 'local', modelId: 'gpt-image' } },
    'image',
    openAiInferred,
    false,
  );
  assert.equal(unknown.ok, true);
  if (unknown.ok) {
    assert.equal(unknown.estimate.basis, 'unknown');
    assert.equal(unknown.estimate.usd, null);
    assert.equal(costLabel(unknown.estimate, null, 'openai'), 'Unknown');
  }

  const demoState: ComposerState = {
    ...baseState(),
    target: { mode: 'pinned', connectionId: 'demo', modelId: 'demo-image' },
    output: { n: 1, aspectRatio: '16:9' },
  };
  const demo = composerEstimate(demoState, 'image', seedream, true);
  assert.equal(demo.ok, true);
  if (demo.ok) {
    assert.equal(demo.estimate.basis, 'local');
    assert.equal(costLabel(demo.estimate, null, 'demo'), 'Demo');
  }

  const videoState: ComposerState = {
    target: { mode: 'pinned', connectionId: 'cloud', modelId: 'veo' },
    prompt: 'Waves crashing at golden hour',
    negativePrompt: '',
    inputs: [],
    characterId: null,
    lookId: null,
    cameraMoveIds: [],
    output: { durationSec: 6, resolution: '1080p', generateAudio: true },
  };
  const video = composerEstimate(videoState, 'video', veo, false);
  assert.equal(video.ok, true);
  if (video.ok) {
    assert.deepEqual(video.estimate, { usd: 3, basis: 'estimate' });
    assert.equal(costLabel(video.estimate, null, 'openrouter'), '~$3.00');
  }
});

// ---------------------------------------------------------------------------
// hydrateComposer and helpers
// ---------------------------------------------------------------------------

test('hydrateComposer rejects the wrong kind and keeps the prompt verbatim', () => {
  const intent: GenerationIntent = {
    kind: 'image',
    prompt: '  Café 写真 — untouched  ',
    negativePrompt: 'text, watermark',
    inputs: [{ assetId: 'a1', role: 'reference' }],
    controls: {
      lookId: 'film-noir',
      cameraMoveIds: ['slow-push-in'],
      lens: '35mm',
      lighting: 'low key',
      palette: 'warm',
      filmStock: 'Kodak',
    },
    output: { n: 2, aspectRatio: '4:5', resolution: '2K', seed: 0, quality: 'high' },
    target: { mode: 'pinned', connectionId: 'cloud', modelId: 'seedream' },
  };
  assert.equal(hydrateComposer(intent, 'video', settings(), veo), null);

  const hydrated = hydrateComposer(intent, 'image', settings(), seedream);
  assert.ok(hydrated);
  if (!hydrated) return;
  assert.equal(hydrated.prompt, intent.prompt);
  assert.equal(hydrated.negativePrompt, 'text, watermark');
  assert.deepEqual(hydrated.inputs, [{ assetId: 'a1', role: 'reference' }]);
  assert.equal(hydrated.lookId, 'film-noir');
  assert.deepEqual(hydrated.cameraMoveIds, []);
  assert.deepEqual(hydrated.output, {
    n: 2,
    aspectRatio: '4:5',
    resolution: '2K',
    quality: 'high',
    outputFormat: 'png',
    seed: 0,
  });
  assert.deepEqual(hydrated.target, { mode: 'pinned', connectionId: 'cloud', modelId: 'seedream' });
  // No extra control strings survive the hydration.
  assert.equal('lens' in hydrated, false);
});

test('hydrateComposer reconciles video intent and defaults auto targets to auto', () => {
  const intent: GenerationIntent = {
    kind: 'video',
    prompt: '  Tracking shot  ',
    controls: { lookId: 'golden-hour-skin', cameraMoveIds: ['slow-push-in', 'orbit-left', 'unknown'] },
    inputs: [
      { assetId: 'f1', role: 'first_frame' },
      { assetId: 'r1', role: 'reference' },
    ],
    output: {
      n: 3,
      durationSec: 6,
      aspectRatio: '9:16',
      resolution: '1080p',
      generateAudio: false,
      seed: 0,
    },
    target: { mode: 'auto' },
  };
  const hydrated = hydrateComposer(intent, 'video', settings(), veo);
  assert.ok(hydrated);
  if (!hydrated) return;
  assert.equal(hydrated.prompt, '  Tracking shot  ');
  assert.deepEqual(hydrated.target, { mode: 'auto' });
  assert.deepEqual(hydrated.inputs, [{ assetId: 'f1', role: 'first_frame' }]);
  assert.deepEqual(hydrated.output, {
    durationSec: 6,
    aspectRatio: '9:16',
    resolution: '1080p',
    generateAudio: false,
    seed: 0,
  });
  assert.deepEqual(hydrated.cameraMoveIds, ['slow-push-in', 'orbit-left']);
  assert.equal(hydrated.lookId, 'golden-hour-skin');

  const frameOnly = hydrateComposer(intent, 'video', settings(), frameOnlyVideo);
  assert.ok(frameOnly);
  if (frameOnly) {
    assert.deepEqual(frameOnly.inputs, [{ assetId: 'f1', role: 'first_frame' }]);
    assert.deepEqual(frameOnly.output, { durationSec: 5 });
  }
});

test('look and camera-move helpers filter by kind and known ids', () => {
  const looks = defaultLookForKind('image');
  assert.ok(looks.length > 10);
  assert.ok(looks.every((look) => look.kinds.includes('image')));
  assert.ok(looks.some((look) => look.id === 'film-noir'));
  assert.equal(looks.some((look) => look.id === 'not-a-look'), false);

  const moves = cameraMovesById(['slow-push-in', 'missing', 'orbit-left', 'slow-push-in']);
  assert.deepEqual(moves.map((move) => move.id), ['slow-push-in', 'orbit-left']);
  assert.equal(moves[0]!.name, 'Slow Push In');
});

test('selectComposerCharacter sets id, applies a valid default look, and clearing keeps the look', () => {
  const base = { ...newComposer('image', settings()), lookId: 'film-noir' };
  const selected = selectComposerCharacter(base, { id: 'char_1', defaultLookId: 'anime-cel' }, 'image');
  assert.equal(selected.characterId, 'char_1');
  assert.equal(selected.lookId, 'anime-cel');
  const noDefault = selectComposerCharacter(base, { id: 'char_2', defaultLookId: null }, 'image');
  assert.equal(noDefault.characterId, 'char_2');
  assert.equal(noDefault.lookId, 'film-noir');
  const cleared = selectComposerCharacter(selected, null, 'image');
  assert.equal(cleared.lookId, 'anime-cel');
  assert.equal(cleared.characterId, null);
});

test('buildIntent includes characterId only when selected and equality notices changes', () => {
  const state: ComposerState = {
    ...newComposer('image', settings()), prompt: 'A fox', characterId: 'char_1',
  };
  assert.equal(buildIntent(state, 'image', seedream).characterId, 'char_1');
  assert.equal('characterId' in buildIntent({ ...state, characterId: null }, 'image', seedream), false);
  assert.equal(composerStatesEqual(state, { ...state, characterId: null }), false);
  assert.equal(reconcileComposer(state, 'image', seedream).characterId, 'char_1');
  // a descriptor that cannot take references still keeps the character pick
  const textOnly = descriptor('cloud', 'text-only', {
    displayName: 'Text Only',
    image: { generate: true, maxN: 1, aspectRatios: ['1:1'] },
  });
  assert.equal(reconcileComposer(state, 'image', textOnly).characterId, 'char_1');
});

test('hydrateComposer keeps a character only when available and restores caller inputs', () => {
  const intent: GenerationIntent = {
    kind: 'image', prompt: 'A fox', characterId: 'char_1',
    inputs: [{ assetId: 'caller', role: 'reference' }],
    output: { n: 1 }, target: { mode: 'auto' },
  };
  const kept = hydrateComposer(intent, 'image', settings(), seedream, ['char_1']);
  assert.equal(kept?.characterId, 'char_1');
  assert.deepEqual(kept?.inputs, [{ assetId: 'caller', role: 'reference' }]);
  const missing = hydrateComposer(intent, 'image', settings(), seedream, []);
  assert.equal(missing?.characterId, null);
  assert.deepEqual(missing?.inputs, [{ assetId: 'caller', role: 'reference' }]);
  assert.equal(hydrateComposer(intent, 'image', settings(), seedream)?.characterId, 'char_1');
  assert.equal(hydrateComposer(intent, 'image', settings(), seedream, null)?.characterId, 'char_1');
  assert.equal(
    hydrateComposer({ ...intent, characterId: undefined }, 'image', settings(), seedream, [])?.characterId,
    null,
  );
});
