import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyOverrides,
  assertIntentShape,
  deepMergeOverrides,
  isLocalBaseUrl,
  openAiImageSize,
  validateIntent,
} from '../../shared/capabilities.ts';
import type { ModelDescriptor } from '../../shared/types.ts';

function descriptor(partial: Partial<ModelDescriptor>): ModelDescriptor {
  return {
    connectionId: 'con_1',
    modelId: 'model-1',
    displayName: 'Test Model',
    source: 'discovered',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  };
}

const imageBase = (image: ModelDescriptor['image'], pricing?: ModelDescriptor['pricing']) =>
  descriptor({ image, pricing });

const videoBase = (video: ModelDescriptor['video'], pricing?: ModelDescriptor['pricing']) =>
  descriptor({ video, pricing });

test('validateIntent defaults image n to 1', () => {
  const result = validateIntent(
    { kind: 'image', prompt: 'a test', target: { mode: 'auto' } },
    imageBase({ generate: true, aspectRatios: ['16:9'] }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.normalized.kind, 'image');
  assert.equal(result.normalized.output.n, 1);
});

test('validateIntent rejects empty, whitespace-only, and >8000 char prompts', () => {
  const d = imageBase({ generate: true });
  for (const prompt of ['', '   ', 'a'.repeat(8001)]) {
    const result = validateIntent({ kind: 'image', prompt, target: { mode: 'auto' } }, d);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'invalid_request');
  }
});

test('validateIntent rejects non-object inputs and bad shapes', () => {
  const d = imageBase({ generate: true });
  for (const bad of [null, undefined, 42, 'x', []]) {
    const result = validateIntent(bad as never, d);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'invalid_request');
  }
  const badKind = validateIntent({ kind: 'audio', prompt: 'x', target: { mode: 'auto' } }, d);
  assert.equal(badKind.ok, false);
  if (!badKind.ok) assert.equal(badKind.error.code, 'invalid_request');
});

test('validateIntent rejects n exceeding maxN with supported details', () => {
  const result = validateIntent(
    { kind: 'image', prompt: 'test', output: { n: 3 }, target: { mode: 'auto' } },
    imageBase({ generate: true, maxN: 2 }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, 'unsupported_value');
    assert.ok(result.error.details && 'supported' in (result.error.details as object));
  }
});

test('validateIntent rejects unsupported aspect ratio and resolution', () => {
  const d = imageBase({ generate: true, aspectRatios: ['1:1', '16:9'], resolutions: ['1K'] });
  const aspect = validateIntent(
    { kind: 'image', prompt: 'test', output: { aspectRatio: '4:3' }, target: { mode: 'auto' } },
    d,
  );
  assert.equal(aspect.ok, false);
  if (!aspect.ok) {
    assert.equal(aspect.error.code, 'unsupported_value');
    assert.deepEqual((aspect.error.details as { supported: unknown }).supported, ['1:1', '16:9']);
  }
  const res = validateIntent(
    { kind: 'image', prompt: 'test', output: { resolution: '4K' }, target: { mode: 'auto' } },
    d,
  );
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.error.code, 'unsupported_value');
});

test('validateIntent rejects unsupported quality and outputFormat', () => {
  const d = imageBase({ generate: true, quality: ['standard', 'high'], outputFormats: ['png'] });
  const quality = validateIntent(
    { kind: 'image', prompt: 'test', output: { quality: 'low' }, target: { mode: 'auto' } },
    d,
  );
  assert.equal(quality.ok, false);
  if (!quality.ok) assert.equal(quality.error.code, 'unsupported_value');
  const format = validateIntent(
    { kind: 'image', prompt: 'test', output: { outputFormat: 'jpeg' }, target: { mode: 'auto' } },
    d,
  );
  assert.equal(format.ok, false);
  if (!format.ok) assert.equal(format.error.code, 'unsupported_value');
});

test('validateIntent rejects unsupported seed and generateAudio', () => {
  const noSeed = imageBase({ generate: true, seed: false });
  const seed = validateIntent(
    { kind: 'image', prompt: 'test', output: { seed: 7 }, target: { mode: 'auto' } },
    noSeed,
  );
  assert.equal(seed.ok, false);
  if (!seed.ok) assert.equal(seed.error.code, 'unsupported_value');

  const audio = validateIntent(
    { kind: 'image', prompt: 'test', output: { generateAudio: true }, target: { mode: 'auto' } },
    imageBase({ generate: true }),
  );
  assert.equal(audio.ok, false);
  if (!audio.ok) assert.equal(audio.error.code, 'unsupported_value');

  const vid = validateIntent(
    { kind: 'video', prompt: 'test', output: { generateAudio: true }, target: { mode: 'auto' } },
    videoBase({ textToVideo: true, generateAudio: false }),
  );
  assert.equal(vid.ok, false);
  if (!vid.ok) assert.equal(vid.error.code, 'unsupported_value');
});

test('image with refs on model without image.edit → missing_capability', () => {
  const result = validateIntent(
    { kind: 'image', prompt: 'test', inputs: [{ assetId: 'ast_1', role: 'reference' }], target: { mode: 'auto' } },
    imageBase({ generate: true }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'missing_capability');
});

test('image refs fewer than min or more than max → unsupported_value', () => {
  const d = imageBase({ generate: true, edit: { references: { min: 2, max: 3 } } });
  const few = validateIntent(
    { kind: 'image', prompt: 'test', inputs: [{ assetId: 'ast_1', role: 'reference' }], target: { mode: 'auto' } },
    d,
  );
  assert.equal(few.ok, false);
  if (!few.ok) assert.equal(few.error.code, 'unsupported_value');

  const many = validateIntent(
    {
      kind: 'image',
      prompt: 'test',
      inputs: [
        { assetId: 'ast_1', role: 'reference' },
        { assetId: 'ast_2', role: 'reference' },
        { assetId: 'ast_3', role: 'reference' },
        { assetId: 'ast_4', role: 'reference' },
      ],
      target: { mode: 'auto' },
    },
    d,
  );
  assert.equal(many.ok, false);
  if (!many.ok) assert.equal(many.error.code, 'unsupported_value');
});

test('image model generate:false, edit.min=1 with no inputs → missing_capability', () => {
  const result = validateIntent(
    { kind: 'image', prompt: 'test', target: { mode: 'auto' } },
    imageBase({ generate: false, edit: { references: { min: 1, max: 1 } } }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'missing_capability');
});

test('edit-only image model accepts a reference input', () => {
  const result = validateIntent(
    { kind: 'image', prompt: 'test', inputs: [{ assetId: 'ast_1', role: 'reference' }], target: { mode: 'auto' } },
    imageBase({ generate: false, edit: { references: { min: 1, max: 4 } } }),
  );
  assert.equal(result.ok, true);
});

test('video frame role not in frameInputs → unsupported_value', () => {
  const result = validateIntent(
    { kind: 'video', prompt: 'test', inputs: [{ assetId: 'ast_1', role: 'first_frame' }], target: { mode: 'auto' } },
    videoBase({ textToVideo: true, imageToVideo: true, frameInputs: ['last_frame'] }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'unsupported_value');
});

test('mixing frames and references → invalid_request', () => {
  const result = validateIntent(
    {
      kind: 'video',
      prompt: 'test',
      inputs: [
        { assetId: 'ast_1', role: 'reference' },
        { assetId: 'ast_2', role: 'first_frame' },
      ],
      target: { mode: 'auto' },
    },
    videoBase({ textToVideo: true, imageToVideo: true, referenceToVideo: true, frameInputs: ['first_frame'], maxReferenceImages: 2 }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'invalid_request');
});

test('two first_frame inputs → unsupported_value', () => {
  const result = validateIntent(
    {
      kind: 'video',
      prompt: 'test',
      inputs: [
        { assetId: 'ast_1', role: 'first_frame' },
        { assetId: 'ast_2', role: 'first_frame' },
      ],
      target: { mode: 'auto' },
    },
    videoBase({ textToVideo: true, imageToVideo: true, frameInputs: ['first_frame', 'last_frame'] }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'unsupported_value');
});

test('duplicate input asset ids → invalid_request', () => {
  const result = validateIntent(
    {
      kind: 'image',
      prompt: 'test',
      inputs: [
        { assetId: 'ast_1', role: 'reference' },
        { assetId: 'ast_1', role: 'reference' },
      ],
      target: { mode: 'auto' },
    },
    imageBase({ generate: true, edit: { references: { min: 1, max: 3 } } }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'invalid_request');
});

test('valid video text, frame, and reference intents pass', () => {
  const d = videoBase({
    textToVideo: true,
    imageToVideo: true,
    referenceToVideo: true,
    frameInputs: ['first_frame', 'last_frame'],
    maxReferenceImages: 2,
    durationsSec: [4, 8],
    resolutions: ['720p', '1080p'],
    aspectRatios: ['16:9'],
    generateAudio: true,
    seed: true,
  });
  const text = validateIntent(
    { kind: 'video', prompt: 'test', output: { durationSec: 8, resolution: '1080p', aspectRatio: '16:9', generateAudio: true, seed: 0 }, target: { mode: 'auto' } },
    d,
  );
  assert.equal(text.ok, true);
  const frame = validateIntent(
    {
      kind: 'video',
      prompt: 'test',
      inputs: [
        { assetId: 'ast_1', role: 'first_frame' },
        { assetId: 'ast_2', role: 'last_frame' },
      ],
      target: { mode: 'auto' },
    },
    d,
  );
  assert.equal(frame.ok, true);
  const ref = validateIntent(
    {
      kind: 'video',
      prompt: 'test',
      inputs: [
        { assetId: 'ast_1', role: 'reference' },
        { assetId: 'ast_2', role: 'reference' },
      ],
      target: { mode: 'auto' },
    },
    d,
  );
  assert.equal(ref.ok, true);
});

test('video rejects unsupported duration', () => {
  const result = validateIntent(
    { kind: 'video', prompt: 'test', output: { durationSec: 10 }, target: { mode: 'auto' } },
    videoBase({ textToVideo: true, durationsSec: [4, 6, 8] }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, 'unsupported_value');
    assert.deepEqual((result.error.details as { supported: unknown }).supported, [4, 6, 8]);
  }
});

test('applyOverrides replaces sections, keeps untouched ones, and stamps manual', () => {
  const base = descriptor({
    source: 'discovered',
    chat: { vision: true },
    image: { generate: true, aspectRatios: ['1:1'] },
  });
  const result = applyOverrides(base, { image: { generate: false, aspectRatios: [] } });
  assert.equal(result.image?.generate, false);
  assert.deepEqual(result.image?.aspectRatios, []);
  assert.equal(result.source, 'manual');
  assert.deepEqual(result.chat, { vision: true });
  // base is not mutated
  assert.equal(base.source, 'discovered');
  assert.equal(base.image?.generate, true);
});

test('applyOverrides(base, null) returns base unchanged', () => {
  const base = descriptor({ image: { generate: true } });
  assert.equal(applyOverrides(base, null), base);
  assert.equal(applyOverrides(base, undefined), base);
});

test('deepMergeOverrides keeps sections not in patch', () => {
  const existing = {
    image: { generate: true, aspectRatios: ['16:9'] },
    video: { textToVideo: true },
  };
  const result = deepMergeOverrides(existing, { image: { generate: false } });
  assert.equal(result.image?.generate, false);
  assert.deepEqual(result.image?.aspectRatios, ['16:9']);
  assert.deepEqual(result.video, { textToVideo: true });
  // arrays are replaced, not merged
  const replaced = deepMergeOverrides(existing, { image: { aspectRatios: [] } });
  assert.deepEqual(replaced.image?.aspectRatios, []);
});

test('openAiImageSize maps tiers and aspect ratios', () => {
  assert.equal(openAiImageSize('16:9', '1K'), '1536x864');
  assert.equal(openAiImageSize('9:16', '1K'), '864x1536');
  assert.equal(openAiImageSize('1:1', '2K'), '2048x2048');
  assert.equal(openAiImageSize(undefined, '1K'), '1024x1024');
  assert.equal(openAiImageSize('1:1', undefined), '1024x1024');
  assert.equal(openAiImageSize('not-a-ratio', '1K'), '1024x1024');
});

test('Unicode and emoji prompts pass through unchanged', () => {
  const prompt = 'Étude 写真 🎬\nsecond line';
  const result = validateIntent(
    { kind: 'image', prompt, target: { mode: 'auto' } },
    imageBase({ generate: true }),
  );
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.normalized.prompt, prompt);
});

test('isLocalBaseUrl recognizes loopback, LAN, and public URLs', () => {
  assert.equal(isLocalBaseUrl('http://127.0.0.1:1234/v1'), true);
  assert.equal(isLocalBaseUrl('http://localhost:11434/v1'), true);
  assert.equal(isLocalBaseUrl('http://192.168.1.20:8000/v1'), true);
  assert.equal(isLocalBaseUrl('http://10.0.0.5:8000'), true);
  assert.equal(isLocalBaseUrl('http://172.16.0.2:8000'), true);
  assert.equal(isLocalBaseUrl('https://openrouter.ai/api/v1'), false);
  assert.equal(isLocalBaseUrl('http://[::1]:8080/v1'), true);
});

test('assertIntentShape throws ApiError on malformed intents', () => {
  assert.throws(() => assertIntentShape(null), (err: any) => err.code === 'invalid_request');
  assert.throws(() => assertIntentShape({ kind: 'audio', prompt: 'x' }), (err: any) => err.code === 'invalid_request');
  assert.throws(() => assertIntentShape({ kind: 'image', prompt: 42 }), (err: any) => err.code === 'invalid_request');
  assert.doesNotThrow(() => assertIntentShape({ kind: 'image', prompt: 'x', target: { mode: 'auto' } }));
});

test('validateIntent normalizes characterId and omits a blank one', () => {
  const d = imageBase({ generate: true });
  const trimmed = validateIntent(
    { kind: 'image', prompt: 'a test', characterId: '  char_1  ', target: { mode: 'auto' } },
    d,
  );
  assert.equal(trimmed.ok, true);
  if (trimmed.ok) assert.equal(trimmed.normalized.characterId, 'char_1');

  for (const characterId of ['', '   ', undefined]) {
    const omitted = validateIntent(
      { kind: 'image', prompt: 'a test', characterId, target: { mode: 'auto' } },
      d,
    );
    assert.equal(omitted.ok, true);
    if (omitted.ok) assert.equal('characterId' in omitted.normalized, false);
  }

  for (const characterId of [42, null, {}, ['char_1']]) {
    const bad = validateIntent(
      { kind: 'image', prompt: 'a test', characterId, target: { mode: 'auto' } },
      d,
    );
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.error.code, 'invalid_request');
  }
});

test('assertIntentShape rejects a non-string characterId', () => {
  assert.doesNotThrow(() =>
    assertIntentShape({ kind: 'image', prompt: 'a test', characterId: 'char_1' }),
  );
  assert.doesNotThrow(() => assertIntentShape({ kind: 'image', prompt: 'a test' }));
  for (const characterId of [42, null, {}]) {
    assert.throws(
      () => assertIntentShape({ kind: 'image', prompt: 'a test', characterId }),
      /characterId must be a string/i,
    );
  }
});
