import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAsset } from '../../server/stores/assets.ts';
import { bootTestApp, type ApiResult, type BootedApp } from '../helpers/boot.ts';

function tinyPng(): Uint8Array {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(2, 16);
  header.writeUInt32BE(2, 20);
  header[24] = 8;
  header[25] = 2;
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return new Uint8Array(Buffer.concat([header, iend]));
}

async function withApp(fn: (ctx: BootedApp) => Promise<void>): Promise<void> {
  const ctx = await bootTestApp();
  try {
    await fn(ctx);
  } finally {
    await ctx.close();
  }
}

async function seedImage(ctx: BootedApp, name: string): Promise<string> {
  const asset = await createAsset(ctx.db, ctx.config.dataDir, {
    bytes: tinyPng(),
    source: 'upload',
    name,
  });
  return asset.id;
}

function insertNonImageAsset(ctx: BootedApp, id: string): void {
  ctx.db.run(
    `INSERT INTO assets
      (id, kind, mime, ext, path, bytes, sha256, source, name, created_at)
     VALUES (?, 'video', 'video/mp4', 'mp4', ?, 4, 'abc', 'upload', 'Clip', ?)`,
    id,
    `${id}.mp4`,
    '2026-01-01T00:00:00.000Z',
  );
}

function expectError(res: ApiResult, status: number, code: string): any {
  assert.equal(res.status, status, res.text);
  assert.equal(res.json?.error?.code, code, res.text);
  return res.json.error;
}

test('characters CRUD: create normalizes and resolves references, list orders, patch partial, delete', async () => {
  await withApp(async (ctx) => {
    const imgA = await seedImage(ctx, 'Portrait A');
    const imgB = await seedImage(ctx, 'Portrait B');

    const created = await ctx.request('POST', '/api/characters', {
      name: ' Mira ',
      description: '29,\n tall  and calm!',
      referenceAssetIds: [imgA, imgB],
      defaultLookId: 'film-noir',
    });
    assert.equal(created.status, 201, created.text);
    const character = created.json.character;
    assert.match(character.id, /^char_/);
    assert.equal(character.name, 'Mira');
    assert.equal(character.description, '29, tall and calm!');
    assert.deepEqual(character.referenceAssetIds, [imgA, imgB]);
    assert.deepEqual(character.references, [
      { assetId: imgA, name: 'Portrait A', url: `/api/assets/${imgA}/file` },
      { assetId: imgB, name: 'Portrait B', url: `/api/assets/${imgB}/file` },
    ]);
    assert.equal(character.defaultLookId, 'film-noir');
    assert.ok(Number.isFinite(Date.parse(character.createdAt)));
    assert.ok(Number.isFinite(Date.parse(character.updatedAt)));

    const second = await ctx.request('POST', '/api/characters', {
      name: 'Noor',
      description: 'Short silver hair',
      referenceAssetIds: [imgB],
    });
    assert.equal(second.status, 201, second.text);
    assert.equal(second.json.character.defaultLookId, null);

    const list = await ctx.request('GET', '/api/characters');
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.json.characters.map((c: any) => c.name),
      ['Mira', 'Noor'],
    );

    const one = await ctx.request('GET', `/api/characters/${character.id}`);
    assert.equal(one.status, 200);
    assert.equal(one.json.character.id, character.id);

    expectError(await ctx.request('GET', '/api/characters/char_missing'), 404, 'not_found');

    const patched = await ctx.request('PATCH', `/api/characters/${character.id}`, {
      name: ' Mira Two ',
      description: '  New\n line!  ',
    });
    assert.equal(patched.status, 200, patched.text);
    const updated = patched.json.character;
    assert.equal(updated.name, 'Mira Two');
    assert.equal(updated.description, 'New line!');
    assert.equal(updated.defaultLookId, 'film-noir');
    assert.deepEqual(updated.referenceAssetIds, [imgA, imgB]);
    assert.equal(updated.createdAt, character.createdAt);

    const cleared = await ctx.request('PATCH', `/api/characters/${character.id}`, {
      defaultLookId: null,
    });
    assert.equal(cleared.status, 200, cleared.text);
    assert.equal(cleared.json.character.defaultLookId, null);
    assert.equal(cleared.json.character.name, 'Mira Two');

    const removed = await ctx.request('DELETE', `/api/characters/${character.id}`);
    assert.equal(removed.status, 204);
    assert.equal(removed.text, '');
    for (const [method, route, body] of [
      ['GET', `/api/characters/${character.id}`, undefined],
      ['PATCH', `/api/characters/${character.id}`, { name: 'Ghost' }],
      ['DELETE', `/api/characters/${character.id}`, undefined],
    ] as const) {
      expectError(await ctx.request(method, route, body), 404, 'not_found');
    }
    expectError(await ctx.request('PATCH', '/api/characters/char_missing', { name: 'Ghost' }), 404, 'not_found');
    expectError(await ctx.request('DELETE', '/api/characters/char_missing'), 404, 'not_found');
  });
});

test('character validation rejects bad fields with invalid_request', async () => {
  await withApp(async (ctx) => {
    const imgA = await seedImage(ctx, 'Portrait A');
    insertNonImageAsset(ctx, 'ast_video');
    const valid = {
      name: 'Mira',
      description: 'Tall',
      referenceAssetIds: [imgA],
      defaultLookId: null,
    };

    const badBodies: unknown[] = [
      [],
      'nope',
      { ...valid, extra: true },
      { ...valid, name: 42 },
      { ...valid, name: '   ' },
      { ...valid, name: 'a'.repeat(81) },
      { ...valid, description: 42 },
      { ...valid, description: ' \n\t ' },
      { ...valid, description: 'a'.repeat(2001) },
      { ...valid, referenceAssetIds: 'ast' },
      { ...valid, referenceAssetIds: [] },
      { ...valid, referenceAssetIds: Array.from({ length: 11 }, (_, i) => `ast_${i}`) },
      { ...valid, referenceAssetIds: [imgA, imgA] },
      { ...valid, referenceAssetIds: [imgA, 42] },
      { ...valid, referenceAssetIds: ['ast_missing'] },
      { ...valid, referenceAssetIds: ['ast_video'] },
      { ...valid, defaultLookId: 'not-a-look' },
      { ...valid, defaultLookId: 7 },
    ];
    for (const body of badBodies) {
      expectError(await ctx.request('POST', '/api/characters', body), 400, 'invalid_request');
    }

    const created = await ctx.request('POST', '/api/characters', valid);
    assert.equal(created.status, 201, created.text);
    const id = created.json.character.id;

    const badPatches: unknown[] = [
      { unknown: 1 },
      { name: '' },
      { description: '   ' },
      { referenceAssetIds: [] },
      { referenceAssetIds: ['ast_missing'] },
      { referenceAssetIds: ['ast_video'] },
      { referenceAssetIds: [imgA, imgA] },
      { defaultLookId: 'not-a-look' },
    ];
    for (const patch of badPatches) {
      expectError(await ctx.request('PATCH', `/api/characters/${id}`, patch), 400, 'invalid_request');
    }
  });
});

test('deleting a Library asset prunes it from characters and leaves the character readable', async () => {
  await withApp(async (ctx) => {
    const imgA = await seedImage(ctx, 'Portrait A');
    const imgB = await seedImage(ctx, 'Portrait B');
    const created = await ctx.request('POST', '/api/characters', {
      name: 'Mira',
      description: 'Tall',
      referenceAssetIds: [imgA, imgB],
    });
    assert.equal(created.status, 201, created.text);
    const id = created.json.character.id;

    assert.equal((await ctx.request('DELETE', `/api/assets/${imgA}`)).status, 204);
    const afterOne = await ctx.request('GET', `/api/characters/${id}`);
    assert.equal(afterOne.status, 200);
    assert.deepEqual(afterOne.json.character.referenceAssetIds, [imgB]);
    assert.deepEqual(
      afterOne.json.character.references.map((ref: any) => ref.assetId),
      [imgB],
    );

    const patchedOmitted = await ctx.request('PATCH', `/api/characters/${id}`, {
      description: 'Still tall',
    });
    assert.equal(patchedOmitted.status, 200, patchedOmitted.text);
    assert.deepEqual(patchedOmitted.json.character.referenceAssetIds, [imgB]);

    assert.equal((await ctx.request('DELETE', `/api/assets/${imgB}`)).status, 204);
    const afterAll = await ctx.request('GET', `/api/characters/${id}`);
    assert.equal(afterAll.status, 200);
    assert.deepEqual(afterAll.json.character.referenceAssetIds, []);
    assert.deepEqual(afterAll.json.character.references, []);

    expectError(
      await ctx.request('PATCH', `/api/characters/${id}`, { referenceAssetIds: [] }),
      400,
      'invalid_request',
    );
    const patchedWithNoRefs = await ctx.request('PATCH', `/api/characters/${id}`, {
      name: 'Still Mira',
    });
    assert.equal(patchedWithNoRefs.status, 200, patchedWithNoRefs.text);
    assert.deepEqual(patchedWithNoRefs.json.character.referenceAssetIds, []);
    assert.deepEqual(patchedWithNoRefs.json.character.references, []);
  });
});
