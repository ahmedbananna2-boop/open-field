import type { AssetKind, AssetSource } from '../../../shared/types.ts';

export interface AssetQuery {
  kind: 'all' | AssetKind;
  source: 'all' | AssetSource;
  folder: 'all' | 'none' | string;
  favorite: boolean;
  q: string;
  sort: 'newest' | 'oldest' | 'cost';
}

export const DEFAULT_ASSET_QUERY: AssetQuery = {
  kind: 'all',
  source: 'all',
  folder: 'all',
  favorite: false,
  q: '',
  sort: 'newest',
};

export const UPLOAD_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/flac,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.mov,.mp3,.wav,.m4a,.ogg,.flac';

export const IMAGE_UPLOAD_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif';

const KINDS: readonly AssetKind[] = ['image', 'video', 'audio'];
const SOURCES: readonly AssetSource[] = ['generated', 'upload'];
const SORTS: readonly AssetQuery['sort'][] = ['newest', 'oldest', 'cost'];

function isKind(value: string | null): value is AssetKind {
  return value !== null && (KINDS as readonly string[]).includes(value);
}

function isSource(value: string | null): value is AssetSource {
  return value !== null && (SOURCES as readonly string[]).includes(value);
}

function isSort(value: string | null): value is AssetQuery['sort'] {
  return value !== null && (SORTS as readonly string[]).includes(value);
}

export function parseAssetQuery(params: URLSearchParams): AssetQuery {
  const kind = params.get('kind');
  const source = params.get('source');
  const folder = params.get('folder');
  const favorite = params.get('favorite');
  const q = params.get('q');
  const sort = params.get('sort');
  return {
    kind: isKind(kind) ? kind : DEFAULT_ASSET_QUERY.kind,
    source: isSource(source) ? source : DEFAULT_ASSET_QUERY.source,
    folder: folder === null || folder === '' ? 'all' : folder,
    favorite: favorite === 'true' || favorite === '1',
    q: q ?? '',
    sort: isSort(sort) ? sort : DEFAULT_ASSET_QUERY.sort,
  };
}

export function assetListPath(query: AssetQuery, limit: number, offset: number): string {
  const params = new URLSearchParams();
  if (query.kind !== 'all') {
    params.set('kind', query.kind);
  }
  if (query.source !== 'all') {
    params.set('source', query.source);
  }
  if (query.folder !== 'all') {
    params.set('folderId', query.folder);
  }
  if (query.favorite) {
    params.set('favorite', 'true');
  }
  if (query.q !== '') {
    params.set('q', query.q);
  }
  if (query.sort !== 'newest') {
    params.set('sort', query.sort);
  }
  if (limit > 0) {
    params.set('limit', String(limit));
  }
  if (offset > 0) {
    params.set('offset', String(offset));
  }
  const queryString = params.toString();
  return `/api/assets${queryString ? `?${queryString}` : ''}`;
}

export function librarySearch(query: AssetQuery): string {
  const params = new URLSearchParams();
  if (query.kind !== 'all') {
    params.set('kind', query.kind);
  }
  if (query.source !== 'all') {
    params.set('source', query.source);
  }
  if (query.folder !== 'all') {
    params.set('folder', query.folder);
  }
  if (query.favorite) {
    params.set('favorite', 'true');
  }
  if (query.q !== '') {
    params.set('q', query.q);
  }
  if (query.sort !== 'newest') {
    params.set('sort', query.sort);
  }
  const queryString = params.toString();
  return queryString ? `?${queryString}` : '';
}
