import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  Character,
  GenerationIntent,
  ModelDescriptor,
} from '../../shared/types.ts';
import type { CompileInputEntry } from '../../server/compiler/compile.ts';
import {
  CHARACTER_REASONS,
  applyCharacter,
  minReferencesReason,
} from '../../server/compiler/characters.ts';

const NOW = '2026-06-01T12:00:00.000Z';

function descriptor(
  partial: Partial<ModelDescriptor>,
): ModelDescriptor {
  return {
    connectionId: 'con_1',
    modelId: 'model-1',
    displayName: 'Test Model',
    source: 'discovered',
    updatedAt: NOW,
    ...partial,
  };
}

function mira(overrides: Partial<Character> = {}): Character {
  return {
    id: 'char_mira',
    name: 'Mira',
    description: '29, tall, dark hair!',
    referenceAssetIds: ['a', 'b', 'c'],
    references: [],
    defaultLookId: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function entry(
  assetId: string,
  role: CompileInputEntry['role'] = 'reference',
  extra: Partial<CompileInputEntry> = {},
): CompileInputEntry {
  return {
    assetId,
    role,
    kind: 'image',
    mime: 'image/png',
    ext: 'png',
    ...extra,
  };
}

const imageEdit = (min: number, max: number) =>
  descriptor({ image: { generate: true, edit: { references: { min, max } } } });

const videoRefs = () =>
  descriptor({
    video: {
      textToVideo: true,
      referenceToVideo: true,
      maxReferenceImages: 2,
    },
  });

const textOnly = () => descriptor({ image: { generate: true } });

const imageIntent = (extra: Partial<GenerationIntent> = {}): GenerationIntent => ({
  kind: 'image',
  prompt: 'A portrait',
  output: { n: 1 },
  target: { mode: 'auto' },
  ...extra,
});

const videoIntent = (extra: Partial<GenerationIntent> = {}): GenerationIntent => ({
  kind: 'video',
  prompt: 'A walk',
  output: {},
  target: { mode: 'auto' },
  ...extra,
});

test('image with empty explicit inputs uses references mode, capped to capacity', () => {
  const result = applyCharacter({
    character: mira(),
    descriptor: imageEdit(1, 2),
    intent: imageIntent(),
    explicitInputs: [],
    availableInputs: [entry('a'), entry('b'), entry('c')],
  });
  assert.deepEqual(result.context, {
    id: 'char_mira',
    name: 'Mira',
    description: '29, tall, dark hair!',
    mode: 'references',
    referenceCount: 2,
    totalReferences: 3,
    capacity: 2,
    promptReason: null,
  });
  assert.deepEqual(result.extraInputs, [entry('a'), entry('b')]);
  assert.equal(result.extraInputs.every((i) => i.role === 'reference'), true);
});

test('explicit inputs already containing character references are not duplicated or called slots-in-use', () => {
  const twoAvailable = applyCharacter({
    character: mira({ referenceAssetIds: ['a', 'b'] }),
    descriptor: imageEdit(1, 2),
    intent: imageIntent({ inputs: [{ assetId: 'a', role: 'reference' }] }),
    explicitInputs: [entry('a')],
    availableInputs: [entry('a'), entry('b')],
  });
  assert.equal(twoAvailable.context.mode, 'references');
  assert.equal(twoAvailable.context.referenceCount, 2);
  assert.equal(twoAvailable.context.totalReferences, 2);
  assert.equal(twoAvailable.context.capacity, 2);
  assert.equal(twoAvailable.context.promptReason, null);
  assert.deepEqual(twoAvailable.extraInputs, [entry('b')]);

  const threeAvailable = applyCharacter({
    character: mira(),
    descriptor: imageEdit(1, 2),
    intent: imageIntent({ inputs: [{ assetId: 'a', role: 'reference' }] }),
    explicitInputs: [entry('a')],
    availableInputs: [entry('a'), entry('b'), entry('c')],
  });
  assert.equal(threeAvailable.context.mode, 'references');
  assert.equal(threeAvailable.context.referenceCount, 2);
  assert.equal(threeAvailable.context.totalReferences, 3);
  assert.deepEqual(threeAvailable.extraInputs, [entry('b')]);
});

test('image with all reference slots occupied falls back to prompt mode with slotsInUse', () => {
  const result = applyCharacter({
    character: mira({ referenceAssetIds: ['a'] }),
    descriptor: imageEdit(1, 2),
    intent: imageIntent({
      inputs: [
        { assetId: 'x', role: 'reference' },
        { assetId: 'y', role: 'reference' },
      ],
    }),
    explicitInputs: [entry('x'), entry('y')],
    availableInputs: [entry('a')],
  });
  assert.deepEqual(result.context, {
    id: 'char_mira',
    name: 'Mira',
    description: '29, tall, dark hair!',
    mode: 'prompt',
    referenceCount: 0,
    totalReferences: 1,
    capacity: 2,
    promptReason: CHARACTER_REASONS.slotsInUse,
  });
  assert.deepEqual(result.extraInputs, []);
});

test('text-only model falls back to prompt mode with noReferenceSupport', () => {
  const result = applyCharacter({
    character: mira(),
    descriptor: textOnly(),
    intent: imageIntent(),
    explicitInputs: [],
    availableInputs: [entry('a'), entry('b'), entry('c')],
  });
  assert.equal(result.context.mode, 'prompt');
  assert.equal(result.context.promptReason, CHARACTER_REASONS.noReferenceSupport);
  assert.equal(result.context.referenceCount, 0);
  assert.equal(result.context.capacity, 0);
  assert.equal(result.context.totalReferences, 3);
  assert.deepEqual(result.extraInputs, []);
});

test('video frame inputs force prompt mode with framesPresent even when references exist', () => {
  const result = applyCharacter({
    character: mira(),
    descriptor: videoRefs(),
    intent: videoIntent({ inputs: [{ assetId: 'c', role: 'first_frame' }] }),
    explicitInputs: [entry('c', 'first_frame')],
    availableInputs: [entry('a'), entry('b')],
  });
  assert.equal(result.context.mode, 'prompt');
  assert.equal(result.context.promptReason, CHARACTER_REASONS.framesPresent);
  assert.equal(result.context.referenceCount, 0);
  assert.equal(result.context.capacity, 2);
  assert.equal(result.context.totalReferences, 2);
  assert.deepEqual(result.extraInputs, []);
});

test('image minimum not met falls back to prompt mode with the minimum reason', () => {
  const result = applyCharacter({
    character: mira({ referenceAssetIds: ['a'] }),
    descriptor: imageEdit(2, 3),
    intent: imageIntent(),
    explicitInputs: [],
    availableInputs: [entry('a')],
  });
  assert.equal(result.context.mode, 'prompt');
  assert.equal(result.context.promptReason, minReferencesReason(2));
  assert.equal(result.context.promptReason, 'the model needs at least 2 reference images');
  assert.equal(result.context.referenceCount, 0);
  assert.equal(result.context.totalReferences, 1);
  assert.equal(result.context.capacity, 3);
  assert.deepEqual(result.extraInputs, []);
});

test('no available references falls back to prompt mode with noReferences', () => {
  const result = applyCharacter({
    character: mira({ referenceAssetIds: [], references: [] }),
    descriptor: imageEdit(1, 2),
    intent: imageIntent(),
    explicitInputs: [],
    availableInputs: [],
  });
  assert.equal(result.context.mode, 'prompt');
  assert.equal(result.context.promptReason, CHARACTER_REASONS.noReferences);
  assert.equal(result.context.referenceCount, 0);
  assert.equal(result.context.totalReferences, 0);
  assert.deepEqual(result.extraInputs, []);
});

test('video with reference support uses references mode capped to maxReferenceImages', () => {
  const two = applyCharacter({
    character: mira(),
    descriptor: videoRefs(),
    intent: videoIntent(),
    explicitInputs: [],
    availableInputs: [entry('a'), entry('b')],
  });
  assert.equal(two.context.mode, 'references');
  assert.equal(two.context.referenceCount, 2);
  assert.equal(two.context.totalReferences, 2);
  assert.equal(two.context.capacity, 2);
  assert.equal(two.context.promptReason, null);
  assert.deepEqual(two.extraInputs, [entry('a'), entry('b')]);

  const three = applyCharacter({
    character: mira(),
    descriptor: videoRefs(),
    intent: videoIntent(),
    explicitInputs: [],
    availableInputs: [entry('a'), entry('b'), entry('c')],
  });
  assert.equal(three.context.mode, 'references');
  assert.equal(three.context.referenceCount, 2);
  assert.equal(three.context.totalReferences, 3);
  assert.equal(three.context.capacity, 2);
  assert.deepEqual(three.extraInputs, [entry('a'), entry('b')]);
});

test('video without reference support falls back to prompt mode', () => {
  const result = applyCharacter({
    character: mira(),
    descriptor: descriptor({
      video: { textToVideo: true, imageToVideo: true, referenceToVideo: false, maxReferenceImages: 2 },
    }),
    intent: videoIntent(),
    explicitInputs: [],
    availableInputs: [entry('a')],
  });
  assert.equal(result.context.mode, 'prompt');
  assert.equal(result.context.promptReason, CHARACTER_REASONS.noReferenceSupport);
  assert.equal(result.context.capacity, 0);
  assert.deepEqual(result.extraInputs, []);
});
