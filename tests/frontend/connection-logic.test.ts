import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  Connection,
  ModelDescriptor,
  ModelRecord,
} from '../../shared/types.ts';
import {
  buildConnectionPayload,
  buildOverridePayload,
  draftFromConnection,
  draftFromTemplate,
  groupModelOptions,
  keyLabel,
  modelBadges,
  overrideDraftFromRecord,
  resetOverrideDraft,
  sourceLabel,
  type ConnectionDraft,
  type OverrideDraft,
} from '../../src/features/connections/connection-logic.ts';

function connection(overrides: Partial<Connection> = {}): Connection {
  return {
    id: 'con_1',
    name: 'Local server',
    adapter: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    hasKey: false,
    keyLast4: null,
    headers: {},
    enabled: true,
    routingPriority: 100,
    concurrency: 1,
    createdAt: '2026-12-26T00:00:00.000Z',
    lastSyncAt: null,
    ...overrides,
  };
}

function descriptor(overrides: Partial<ModelDescriptor> = {}): ModelDescriptor {
  return {
    connectionId: 'con_1',
    modelId: 'model-1',
    displayName: 'Model One',
    source: 'discovered',
    updatedAt: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

function record(
  descOverrides: Partial<ModelDescriptor> = {},
  recordOverrides: Partial<ModelRecord> = {},
): ModelRecord {
  return {
    connectionId: 'con_1',
    modelId: 'model-1',
    descriptor: descriptor(descOverrides),
    overrides: null,
    discoveredSource: 'discovered',
    ...recordOverrides,
  };
}

const imageRecord = record(
  {
    displayName: 'Seedream',
    image: {
      generate: true,
      edit: { references: { min: 1, max: 3 }, mask: true, strength: true },
      maxN: 4,
      aspectRatios: ['16:9', '4:5'],
      resolutions: ['1K', '2K'],
      sizes: ['1024x1024'],
      quality: ['standard'],
      outputFormats: ['png'],
      seed: true,
      negativePrompt: true,
    },
  },
  {},
);

test('draftFromTemplate mirrors template defaults and adapter concurrency', () => {
  const openrouter = draftFromTemplate('openrouter');
  assert.equal(openrouter.templateId, 'openrouter');
  assert.equal(openrouter.adapter, 'openrouter');
  assert.equal(openrouter.name, 'OpenRouter');
  assert.equal(openrouter.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(openrouter.concurrency, 2);
  assert.equal(openrouter.routingPriority, 100);
  assert.equal(openrouter.enabled, true);
  assert.equal(openrouter.apiKey, '');
  assert.equal(openrouter.removeKey, false);
  assert.deepEqual(openrouter.headers, []);

  const lmstudio = draftFromTemplate('lmstudio');
  assert.equal(lmstudio.adapter, 'openai');
  assert.equal(lmstudio.baseUrl, 'http://localhost:1234/v1');
  assert.equal(lmstudio.name, 'LM Studio');
  assert.equal(lmstudio.concurrency, 1);

  const custom = draftFromTemplate('custom');
  assert.equal(custom.name, 'Custom server');
  assert.equal(custom.baseUrl, '');
  assert.equal(custom.adapter, 'openai');

  const unknown = draftFromTemplate('not-a-template');
  assert.equal(unknown.templateId, 'custom');
  assert.equal(unknown.baseUrl, '');
});

test('draftFromConnection never exposes a saved key and copies headers as rows', () => {
  const existing = connection({
    adapter: 'openrouter',
    name: 'My router',
    baseUrl: 'https://openrouter.ai/api/v1',
    hasKey: true,
    keyLast4: '1234',
    headers: { 'X-One': '1', 'X-Two': '2' },
    enabled: false,
    routingPriority: 12,
    concurrency: 3,
  });
  const draft = draftFromConnection(existing);
  assert.equal(draft.templateId, undefined);
  assert.equal(draft.name, 'My router');
  assert.equal(draft.adapter, 'openrouter');
  assert.equal(draft.apiKey, '');
  assert.equal(draft.removeKey, false);
  assert.deepEqual(draft.headers, [
    { key: 'X-One', value: '1' },
    { key: 'X-Two', value: '2' },
  ]);
  assert.equal(draft.enabled, false);
  assert.equal(draft.routingPriority, 12);
  assert.equal(draft.concurrency, 3);
});

test('create payload includes apiKey only when typed and trims fields', () => {
  const draft = draftFromTemplate('openrouter');
  draft.name = '  My Router  ';
  draft.baseUrl = 'https://openrouter.ai/api/v1///';
  draft.apiKey = '   ';
  draft.headers = [
    { key: '  X-Trace  ', value: ' abc ' },
    { key: '', value: '' },
  ];

  const blankKey = buildConnectionPayload(draft, 'create');
  assert.equal(blankKey.ok, true);
  if (!blankKey.ok) return;
  assert.equal('apiKey' in blankKey.payload, false);
  assert.equal(blankKey.payload.name, 'My Router');
  assert.equal(blankKey.payload.baseUrl, 'https://openrouter.ai/api/v1');
  assert.deepEqual(blankKey.payload.headers, { 'X-Trace': ' abc ' });
  assert.equal(blankKey.payload.enabled, true);
  assert.equal(blankKey.payload.routingPriority, 100);
  assert.equal(blankKey.payload.concurrency, 2);
  assert.equal('templateId' in blankKey.payload, false);

  draft.apiKey = '  sk-or-secret  ';
  const withKey = buildConnectionPayload(draft, 'create');
  assert.equal(withKey.ok, true);
  if (withKey.ok) {
    assert.equal(withKey.payload.apiKey, 'sk-or-secret');
  }
});

test('update payload omits a blank key, includes a new one, and sends null for removeKey', () => {
  const base = draftFromConnection(connection({ hasKey: true, keyLast4: '9999' }));

  const blank = buildConnectionPayload({ ...base, apiKey: '   ' }, 'update');
  assert.equal(blank.ok, true);
  if (blank.ok) {
    assert.equal('apiKey' in blank.payload, false);
  }

  const next = buildConnectionPayload({ ...base, apiKey: ' next-key ' }, 'update');
  assert.equal(next.ok, true);
  if (next.ok) {
    assert.equal(next.payload.apiKey, 'next-key');
  }

  const removed = buildConnectionPayload(
    { ...base, removeKey: true, apiKey: 'ignored-key' },
    'update',
  );
  assert.equal(removed.ok, true);
  if (removed.ok) {
    assert.equal(removed.payload.apiKey, null);
  }
});

test('demo drafts normalize baseUrl to demo://local', () => {
  const demo: ConnectionDraft = {
    name: 'Demo',
    adapter: 'demo',
    baseUrl: '',
    apiKey: '',
    removeKey: false,
    headers: [],
    enabled: true,
    routingPriority: 100,
    concurrency: 1,
  };
  const blank = buildConnectionPayload(demo, 'create');
  assert.equal(blank.ok, true);
  if (blank.ok) {
    assert.equal(blank.payload.baseUrl, 'demo://local');
  }
  const local = buildConnectionPayload({ ...demo, baseUrl: 'demo://local/' }, 'update');
  assert.equal(local.ok, true);
  if (local.ok) {
    assert.equal(local.payload.baseUrl, 'demo://local');
  }
  const bad = buildConnectionPayload({ ...demo, baseUrl: 'http://example.com/v1' }, 'create');
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.match(bad.errors.baseUrl ?? '', /demo:\/\/local/);
  }
});

test('base URL validation rejects unsafe or non-http URLs', () => {
  const base = draftFromTemplate('custom');
  const badUrls = [
    '',
    '   ',
    'not a url',
    'ftp://example.com/v1',
    'http://user:pass@example.com/v1',
    'http://user@example.com/v1',
    'http://example.com/v1?key=1',
    'http://example.com/v1#frag',
    'http://example.com/v 1',
    'demo://local',
    'javascript:alert(1)',
  ];
  for (const baseUrl of badUrls) {
    const result = buildConnectionPayload({ ...base, name: 'Valid', baseUrl }, 'create');
    assert.equal(result.ok, false, baseUrl);
    if (!result.ok) {
      assert.ok(result.errors.baseUrl, `expected baseUrl error for ${JSON.stringify(baseUrl)}`);
    }
  }

  const local = buildConnectionPayload(
    { ...base, name: 'Local', baseUrl: 'http://127.0.0.1:8080/v1/' },
    'create',
  );
  assert.equal(local.ok, true);
  if (local.ok) {
    assert.equal(local.payload.baseUrl, 'http://127.0.0.1:8080/v1');
  }
});

test('name, concurrency, and routing priority validation is field-specific', () => {
  const base = draftFromTemplate('custom');
  base.baseUrl = 'http://localhost:1234/v1';

  for (const name of ['', '   ', 'x'.repeat(81)]) {
    const result = buildConnectionPayload({ ...base, name }, 'create');
    assert.equal(result.ok, false, JSON.stringify(name));
    if (!result.ok) {
      assert.ok(result.errors.name);
    }
  }
  const maxName = buildConnectionPayload({ ...base, name: 'x'.repeat(80) }, 'create');
  assert.equal(maxName.ok, true);

  for (const concurrency of [0, 5, 1.5, Number.NaN]) {
    const result = buildConnectionPayload({ ...base, name: 'Valid', concurrency }, 'create');
    assert.equal(result.ok, false, String(concurrency));
    if (!result.ok) {
      assert.ok(result.errors.concurrency);
    }
  }
  for (const routingPriority of [-1, 10000, 2.5, Number.NaN]) {
    const result = buildConnectionPayload(
      { ...base, name: 'Valid', routingPriority },
      'create',
    );
    assert.equal(result.ok, false, String(routingPriority));
    if (!result.ok) {
      assert.ok(result.errors.routingPriority);
    }
  }
  const edge = buildConnectionPayload(
    { ...base, name: 'Valid', concurrency: 4, routingPriority: 9999 },
    'create',
  );
  assert.equal(edge.ok, true);
});

test('header validation mirrors server rules and keeps row-level errors', () => {
  const base = draftFromTemplate('custom');
  base.baseUrl = 'http://localhost:1234/v1';
  base.name = 'Headers';

  const crlf = buildConnectionPayload(
    { ...base, headers: [{ key: 'X-Test', value: 'a\nb' }] },
    'create',
  );
  assert.equal(crlf.ok, false);
  if (!crlf.ok) {
    assert.ok(crlf.errors['headers.0.value']);
  }

  for (const forbidden of [
    'Authorization',
    'host',
    'Content-Length',
    'Transfer-Encoding',
    'Connection',
    'Upgrade',
  ]) {
    const result = buildConnectionPayload(
      { ...base, headers: [{ key: forbidden, value: 'x' }] },
      'create',
    );
    assert.equal(result.ok, false, forbidden);
    if (!result.ok) {
      assert.ok(result.errors['headers.0.key'], forbidden);
    }
  }

  const badNames = ['Bad Name', 'X:Y', '', 'X-Ünicode', '()'];
  for (const key of badNames) {
    const result = buildConnectionPayload(
      { ...base, headers: [{ key, value: 'value' }] },
      'create',
    );
    assert.equal(result.ok, false, key);
    if (!result.ok) {
      assert.ok(result.errors['headers.0.key'], key);
    }
  }

  const rows = Array.from({ length: 21 }, (_, index) => ({
    key: `X-H${index}`,
    value: '1',
  }));
  const tooMany = buildConnectionPayload({ ...base, headers: rows }, 'create');
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) {
    assert.ok(tooMany.errors.headers);
  }

  const duplicates = buildConnectionPayload(
    {
      ...base,
      headers: [
        { key: 'X-Test', value: '1' },
        { key: 'x-test', value: '2' },
      ],
    },
    'create',
  );
  assert.equal(duplicates.ok, false);
  if (!duplicates.ok) {
    assert.ok(duplicates.errors['headers.1.key']);
  }

  // Blank rows are ignored, so 20 real headers plus blank rows are still valid.
  const valid = buildConnectionPayload(
    {
      ...base,
      headers: [
        ...Array.from({ length: 20 }, (_, index) => ({
          key: `X-H${index}`,
          value: String(index),
        })),
        { key: '', value: '' },
        { key: '   ', value: '' },
      ],
    },
    'create',
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(Object.keys(valid.payload.headers as Record<string, string>).length, 20);
  }
});

test('groupModelOptions filters connections, chat capability, compatibility, and favorites', () => {
  const alpha = connection({ id: 'con_alpha', name: 'Alpha', routingPriority: 1 });
  const disabled = connection({ id: 'con_off', name: 'Off', enabled: false });
  const demo = connection({ id: 'con_demo', name: 'Demo', adapter: 'demo', baseUrl: 'demo://local' });
  const empty = connection({ id: 'con_empty', name: 'Empty' });

  const chatRecord: ModelRecord = {
    connectionId: 'con_alpha',
    modelId: 'chat-1',
    descriptor: descriptor({ connectionId: 'con_alpha', modelId: 'chat-1', chat: { tools: true } }),
    overrides: null,
    discoveredSource: 'discovered',
  };
  const imageRecordItem: ModelRecord = {
    connectionId: 'con_alpha',
    modelId: 'image-1',
    descriptor: descriptor({
      connectionId: 'con_alpha',
      modelId: 'image-1',
      image: { generate: true },
      chat: { vision: true },
    }),
    overrides: null,
    discoveredSource: 'discovered',
  };
  const nonChat: ModelRecord = {
    connectionId: 'con_alpha',
    modelId: 'image-only',
    descriptor: descriptor({
      connectionId: 'con_alpha',
      modelId: 'image-only',
      image: { generate: true },
    }),
    overrides: null,
    discoveredSource: 'discovered',
  };
  const demoRecord: ModelRecord = {
    connectionId: 'con_demo',
    modelId: 'demo-image',
    descriptor: descriptor({
      connectionId: 'con_demo',
      modelId: 'demo-image',
      displayName: 'Demo Image',
      image: { generate: true },
    }),
    overrides: null,
    discoveredSource: 'discovered',
  };
  const modelsByConnection: Record<string, ModelRecord[]> = {
    con_alpha: [chatRecord, imageRecordItem, nonChat],
    con_off: [demoRecord],
    con_demo: [demoRecord],
    con_empty: [],
  };
  const connections = [alpha, disabled, demo, empty];

  const all = groupModelOptions(connections, modelsByConnection, {});
  assert.deepEqual(
    all.map((group) => group.connection.id),
    ['con_alpha', 'con_demo'],
  );
  assert.deepEqual(
    all[0]!.models.map((option) => option.record.modelId),
    ['chat-1', 'image-1', 'image-only'],
  );
  assert.equal(all[1]!.connection.adapter, 'demo');
  assert.equal(all[1]!.models[0]!.favorite, false);
  assert.equal(all[1]!.models[0]!.disabledReason, null);

  const chatOnly = groupModelOptions(connections, modelsByConnection, { chatOnly: true });
  assert.deepEqual(
    chatOnly.map((group) => group.connection.id),
    ['con_alpha'],
  );
  assert.deepEqual(
    chatOnly[0]!.models.map((option) => option.record.modelId),
    ['chat-1', 'image-1'],
  );

  const compatible = groupModelOptions(connections, modelsByConnection, {
    compatible: (item) =>
      item.modelId === 'image-1' ? 'Add a reference image to use this model.' : null,
    favorites: ['con_alpha::chat-1'],
  });
  assert.equal(compatible[0]!.models[0]!.favorite, true);
  assert.equal(compatible[0]!.models[1]!.favorite, false);
  assert.equal(compatible[0]!.models[1]!.disabledReason, 'Add a reference image to use this model.');
  assert.equal(compatible[0]!.models[2]!.disabledReason, null);

  const withDisabled = groupModelOptions(connections, modelsByConnection, {
    includeDisabled: true,
  });
  assert.deepEqual(
    withDisabled.map((group) => group.connection.id),
    ['con_alpha', 'con_off', 'con_demo'],
  );

  const withoutDemo = groupModelOptions(connections, modelsByConnection, {
    includeDemo: false,
  });
  assert.deepEqual(
    withoutDemo.map((group) => group.connection.id),
    ['con_alpha'],
  );
});

test('keyLabel masks saved keys and modelBadges/sourceLabel describe native capabilities', () => {
  assert.equal(keyLabel(false, null), 'No key saved');
  assert.equal(keyLabel(true, '1234'), 'Saved key •••• 1234');
  assert.equal(keyLabel(true, null), 'Saved key');

  const full = descriptor({
    chat: { vision: true, tools: true, streaming: false },
    image: {
      generate: true,
      edit: { references: { min: 1, max: 3 } },
      seed: true,
      negativePrompt: true,
    },
    video: {
      frameInputs: ['first_frame', 'last_frame'],
      referenceToVideo: true,
      maxReferenceImages: 2,
      generateAudio: true,
    },
  });
  assert.deepEqual(modelBadges(full), [
    'Chat · vision',
    'Chat · tools',
    'Image · generate',
    'Image · edit 1–3 refs',
    'Video · first/last frame',
    'Video · refs ≤2',
    'Seed',
    'Negative prompt',
    'Audio',
  ]);

  assert.deepEqual(
    modelBadges(
      descriptor({
        image: { generate: false, edit: { references: { min: 1, max: 1 } } },
        video: { frameInputs: ['first_frame'], referenceToVideo: false, maxReferenceImages: 3 },
      }),
    ),
    ['Image · edit 1 ref', 'Video · first frame'],
  );

  const discovered = record({}, { discoveredSource: 'discovered', overrides: null });
  const inferred = record({}, { discoveredSource: 'inferred', overrides: null });
  const manual = record(
    {},
    { discoveredSource: 'discovered', overrides: { image: { generate: true } } },
  );
  assert.equal(sourceLabel(discovered), 'Discovered');
  assert.equal(sourceLabel(inferred), 'Inferred');
  assert.equal(sourceLabel(manual), 'Manual override');
});

test('override drafts start clean, prefill effective values, and emit no overrides', () => {
  const draft = overrideDraftFromRecord(imageRecord);
  assert.equal(draft.chat.enabled, false);
  assert.equal(draft.chat.dirty, false);
  assert.equal(draft.chat.vision, false);
  assert.equal(draft.chat.tools, false);
  assert.equal(draft.chat.streaming, false);
  assert.equal(draft.image.enabled, false);
  assert.equal(draft.image.dirty, false);
  assert.equal(draft.image.generate, true);
  assert.equal(draft.image.editEnabled, true);
  assert.equal(draft.image.editMin, '1');
  assert.equal(draft.image.editMax, '3');
  assert.equal(draft.image.mask, true);
  assert.equal(draft.image.strength, true);
  assert.equal(draft.image.maxN, '4');
  assert.equal(draft.image.aspectRatios, '16:9, 4:5');
  assert.equal(draft.image.resolutions, '1K, 2K');
  assert.equal(draft.image.sizes, '1024x1024');
  assert.equal(draft.image.quality, 'standard');
  assert.equal(draft.image.outputFormats, 'png');
  assert.equal(draft.image.seed, true);
  assert.equal(draft.image.negativePrompt, true);
  assert.equal(draft.video.enabled, false);
  assert.equal(draft.video.textToVideo, false);
  assert.equal(draft.video.dirty, false);
  assert.equal(draft.pricing.enabled, false);
  assert.deepEqual(draft.pricing.imageByResolution, []);
  assert.deepEqual(draft.pricing.videoPerSecond, []);

  const initial = buildOverridePayload(draft, imageRecord);
  assert.deepEqual(initial, { ok: true, overrides: null });

  const marked = overrideDraftFromRecord(
    record({}, { overrides: { chat: { vision: true } } }),
  );
  assert.equal(marked.chat.enabled, true);
  assert.equal(marked.chat.dirty, false);
  // Only dirty sections are emitted, so a modal reopened with no edits is clean.
  assert.deepEqual(buildOverridePayload(marked, record({})), { ok: true, overrides: null });
  assert.equal(resetOverrideDraft(marked).chat.dirty, false);
});

test('missing override sections use safe defaults and emit complete objects', () => {
  const chatOnly = record({
    chat: { vision: true, tools: false },
  });
  const draft = overrideDraftFromRecord(chatOnly);
  assert.equal(draft.image.generate, true);
  assert.equal(draft.image.editEnabled, true);
  assert.equal(draft.image.editMin, '1');
  assert.equal(draft.image.editMax, '1');
  assert.equal(draft.image.maxN, '1');
  assert.equal(draft.image.aspectRatios, '');
  assert.equal(draft.image.seed, false);
  assert.equal(draft.image.negativePrompt, false);
  assert.equal(draft.video.textToVideo, false);
  assert.equal(draft.video.imageToVideo, false);
  assert.equal(draft.video.referenceToVideo, false);
  assert.deepEqual(draft.video.tasks, { generate: true, edit: false, extend: false });
  assert.deepEqual(draft.video.frameInputs, { first_frame: false, last_frame: false });
  assert.equal(draft.video.durationsSec, '');
  assert.equal(draft.video.aspectRatios, '');
  assert.equal(draft.video.resolutions, '');
  assert.equal(draft.video.maxReferenceImages, '0');

  const switched: OverrideDraft = {
    chat: { ...draft.chat, enabled: true, dirty: true },
    image: { ...draft.image, enabled: true, dirty: true },
    video: { ...draft.video, enabled: true, dirty: true },
    pricing: { ...draft.pricing, enabled: true, dirty: true },
  };
  const built = buildOverridePayload(switched, chatOnly);
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(built.overrides, {
    chat: { vision: true, tools: false, streaming: false },
    image: {
      generate: true,
      edit: { references: { min: 1, max: 1 }, mask: false, strength: false },
      maxN: 1,
      aspectRatios: [],
      resolutions: [],
      sizes: [],
      quality: [],
      outputFormats: [],
      seed: false,
      negativePrompt: false,
    },
    video: {
      textToVideo: false,
      imageToVideo: false,
      referenceToVideo: false,
      frameInputs: [],
      maxReferenceImages: 0,
      maxReferenceVideos: 0,
      referenceAudio: false,
      tasks: ['generate'],
      durationsSec: [],
      aspectRatios: [],
      resolutions: [],
      generateAudio: false,
      seed: false,
    },
    pricing: {},
  });
});

test('editing only one image field emits just the complete image section', () => {
  const draft = overrideDraftFromRecord(imageRecord);
  const edited: OverrideDraft = {
    ...draft,
    image: { ...draft.image, generate: false, enabled: true, dirty: true },
  };
  const built = buildOverridePayload(edited, imageRecord);
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(Object.keys(built.overrides ?? {}), ['image']);
  assert.deepEqual(built.overrides?.image, {
    generate: false,
    edit: {
      references: { min: 1, max: 3 },
      mask: true,
      strength: true,
    },
    maxN: 4,
    aspectRatios: ['16:9', '4:5'],
    resolutions: ['1K', '2K'],
    sizes: ['1024x1024'],
    quality: ['standard'],
    outputFormats: ['png'],
    seed: true,
    negativePrompt: true,
  });
  assert.equal('chat' in (built.overrides ?? {}), false);
  assert.equal('video' in (built.overrides ?? {}), false);
  assert.equal('pricing' in (built.overrides ?? {}), false);
});

test('override validation catches bad integers, ranges, prices, lists, and empty combo', () => {
  const draft = overrideDraftFromRecord(imageRecord);

  const minMax = buildOverridePayload(
    {
      ...draft,
      image: { ...draft.image, editMin: '3', editMax: '2', enabled: true, dirty: true },
    },
    imageRecord,
  );
  assert.equal(minMax.ok, false);
  if (!minMax.ok) {
    assert.ok(minMax.errors.some((message) => /minimum/i.test(message) && /maximum/i.test(message)));
  }

  for (const maxN of ['0', '-1', '1.5', '', 'nope']) {
    const result = buildOverridePayload(
      { ...draft, image: { ...draft.image, maxN, enabled: true, dirty: true } },
      imageRecord,
    );
    assert.equal(result.ok, false, `maxN=${JSON.stringify(maxN)}`);
  }

  const negativeEdit = buildOverridePayload(
    {
      ...draft,
      image: { ...draft.image, editMin: '-1', enabled: true, dirty: true },
    },
    imageRecord,
  );
  assert.equal(negativeEdit.ok, false);

  const negativePrice = buildOverridePayload(
    {
      ...draft,
      pricing: { ...draft.pricing, imagePerImageUsd: '-0.01', enabled: true, dirty: true },
    },
    imageRecord,
  );
  assert.equal(negativePrice.ok, false);
  if (!negativePrice.ok) {
    assert.ok(negativePrice.errors.some((message) => /non-negative/i.test(message)));
  }

  for (const durationsSec of ['4, abc', '0', '-2', '1.2.3']) {
    const result = buildOverridePayload(
      {
        ...draft,
        video: { ...draft.video, durationsSec, enabled: true, dirty: true },
      },
      imageRecord,
    );
    assert.equal(result.ok, false, `durations=${JSON.stringify(durationsSec)}`);
  }

  const badVideoNums = buildOverridePayload(
    {
      ...draft,
      video: {
        ...draft.video,
        maxReferenceImages: '-1',
        maxReferenceVideos: '2.5',
        enabled: true,
        dirty: true,
      },
    },
    imageRecord,
  );
  assert.equal(badVideoNums.ok, false);

  const badPricingRow = buildOverridePayload(
    {
      ...draft,
      pricing: {
        ...draft.pricing,
        videoPerSecond: [{ resolutions: '1K', audio: false, usdPerSecond: '' }],
        enabled: true,
        dirty: true,
      },
    },
    imageRecord,
  );
  assert.equal(badPricingRow.ok, false);
});

test('override payload parses lists, sorts durations, and maps complete pricing', () => {
  const draft = overrideDraftFromRecord(
    record({
      video: {
        frameInputs: ['last_frame'],
        maxReferenceImages: 2,
        tasks: ['generate', 'edit'],
        durationsSec: [8, 4],
        aspectRatios: ['16:9'],
        resolutions: ['1K'],
      },
    }),
  );
  const edited: OverrideDraft = {
    ...draft,
    video: {
      ...draft.video,
      enabled: true,
      dirty: true,
      durationsSec: ' 8, 4, 8, 2.5 ',
      aspectRatios: '16:9, 1:1, 16:9',
      resolutions: '1K, 2K',
      frameInputs: { first_frame: true, last_frame: true },
      tasks: { generate: true, edit: false, extend: true },
      maxReferenceImages: '2',
      maxReferenceVideos: '1',
      referenceAudio: true,
    },
    pricing: {
      ...draft.pricing,
      enabled: true,
      dirty: true,
      imagePerImageUsd: '0.04',
      imagePerMegapixelUsd: '0',
      imageByResolution: [
        { resolution: '1K', usd: '0.02' },
        { resolution: '2K', usd: '0.06' },
        { resolution: '', usd: '' },
      ],
      videoPerSecond: [
        { resolutions: '1K, 2K', audio: true, usdPerSecond: '0.12' },
        { resolutions: '', audio: false, usdPerSecond: '0.05' },
        { resolutions: '', audio: false, usdPerSecond: '' },
      ],
      chatInputPerMTokUsd: '0.15',
      chatOutputPerMTokUsd: '0.6',
    },
  };
  const built = buildOverridePayload(edited, imageRecord);
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(Object.keys(built.overrides ?? {}), ['video', 'pricing']);
  const video = built.overrides?.video;
  assert.deepEqual(video, {
    textToVideo: false,
    imageToVideo: false,
    referenceToVideo: false,
    frameInputs: ['first_frame', 'last_frame'],
    maxReferenceImages: 2,
    maxReferenceVideos: 1,
    referenceAudio: true,
    tasks: ['generate', 'extend'],
    durationsSec: [2.5, 4, 8],
    aspectRatios: ['16:9', '1:1'],
    resolutions: ['1K', '2K'],
    generateAudio: false,
    seed: false,
  });
  assert.deepEqual(built.overrides?.pricing, {
    image: {
      perImageUsd: 0.04,
      perMegapixelUsd: 0,
      byResolutionUsd: { '1K': 0.02, '2K': 0.06 },
    },
    video: {
      perSecond: [
        { resolutions: ['1K', '2K'], audio: true, usdPerSecond: 0.12 },
        { audio: false, usdPerSecond: 0.05 },
      ],
    },
    chat: { inputPerMTokUsd: 0.15, outputPerMTokUsd: 0.6 },
  });
});

test('resetOverrideDraft discards dirty edits and restores prefilled values', () => {
  const draft = overrideDraftFromRecord(imageRecord);
  const mutated: OverrideDraft = {
    ...draft,
    chat: { ...draft.chat, vision: true, enabled: true, dirty: true },
    image: { ...draft.image, generate: false, aspectRatios: '1:1', enabled: true, dirty: true },
    pricing: {
      ...draft.pricing,
      imagePerImageUsd: '1',
      imageByResolution: [{ resolution: '1K', usd: '0.1' }],
      enabled: true,
      dirty: true,
    },
  };
  assert.equal(buildOverridePayload(mutated, imageRecord).ok, true);
  const reset = resetOverrideDraft(imageRecord);
  assert.equal(reset.chat.dirty, false);
  assert.equal(reset.chat.vision, false);
  assert.equal(reset.image.dirty, false);
  assert.equal(reset.image.generate, true);
  assert.equal(reset.image.aspectRatios, '16:9, 4:5');
  assert.equal(reset.pricing.dirty, false);
  assert.equal(reset.pricing.imagePerImageUsd, '');
  assert.deepEqual(buildOverridePayload(reset, imageRecord), { ok: true, overrides: null });
});

test('pricing prefill reads existing pricing sections and base URL trimming keeps paths', () => {
  const priced = record({
    pricing: {
      image: { perImageUsd: 0.03, byResolutionUsd: { '2K': 0.08 } },
      video: {
        perSecond: [{ resolutions: ['1K'], audio: true, usdPerSecond: 0.2 }],
      },
      chat: { inputPerMTokUsd: 0.1, outputPerMTokUsd: 0.4 },
    },
  });
  const draft = overrideDraftFromRecord(priced);
  assert.equal(draft.pricing.imagePerImageUsd, '0.03');
  assert.equal(draft.pricing.imagePerMegapixelUsd, '');
  assert.deepEqual(draft.pricing.imageByResolution, [{ resolution: '2K', usd: '0.08' }]);
  assert.deepEqual(draft.pricing.videoPerSecond, [
    { resolutions: '1K', audio: true, usdPerSecond: '0.2' },
  ]);
  assert.equal(draft.pricing.chatInputPerMTokUsd, '0.1');
  assert.equal(draft.pricing.chatOutputPerMTokUsd, '0.4');

  // Round-trip unchanged pricing as a dirty section without needing edits.
  const built = buildOverridePayload(
    { ...draft, pricing: { ...draft.pricing, enabled: true, dirty: true } },
    priced,
  );
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.deepEqual(built.overrides?.pricing, {
      image: { perImageUsd: 0.03, byResolutionUsd: { '2K': 0.08 } },
      video: {
        perSecond: [{ resolutions: ['1K'], audio: true, usdPerSecond: 0.2 }],
      },
      chat: { inputPerMTokUsd: 0.1, outputPerMTokUsd: 0.4 },
    });
  }

  const base = draftFromTemplate('custom');
  base.name = 'Path';
  base.baseUrl = 'https://example.com/openai/v1/';
  const kept = buildConnectionPayload(base, 'create');
  assert.equal(kept.ok, true);
  if (kept.ok) {
    assert.equal(kept.payload.baseUrl, 'https://example.com/openai/v1');
  }
});

test('groupModelOptions filters by picker kind and keeps favorites only on matching models', () => {
  const alpha = connection({ id: 'con_alpha', name: 'Alpha' });
  const textOnly = connection({ id: 'con_text', name: 'Text only' });
  const modelsByConnection: Record<string, ModelRecord[]> = {
    con_alpha: [
      record(
        { connectionId: 'con_alpha', modelId: 'chat-1', chat: { tools: true } },
        { connectionId: 'con_alpha', modelId: 'chat-1' },
      ),
      record(
        { connectionId: 'con_alpha', modelId: 'image-1', image: { generate: true } },
        { connectionId: 'con_alpha', modelId: 'image-1' },
      ),
      record(
        { connectionId: 'con_alpha', modelId: 'video-1', video: { textToVideo: true } },
        { connectionId: 'con_alpha', modelId: 'video-1' },
      ),
    ],
    con_text: [
      record(
        { connectionId: 'con_text', modelId: 'chat-2', chat: {} },
        { connectionId: 'con_text', modelId: 'chat-2' },
      ),
    ],
  };

  const images = groupModelOptions([alpha, textOnly], modelsByConnection, {
    kind: 'image',
    favorites: ['con_alpha::image-1', 'con_alpha::chat-1'],
  });
  assert.deepEqual(images.map((group) => group.connection.id), ['con_alpha']);
  assert.deepEqual(images[0]!.models.map((option) => option.record.modelId), ['image-1']);
  assert.equal(images[0]!.models[0]!.favorite, true);

  const videos = groupModelOptions([alpha, textOnly], modelsByConnection, { kind: 'video' });
  assert.deepEqual(videos.map((group) => group.connection.id), ['con_alpha']);
  assert.deepEqual(videos[0]!.models.map((option) => option.record.modelId), ['video-1']);

  const chat = groupModelOptions([alpha, textOnly], modelsByConnection, { chatOnly: true });
  assert.deepEqual(chat.map((group) => group.connection.id), ['con_alpha', 'con_text']);
  assert.deepEqual(chat[0]!.models.map((option) => option.record.modelId), ['chat-1']);
});
