import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inferOpenAiModel } from '../../server/capabilities/infer.ts';

test('sd-cpp-local is inferred as an image model with edit and seed support, no chat', () => {
  const descriptor = inferOpenAiModel('con_1', 'sd-cpp-local');
  assert.ok(descriptor);
  assert.equal(descriptor.connectionId, 'con_1');
  assert.equal(descriptor.modelId, 'sd-cpp-local');
  assert.equal(descriptor.source, 'inferred');
  assert.equal(descriptor.image?.generate, true);
  assert.deepEqual(descriptor.image?.edit, { references: { min: 1, max: 1 } });
  assert.equal(descriptor.image?.maxN, 4);
  assert.deepEqual(descriptor.image?.aspectRatios, ['1:1', '3:2', '2:3']);
  assert.deepEqual(descriptor.image?.resolutions, ['1K']);
  assert.equal(descriptor.image?.seed, true);
  assert.equal(descriptor.chat, undefined);
});

test('image model keywords map to image descriptors', () => {
  for (const id of ['flux-schnell', 'qwen-image', 'z-image-turbo', 'seedream-4', 'sd3-medium', 'stable-diffusion-xl']) {
    const descriptor = inferOpenAiModel('con_1', id);
    assert.ok(descriptor, id);
    assert.equal(descriptor?.image?.generate, true, id);
    assert.equal(descriptor?.chat, undefined, id);
  }
});

test('gpt-image and dall-e image models do not claim seed support', () => {
  for (const id of ['gpt-image-2', 'gpt-image-1', 'dall-e-3']) {
    const descriptor = inferOpenAiModel('con_1', id);
    assert.ok(descriptor, id);
    assert.equal(descriptor?.image?.generate, true, id);
    assert.equal(descriptor?.image?.seed, false, id);
    assert.equal(descriptor?.chat, undefined, id);
  }
});

test('TTS keywords map to audio.speech only', () => {
  for (const id of ['kokoro-tts', 'piper-voice', 'orpheus-speech', 'bark-small']) {
    const descriptor = inferOpenAiModel('con_1', id);
    assert.ok(descriptor, id);
    assert.deepEqual(descriptor?.audio?.speech?.formats, ['mp3', 'wav'], id);
    assert.equal(descriptor?.chat, undefined, id);
    assert.equal(descriptor?.image, undefined, id);
  }
});

test('llava maps to chat.vision', () => {
  const descriptor = inferOpenAiModel('con_1', 'llava-13b');
  assert.ok(descriptor);
  assert.equal(descriptor?.chat?.vision, true);
  assert.equal(descriptor?.chat?.tools, false);
  assert.equal(descriptor?.image, undefined);
});

test('qwen2.5-7b-instruct has tools true and no vision property', () => {
  const descriptor = inferOpenAiModel('con_1', 'qwen2.5-7b-instruct');
  assert.ok(descriptor);
  assert.equal(descriptor?.chat?.tools, true);
  assert.equal('vision' in (descriptor?.chat ?? {}), false);
  assert.equal(descriptor?.image, undefined);
});

test('gemma-3-4b maps to vision (and not tools)', () => {
  const descriptor = inferOpenAiModel('con_1', 'gemma-3-4b');
  assert.ok(descriptor);
  assert.equal(descriptor?.chat?.vision, true);
  assert.equal(descriptor?.chat?.tools, false);
});

test('embedding, rerank, and whisper models are unsupported (null)', () => {
  for (const id of ['nomic-embed-text', 'whisper-large', 'bge-reranker-v2']) {
    assert.equal(inferOpenAiModel('con_1', id), null, id);
  }
});

test('my-custom-llm maps to chat with tools false and no vision', () => {
  const descriptor = inferOpenAiModel('con_1', 'my-custom-llm');
  assert.ok(descriptor);
  assert.deepEqual(descriptor?.chat, { tools: false });
  assert.equal(descriptor?.image, undefined);
  assert.equal(descriptor?.audio, undefined);
});

test('tool-family models infer tools true and displayName defaults to modelId', () => {
  const descriptor = inferOpenAiModel('con_1', 'llama-3.3-70b');
  assert.ok(descriptor);
  assert.equal(descriptor?.chat?.tools, true);
  assert.equal(descriptor?.displayName, 'llama-3.3-70b');
});
