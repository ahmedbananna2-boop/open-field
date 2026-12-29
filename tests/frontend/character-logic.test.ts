import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addCharacterReference,
  characterDefaultLook,
  characterFormError,
  normalizeCharacterDescription,
  normalizeCharacterName,
} from '../../shared/characters.ts';

test('character name strips control characters and description collapses all whitespace', () => {
  assert.equal(normalizeCharacterName('  Mira\nVale  '), 'MiraVale'); // control chars are stripped, not spaced
  assert.equal(
    normalizeCharacterDescription('  29,\ttall\n\nwith  dark   hair  '),
    '29, tall with dark hair',
  );
  assert.equal(characterFormError({
    name: 'Mira', description: 'Tall', referenceAssetIds: ['a'], defaultLookId: null,
  }), null);
  assert.match(
    characterFormError({ name: 'Mira', description: 'Tall', referenceAssetIds: [], defaultLookId: null }) ?? '',
    /reference image/i,
  );
  assert.match(characterFormError({
    name: '', description: 'Tall', referenceAssetIds: ['a'], defaultLookId: null,
  }) ?? '', /name/i);
});

test('characterFormError reports the first failing rule in order', () => {
  const valid = { name: 'Mira', description: 'Tall', referenceAssetIds: ['a'], defaultLookId: null };
  assert.equal(characterFormError({ ...valid, name: '   ' }), 'Enter a character name.');
  assert.equal(
    characterFormError({ ...valid, name: 'a'.repeat(81) }),
    'Character name must be at most 80 characters.',
  );
  assert.equal(characterFormError({ ...valid, name: 'a'.repeat(80) }), null);
  assert.equal(
    characterFormError({ ...valid, description: ' \n\t ' }),
    'Enter a description so the character still works with models that cannot use reference images.',
  );
  assert.equal(
    characterFormError({ ...valid, description: 'a'.repeat(2001) }),
    'Description must be at most 2000 characters.',
  );
  assert.equal(characterFormError({ ...valid, referenceAssetIds: [] }), 'Add at least one reference image.');
  assert.equal(
    characterFormError({
      ...valid,
      referenceAssetIds: Array.from({ length: 11 }, (_, i) => `a${i}`),
    }),
    'Add at most 10 reference images.',
  );
  assert.equal(
    characterFormError({ ...valid, referenceAssetIds: ['a', 'a'] }),
    'Reference images must be unique.',
  );
  assert.equal(
    characterFormError({ ...valid, defaultLookId: 'missing' }),
    'Choose a built-in default look or None.',
  );
  assert.equal(characterFormError({ ...valid, defaultLookId: 'film-noir' }), null);
});

test('addCharacterReference ignores duplicates, appends new ids, and stops at ten', () => {
  const first = addCharacterReference(['a'], 'a');
  assert.deepEqual(first, { ids: ['a'], added: false, capped: false });
  const added = addCharacterReference(['a'], 'b');
  assert.deepEqual(added, { ids: ['a', 'b'], added: true, capped: false });
  const ten = Array.from({ length: 10 }, (_, i) => `a${i}`);
  const capped = addCharacterReference(ten, 'new');
  assert.deepEqual(capped, { ids: ten, added: false, capped: true });
  assert.notEqual(capped.ids, ten);
});

test('characterDefaultLook only returns a look valid for the kind', () => {
  assert.equal(characterDefaultLook({ defaultLookId: 'film-noir' }, 'image'), 'film-noir');
  assert.equal(characterDefaultLook({ defaultLookId: 'film-noir' }, 'video'), 'film-noir');
  assert.equal(characterDefaultLook({ defaultLookId: 'missing' }, 'image'), null);
  assert.equal(characterDefaultLook({ defaultLookId: null }, 'image'), null);
  assert.equal(characterDefaultLook(null, 'image'), null);
});
