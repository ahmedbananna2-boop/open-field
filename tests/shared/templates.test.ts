import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONNECTION_TEMPLATES, type ConnectionTemplate } from '../../shared/connection-templates.ts';

const EXPECTED: Array<{ id: string; adapter: string; baseUrl: string }> = [
  { id: 'openrouter', adapter: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'lmstudio', adapter: 'openai', baseUrl: 'http://localhost:1234/v1' },
  { id: 'llamacpp', adapter: 'openai', baseUrl: 'http://localhost:8080/v1' },
  { id: 'sdcpp', adapter: 'openai', baseUrl: 'http://localhost:7860/v1' },
  { id: 'ollama', adapter: 'openai', baseUrl: 'http://localhost:11434/v1' },
  { id: 'custom', adapter: 'openai', baseUrl: '' },
];

test('CONNECTION_TEMPLATES has the six required templates', () => {
  assert.strictEqual(CONNECTION_TEMPLATES.length, 6);
  for (const expected of EXPECTED) {
    const template = CONNECTION_TEMPLATES.find((t) => t.id === expected.id);
    assert.ok(template, `missing template ${expected.id}`);
    assert.strictEqual(template.adapter, expected.adapter);
    assert.strictEqual(template.baseUrl, expected.baseUrl);
  }
});

test('template IDs are unique', () => {
  const ids = new Set(CONNECTION_TEMPLATES.map((t) => t.id));
  assert.strictEqual(ids.size, CONNECTION_TEMPLATES.length);
});

test('only OpenRouter requires an API key', () => {
  for (const template of CONNECTION_TEMPLATES) {
    assert.strictEqual(template.requiresKey, template.id === 'openrouter');
  }
});

test('every template has a non-empty name and hint', () => {
  for (const template of CONNECTION_TEMPLATES) {
    assert.ok(template.name.trim().length > 0, `${template.id} has no name`);
    assert.ok(template.hint.trim().length > 0, `${template.id} has no hint`);
  }
});

test('openrouter template is named OpenRouter', () => {
  const template: ConnectionTemplate | undefined = CONNECTION_TEMPLATES.find((t) => t.id === 'openrouter');
  assert.ok(template);
  assert.strictEqual(template.name, 'OpenRouter');
});
