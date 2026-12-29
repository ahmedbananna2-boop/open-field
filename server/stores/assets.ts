import { ApiError } from '../../shared/errors.ts';
import type {
  AdapterKind,
  Asset,
  AssetGenerationSummary,
  AssetKind,
  AssetSource,
  AssetView,
  CostEstimate,
  GenerationKind,
} from '../../shared/types.ts';
import type { Db, SqlParam } from '../db.ts';
import { deleteMediaFile, writeMediaFile } from '../lib/files.ts';
import { readImageSize } from '../lib/image-size.ts';
import { sniffMime } from '../lib/mime.ts';
import { newId } from '../lib/ids.ts';
import { pruneCharacterReferences } from './characters.ts';

export const SUPPORTED_MEDIA_MESSAGE =
  'Only PNG, JPEG, WebP, GIF, MP4, WebM, MOV, MP3, WAV, M4A, OGG, and FLAC files are supported.';

const MAX_NAME_LENGTH = 200;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 32;

const KINDS: readonly AssetKind[] = ['image', 'video', 'audio'];
const SOURCES: readonly AssetSource[] = ['generated', 'upload'];
const ASSET_SORTS = ['newest', 'oldest', 'cost'] as const;

export interface CreateAssetInput {
  bytes: Uint8Array;
  mime?: string;
  source: AssetSource;
  generationId?: string | null;
  name?: string;
  folderId?: string | null;
  tags?: string[];
  meta?: Record<string, unknown>;
  allowSniffMime?: string;
}

export interface AssetRow extends Asset {
  /** Relative path under `<dataDir>/media`; never exposed by API views. */
  path: string;
}

export interface AssetListQuery {
  kind?: unknown;
  source?: unknown;
  folderId?: unknown;
  q?: unknown;
  favorite?: unknown;
  limit?: unknown;
  offset?: unknown;
  sort?: unknown;
}

export interface AssetListResult {
  assets: AssetView[];
  total: number;
  nextOffset: number | null;
}

export interface UpdateAssetPatch {
  name?: unknown;
  favorite?: unknown;
  folderId?: unknown;
  tags?: unknown;
}

interface AssetDbRow {
  id: string;
  kind: string;
  mime: string;
  ext: string;
  path: string;
  bytes: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  sha256: string;
  source: string;
  generation_id: string | null;
  name: string;
  favorite: number;
  folder_id: string | null;
  tags_json: string;
  meta_json: string;
  created_at: string;
}

interface GenerationSummaryRow {
  id: string;
  kind: string;
  prompt: string;
  compiled_json: string | null;
  connection_id: string | null;
  connection_name: string | null;
  model_id: string | null;
  params_json: string | null;
  cost_estimate_usd: number | null;
  cost_actual_usd: number | null;
}

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function unsupported(): ApiError {
  return new ApiError(415, 'unsupported_media_type', SUPPORTED_MEDIA_MESSAGE);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(source: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, key);
}

function stripControl(value: string): string {
  let output = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code > 0x1f && code !== 0x7f) {
      output += char;
    }
  }
  return output;
}

function parseCreateName(value: unknown): string {
  if (value === undefined || value === null) {
    return 'Untitled';
  }
  if (typeof value !== 'string') {
    throw invalid('name must be a string.');
  }
  const cleaned = stripControl(value).trim();
  if (cleaned.length === 0) {
    return 'Untitled';
  }
  return [...cleaned].slice(0, MAX_NAME_LENGTH).join('');
}

function parseStrictName(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalid('name must be a string.');
  }
  const cleaned = stripControl(value).trim();
  if (cleaned.length === 0) {
    throw invalid('name must not be empty.');
  }
  if ([...cleaned].length > MAX_NAME_LENGTH) {
    throw invalid(`name must be at most ${MAX_NAME_LENGTH} characters.`);
  }
  return cleaned;
}

function parseTags(value: unknown): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw invalid('tags must be an array of strings.');
  }
  const result: string[] = [];
  const seen = new Set<string>();
  value.forEach((item, index) => {
    if (typeof item !== 'string') {
      throw invalid(`tags[${index}] must be a string.`);
    }
    const tag = stripControl(item).trim();
    if (tag.length === 0) {
      return;
    }
    if ([...tag].length > MAX_TAG_LENGTH) {
      throw invalid(`Each tag must be at most ${MAX_TAG_LENGTH} characters.`);
    }
    if (seen.has(tag)) {
      return;
    }
    seen.add(tag);
    result.push(tag);
  });
  if (result.length > MAX_TAGS) {
    throw invalid(`At most ${MAX_TAGS} tags are allowed.`);
  }
  return result;
}

function parseFolderId(db: Db, value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalid('folderId must be a non-empty string or null.');
  }
  const folder = db.get<{ id: string }>('SELECT id FROM folders WHERE id = ?', value);
  if (!folder) {
    throw invalid('Folder not found.');
  }
  return value;
}

function parseMeta(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) {
    return {};
  }
  if (!isPlainObject(value)) {
    throw invalid('meta must be an object.');
  }
  return value;
}

function parseJsonStringArray(text: string): string[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function parseJsonObject(text: string | null): Record<string, unknown> {
  if (text === null || text.length === 0) {
    return {};
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function rowToAsset(row: AssetDbRow): Asset {
  return {
    id: row.id,
    kind: row.kind as AssetKind,
    mime: row.mime,
    ext: row.ext,
    bytes: Number(row.bytes),
    width: row.width === null ? null : Number(row.width),
    height: row.height === null ? null : Number(row.height),
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
    sha256: row.sha256,
    source: row.source as AssetSource,
    generationId: row.generation_id,
    name: row.name,
    favorite: Number(row.favorite) !== 0,
    folderId: row.folder_id,
    tags: parseJsonStringArray(row.tags_json),
    meta: parseJsonObject(row.meta_json),
    createdAt: row.created_at,
  };
}

function getGenerationSummary(db: Db, id: string): AssetGenerationSummary | null {
  const row = db.get<GenerationSummaryRow>(
    `SELECT g.id, g.kind, g.prompt, g.compiled_json, g.connection_id,
            c.name AS connection_name, g.model_id, g.params_json,
            g.cost_estimate_usd, g.cost_actual_usd
     FROM generations g
     LEFT JOIN connections c ON c.id = g.connection_id
     WHERE g.id = ?`,
    id,
  );
  if (!row) {
    return null;
  }
  let compiledPrompt: string | null = null;
  let adapter: AdapterKind | null = null;
  let estimateBasis: CostEstimate['basis'] | null = null;
  if (row.compiled_json !== null && row.compiled_json.length > 0) {
    try {
      const parsed = JSON.parse(row.compiled_json) as unknown;
      if (isPlainObject(parsed)) {
        if (typeof parsed.finalPrompt === 'string') {
          compiledPrompt = parsed.finalPrompt;
        }
        if (
          isPlainObject(parsed.target) &&
          (parsed.target.adapter === 'openai' ||
            parsed.target.adapter === 'openrouter' ||
            parsed.target.adapter === 'demo')
        ) {
          adapter = parsed.target.adapter;
        }
        if (
          isPlainObject(parsed.estimate) &&
          (parsed.estimate.basis === 'local' ||
            parsed.estimate.basis === 'estimate' ||
            parsed.estimate.basis === 'unknown')
        ) {
          estimateBasis = parsed.estimate.basis;
        }
      }
    } catch {
      compiledPrompt = null;
    }
  }
  return {
    id: row.id,
    kind: row.kind as GenerationKind,
    prompt: row.prompt,
    compiledPrompt,
    connectionId: row.connection_id,
    connectionName: row.connection_name,
    modelId: row.model_id,
    params: parseJsonObject(row.params_json),
    costEstimateUsd: row.cost_estimate_usd === null ? null : Number(row.cost_estimate_usd),
    costActualUsd: row.cost_actual_usd === null ? null : Number(row.cost_actual_usd),
    adapter,
    estimateBasis,
  };
}

function assetToView(db: Db, asset: Asset): AssetView {
  return {
    ...asset,
    url: `/api/assets/${asset.id}/file`,
    generation: asset.generationId === null ? null : getGenerationSummary(db, asset.generationId),
  };
}

/**
 * Sniff bytes, write the media file, and insert the asset row. If the DB
 * insert fails, the written file is removed so no orphan remains.
 */
export async function createAsset(
  db: Db,
  dataDir: string,
  input: CreateAssetInput,
): Promise<AssetView> {
  if (!isPlainObject(input)) {
    throw invalid('Asset input must be an object.');
  }
  if (!(input.bytes instanceof Uint8Array)) {
    throw invalid('bytes must be a Uint8Array.');
  }
  if (input.bytes.byteLength === 0) {
    throw invalid('File is empty.');
  }
  if (input.source !== 'generated' && input.source !== 'upload') {
    throw invalid('source must be "generated" or "upload".');
  }

  const detected = sniffMime(input.bytes);
  if (!detected) {
    throw unsupported();
  }

  if (typeof input.mime === 'string' && input.mime.trim() !== '') {
    const declared = input.mime.trim().toLowerCase();
    if (declared !== detected.mime) {
      const allowed =
        typeof input.allowSniffMime === 'string' ? input.allowSniffMime.trim().toLowerCase() : '';
      // `allowSniffMime` lets provider-declared output MIME hints differ from
      // the actual bytes: the sniffed type still wins and must be valid.
      const permitted = allowed !== '' && (allowed === declared || allowed === detected.mime);
      if (!permitted) {
        throw unsupported();
      }
    }
  }

  let generationId: string | null = null;
  if (input.generationId !== undefined && input.generationId !== null) {
    if (typeof input.generationId !== 'string' || input.generationId.trim().length === 0) {
      throw invalid('generationId must be a non-empty string or null.');
    }
    generationId = input.generationId;
  }

  const folderId = parseFolderId(db, input.folderId);
  const tags = parseTags(input.tags);
  const meta = parseMeta(input.meta);
  const name = parseCreateName(input.name);
  const dimensions =
    detected.kind === 'image' ? readImageSize(input.bytes, detected.mime) : null;
  const width = dimensions ? dimensions.width : null;
  const height = dimensions ? dimensions.height : null;

  const id = newId('ast');
  const written = await writeMediaFile(dataDir, id, detected.ext, input.bytes);
  const createdAt = new Date().toISOString();

  try {
    db.run(
      `INSERT INTO assets
        (id, kind, mime, ext, path, bytes, width, height, duration_ms, sha256, source,
         generation_id, name, favorite, folder_id, tags_json, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      id,
      detected.kind,
      detected.mime,
      detected.ext,
      written.relPath,
      input.bytes.byteLength,
      width,
      height,
      written.sha256,
      input.source,
      generationId,
      name,
      folderId,
      JSON.stringify(tags),
      JSON.stringify(meta),
      createdAt,
    );
  } catch (error) {
    await deleteMediaFile(dataDir, written.relPath);
    throw error;
  }

  return getAssetView(db, id)!;
}

const ASSET_COLUMNS =
  'id, kind, mime, ext, path, bytes, width, height, duration_ms, sha256, source, generation_id, name, favorite, folder_id, tags_json, meta_json, created_at';

export function getAssetRow(db: Db, id: string): AssetRow | null {
  const row = db.get<AssetDbRow>(`SELECT ${ASSET_COLUMNS} FROM assets WHERE id = ?`, id);
  if (!row) {
    return null;
  }
  return { ...rowToAsset(row), path: row.path };
}

export function getAssetView(db: Db, id: string): AssetView | null {
  const row = getAssetRow(db, id);
  if (!row) {
    return null;
  }
  const { path: _path, ...asset } = row;
  return assetToView(db, asset);
}

function parseEnum<T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[],
): T | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw invalid(`${name} must be one of ${allowed.map((entry) => `"${entry}"`).join(', ')}.`);
  }
  return value as T;
}

function parseBooleanQuery(value: unknown, name: string): boolean | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw invalid(`${name} must be "true" or "false".`);
}

function parseIntegerQuery(
  value: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  let parsed: number;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    throw invalid(`${name} must be an integer.`);
  }
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw invalid(`${name} must be between ${min} and ${max}.`);
  }
  return parsed;
}

/**
 * Query the library. `q` matches case-insensitively against asset names, tags,
 * and linked generation prompts using literal `instr` (no LIKE wildcards).
 * `folderId=none` selects unassigned assets; unknown folder ids yield empty.
 */
export function listAssets(db: Db, query: AssetListQuery = {}): AssetListResult {
  const source = isPlainObject(query) ? query : {};
  const kind = parseEnum(source.kind, 'kind', KINDS);
  const sourceFilter = parseEnum(source.source, 'source', SOURCES);
  const favorite = parseBooleanQuery(source.favorite, 'favorite');
  const limit = parseIntegerQuery(source.limit, 'limit', 40, 1, 100);
  const offset = parseIntegerQuery(source.offset, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
  const sort = parseEnum(source.sort, 'sort', ASSET_SORTS) ?? 'newest';

  let folderFilter: string | null | undefined;
  if (source.folderId === undefined || source.folderId === null || source.folderId === '') {
    folderFilter = undefined;
  } else if (typeof source.folderId !== 'string') {
    throw invalid('folderId must be a string.');
  } else if (source.folderId === 'none') {
    folderFilter = null;
  } else {
    folderFilter = source.folderId;
  }

  let search: string | undefined;
  if (source.q === undefined || source.q === null || source.q === '') {
    search = undefined;
  } else if (typeof source.q !== 'string') {
    throw invalid('q must be a string.');
  } else {
    search = source.q;
  }

  const conditions: string[] = [];
  const params: SqlParam[] = [];
  if (kind !== undefined) {
    conditions.push('a.kind = ?');
    params.push(kind);
  }
  if (sourceFilter !== undefined) {
    conditions.push('a.source = ?');
    params.push(sourceFilter);
  }
  if (favorite !== undefined) {
    conditions.push('a.favorite = ?');
    params.push(favorite ? 1 : 0);
  }
  if (folderFilter === null) {
    conditions.push('a.folder_id IS NULL');
  } else if (folderFilter !== undefined) {
    conditions.push('a.folder_id = ?');
    params.push(folderFilter);
  }
  if (search !== undefined) {
    conditions.push(
      `(instr(lower(a.name), lower(?)) > 0
        OR instr(lower(a.tags_json), lower(?)) > 0
        OR instr(lower(COALESCE(g.prompt, '')), lower(?)) > 0)`,
    );
    params.push(search, search, search);
  }

  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
  const from = 'FROM assets a LEFT JOIN generations g ON g.id = a.generation_id';

  const totalRaw = db.get<{ count: number }>(
    `SELECT COUNT(*) AS count ${from}${where}`,
    ...params,
  );
  const total = Number(totalRaw?.count ?? 0);

  let orderBy = 'a.created_at DESC, a.rowid DESC';
  if (sort === 'oldest') {
    orderBy = 'a.created_at ASC, a.rowid ASC';
  } else if (sort === 'cost') {
    orderBy = `CASE WHEN COALESCE(g.cost_actual_usd, g.cost_estimate_usd) IS NULL THEN 1 ELSE 0 END ASC,
      COALESCE(g.cost_actual_usd, g.cost_estimate_usd) DESC,
      a.created_at DESC, a.rowid DESC`;
  }

  const rows = db.all<AssetDbRow>(
    `SELECT a.id, a.kind, a.mime, a.ext, a.path, a.bytes, a.width, a.height, a.duration_ms,
            a.sha256, a.source, a.generation_id, a.name, a.favorite, a.folder_id,
            a.tags_json, a.meta_json, a.created_at
     ${from}${where}
     ORDER BY ${orderBy}
     LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );

  const assets = rows.map((row) => assetToView(db, rowToAsset(row)));
  const nextOffset = offset + assets.length < total ? offset + assets.length : null;
  return { assets, total, nextOffset };
}

/**
 * Update mutable asset fields strictly. All fields are validated before any
 * write, so a bad patch never leaves a partial update behind.
 */
export function updateAsset(db: Db, id: string, patch: UpdateAssetPatch): AssetView {
  const existing = getAssetRow(db, id);
  if (!existing) {
    throw new ApiError(404, 'not_found', 'Asset not found.');
  }
  if (!isPlainObject(patch)) {
    throw invalid('Request body must be a JSON object.');
  }
  const allowed = ['name', 'favorite', 'folderId', 'tags'] as const;
  for (const key of Object.keys(patch)) {
    if (!(allowed as readonly string[]).includes(key)) {
      throw invalid(`Unknown field "${key}".`);
    }
  }

  const sets: string[] = [];
  const params: SqlParam[] = [];
  if (hasOwn(patch, 'name')) {
    const name = parseStrictName(patch.name);
    sets.push('name = ?');
    params.push(name);
  }
  if (hasOwn(patch, 'favorite')) {
    if (typeof patch.favorite !== 'boolean') {
      throw invalid('favorite must be a boolean.');
    }
    sets.push('favorite = ?');
    params.push(patch.favorite ? 1 : 0);
  }
  if (hasOwn(patch, 'folderId')) {
    const folderId = parseFolderId(db, patch.folderId);
    sets.push('folder_id = ?');
    params.push(folderId);
  }
  if (hasOwn(patch, 'tags')) {
    const tags = parseTags(patch.tags);
    sets.push('tags_json = ?');
    params.push(JSON.stringify(tags));
  }

  if (sets.length > 0) {
    db.run(`UPDATE assets SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  }
  return getAssetView(db, id)!;
}

/** Remove the asset row and its media file (file removal is best effort). */
export async function deleteAsset(db: Db, dataDir: string, id: string): Promise<void> {
  const row = getAssetRow(db, id);
  if (!row) {
    throw new ApiError(404, 'not_found', 'Asset not found.');
  }
  db.transaction(() => {
    db.run('DELETE FROM assets WHERE id = ?', id);
    pruneCharacterReferences(db, id);
  });
  await deleteMediaFile(dataDir, row.path);
}
