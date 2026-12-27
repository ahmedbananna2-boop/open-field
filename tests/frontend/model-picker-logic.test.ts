import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  modelCountLabel,
  providerHost,
  providerSubtitle,
} from '../../src/features/create/model-picker-logic.ts';

test('providerHost returns the URL host and blanks Demo or unparseable base URLs', () => {
  assert.equal(
    providerHost({ adapter: 'openai', baseUrl: 'https://gen.pollinations.ai/v1' }),
    'gen.pollinations.ai',
  );
  assert.equal(
    providerHost({ adapter: 'openai', baseUrl: 'http://localhost:1234/v1' }),
    'localhost:1234',
  );
  assert.equal(providerHost({ adapter: 'demo', baseUrl: 'demo://local' }), '');
  assert.equal(providerHost({ adapter: 'openai', baseUrl: '' }), '');
  assert.equal(providerHost({ adapter: 'openai', baseUrl: 'not a url' }), '');
});

test('modelCountLabel uses the active filter unit with singular/plural wording', () => {
  assert.equal(modelCountLabel(1, { kind: 'image' }), '1 image model');
  assert.equal(modelCountLabel(6, { kind: 'image' }), '6 image models');
  assert.equal(modelCountLabel(2, { kind: 'video' }), '2 video models');
  assert.equal(modelCountLabel(5, { chatOnly: true }), '5 chat models');
  assert.equal(modelCountLabel(1, {}), '1 model');
  assert.equal(modelCountLabel(0, {}), '0 models');
});

test('providerSubtitle joins host and count, omitting a blank host', () => {
  const openai = { adapter: 'openai' as const, baseUrl: 'https://gen.pollinations.ai/v1' };
  const demo = { adapter: 'demo' as const, baseUrl: 'demo://local' };
  assert.equal(
    providerSubtitle(openai, 6, { kind: 'image' }),
    'gen.pollinations.ai · 6 image models',
  );
  assert.equal(providerSubtitle(demo, 3, { kind: 'image' }), '3 image models');
  assert.equal(providerSubtitle({ adapter: 'openai', baseUrl: 'nope' }, 2, {}), '2 models');
});
