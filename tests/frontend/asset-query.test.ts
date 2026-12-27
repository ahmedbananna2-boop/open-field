import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_ASSET_QUERY,
  assetListPath,
  librarySearch,
  parseAssetQuery,
} from '../../src/features/library/asset-query.ts';

test('DEFAULT_ASSET_QUERY is the all/undefined defaults', () => {
  assert.deepEqual(DEFAULT_ASSET_QUERY, {
    kind: 'all',
    source: 'all',
    folder: 'all',
    favorite: false,
    q: '',
    sort: 'newest',
  });
});

test('assetListPath omits defaults and all', () => {
  const path = assetListPath(DEFAULT_ASSET_QUERY, 40, 0);
  assert.equal(path, '/api/assets?limit=40');
  const path2 = assetListPath({ ...DEFAULT_ASSET_QUERY, kind: 'image', sort: 'oldest' }, 40, 0);
  assert.equal(path2, '/api/assets?kind=image&sort=oldest&limit=40');
  const path3 = assetListPath({ ...DEFAULT_ASSET_QUERY, folder: 'f1' }, 40, 20);
  assert.equal(path3, '/api/assets?folderId=f1&limit=40&offset=20');
  const path4 = assetListPath({ ...DEFAULT_ASSET_QUERY, q: 'café 日本語', favorite: true, folder: 'none' }, 20, 0);
  assert.equal(path4, '/api/assets?folderId=none&favorite=true&q=caf%C3%A9+%E6%97%A5%E6%9C%AC%E8%AA%9E&limit=20');
});

test('parseAssetQuery ignores invalid values and returns defaults', () => {
  const params = new URLSearchParams('kind=bogus&source=nope&folder=&q=&sort=zzz&favorite=maybe');
  assert.deepEqual(parseAssetQuery(params), DEFAULT_ASSET_QUERY);
  const params2 = new URLSearchParams('kind=image&sort=oldest');
  assert.deepEqual(parseAssetQuery(params2), { ...DEFAULT_ASSET_QUERY, kind: 'image', sort: 'oldest' });
});

test('parseAssetQuery reads valid filters', () => {
  const params = new URLSearchParams('kind=video&source=upload&folder=none&q=cinema&sort=cost&favorite=true');
  assert.deepEqual(parseAssetQuery(params), {
    kind: 'video',
    source: 'upload',
    folder: 'none',
    favorite: true,
    q: 'cinema',
    sort: 'cost',
  });
});

test('librarySearch round-trips to a URLSearchParams string', () => {
  const query = { ...DEFAULT_ASSET_QUERY, kind: 'image' as const, q: 'sunset' };
  const search = librarySearch(query);
  const params = new URLSearchParams(search);
  assert.deepEqual(parseAssetQuery(params), query);
});
