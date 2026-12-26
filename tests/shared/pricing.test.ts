import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateCost } from '../../shared/pricing.ts';
import type { GenerationIntent, ModelDescriptor } from '../../shared/types.ts';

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

function imageIntent(output: GenerationIntent['output']): GenerationIntent {
  return { kind: 'image', prompt: 'test', output, target: { mode: 'auto' } };
}

function videoIntent(output: GenerationIntent['output']): GenerationIntent {
  return { kind: 'video', prompt: 'test', output, target: { mode: 'auto' } };
}

test('local → {usd:0,basis:"local"} even with cloud pricing present', () => {
  const result = estimateCost(
    imageIntent({ n: 1 }),
    descriptor({ pricing: { image: { perImageUsd: 0.01 } } }),
    { local: true },
  );
  assert.deepEqual(result, { usd: 0, basis: 'local' });
});

test('image n:2, resolution 2K with perImageUsd + byResolutionUsd → 0.12', () => {
  const result = estimateCost(
    imageIntent({ n: 2, resolution: '2K' }),
    descriptor({ pricing: { image: { perImageUsd: 0.04, byResolutionUsd: { '2K': 0.06 } } } }),
    { local: false },
  );
  assert.deepEqual(result, { usd: 0.12, basis: 'estimate' });
});

test('image falls back to perImageUsd when resolution has no specific price', () => {
  const result = estimateCost(
    imageIntent({ n: 3, resolution: '1K' }),
    descriptor({ pricing: { image: { perImageUsd: 0.04, byResolutionUsd: { '2K': 0.06 } } } }),
    { local: false },
  );
  assert.deepEqual(result, { usd: 0.12, basis: 'estimate' });
});

test('only perMegapixelUsd → {usd:null,basis:"unknown"} with a note mentioning megapixel', () => {
  const result = estimateCost(
    imageIntent({ n: 1 }),
    descriptor({ pricing: { image: { perMegapixelUsd: 0.12 } } }),
    { local: false },
  );
  assert.equal(result.usd, null);
  assert.equal(result.basis, 'unknown');
  assert.match(result.note ?? '', /megapixel/i);
});

test('missing image pricing → unknown', () => {
  const result = estimateCost(imageIntent({ n: 1 }), descriptor({ video: { textToVideo: true } }), { local: false });
  assert.equal(result.basis, 'unknown');
});

const videoPricing = {
  video: {
    perSecond: [
      { resolutions: ['720p'], audio: true, usdPerSecond: 0.05 },
      { resolutions: ['720p'], audio: false, usdPerSecond: 0.025 },
      { resolutions: ['4K'], audio: true, usdPerSecond: 0.075 },
      { resolutions: ['4K'], audio: false, usdPerSecond: 0.05 },
    ],
  },
};

test('video 8s, audio on, 720p → 0.40', () => {
  const result = estimateCost(
    videoIntent({ durationSec: 8, generateAudio: true, resolution: '720p' }),
    descriptor({ pricing: videoPricing }),
    { local: false },
  );
  assert.equal(result.usd, 0.4);
  assert.equal(result.basis, 'estimate');
});

test('video 8s, audio off, 720p → 0.20', () => {
  const result = estimateCost(
    videoIntent({ durationSec: 8, generateAudio: false, resolution: '720p' }),
    descriptor({ pricing: videoPricing }),
    { local: false },
  );
  assert.equal(result.usd, 0.2);
});

test('video 8s, audio on, 4K → 0.60', () => {
  const result = estimateCost(
    videoIntent({ durationSec: 8, generateAudio: true, resolution: '4K' }),
    descriptor({ pricing: videoPricing }),
    { local: false },
  );
  assert.equal(result.usd, 0.6);
});

test('video 8s, audio off, 4K → 0.40', () => {
  const result = estimateCost(
    videoIntent({ durationSec: 8, generateAudio: false, resolution: '4K' }),
    descriptor({ pricing: videoPricing }),
    { local: false },
  );
  assert.equal(result.usd, 0.4);
});

test('video entry with no resolution restriction matches any resolution', () => {
  const result = estimateCost(
    videoIntent({ durationSec: 4, generateAudio: true, resolution: '1080p' }),
    descriptor({ pricing: { video: { perSecond: [{ audio: true, usdPerSecond: 0.1 }] } } }),
    { local: false },
  );
  assert.equal(result.usd, 0.4);
});

test('missing duration → unknown with note mentioning duration', () => {
  const result = estimateCost(videoIntent({}), descriptor({ pricing: videoPricing }), { local: false });
  assert.equal(result.usd, null);
  assert.equal(result.basis, 'unknown');
  assert.match(result.note ?? '', /duration/i);
});

test('video with no matching resolution/audio entry → unknown', () => {
  const result = estimateCost(
    videoIntent({ durationSec: 8, generateAudio: false, resolution: '1080p' }),
    descriptor({ pricing: videoPricing }),
    { local: false },
  );
  assert.equal(result.basis, 'unknown');
});

test('missing video pricing → unknown', () => {
  const result = estimateCost(videoIntent({ durationSec: 8 }), descriptor({}), { local: false });
  assert.equal(result.basis, 'unknown');
});

test('rounds to 6 decimals', () => {
  const result = estimateCost(
    imageIntent({ n: 3 }),
    descriptor({ pricing: { image: { perImageUsd: 0.0333333 } } }),
    { local: false },
  );
  assert.equal(result.usd, 0.1);
});
