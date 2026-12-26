import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newId } from '../../server/lib/ids.ts';

test('newId uses the pinned prefix + timestamp + 5 random bytes format', () => {
  const id = newId('con');
  assert.match(id, /^con_[0-9a-z]+_[0-9a-f]{10}$/);
});

test('newId produces distinct ids for repeated prefixes', () => {
  const a = newId('gen');
  const b = newId('gen');
  assert.notEqual(a, b);
});
