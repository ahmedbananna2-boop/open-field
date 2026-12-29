import {
  CHARACTER_DESCRIPTION_MAX,
  CHARACTER_NAME_MAX,
  CHARACTER_REFERENCE_MAX,
  normalizeCharacterDescription,
  normalizeCharacterName,
} from '../../shared/characters.ts';
import { ApiError } from '../../shared/errors.ts';
import { LOOKS_BY_ID } from '../../shared/presets.ts';
import type { Character, CharacterReference } from '../../shared/types.ts';
import type { Db } from '../db.ts';
import { newId } from '../lib/ids.ts';

interface CharacterRow {
  id: string;
  name: string;
  description: string;
  reference_asset_ids_json: string;
  default_look_id: string | null;
  created_at: string;
  updated_at: string;
}

interface AssetNameRow {
  id: string;
  name: string;
  kind: string;
}

const CHARACTER_COLUMNS =
  'id, name, description, reference_asset_ids_json, default_look_id, created_at, updated_at';

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function notFound(): ApiError {
  return new ApiError(404, 'not_found', 'Character not found.');
}

function parseName(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalid('name must be a string.');
  }
  const cleaned = normalizeCharacterName(value);
  if (cleaned.length === 0) {
    throw invalid('name must not be empty.');
  }
  if ([...cleaned].length > CHARACTER_NAME_MAX) {
    throw invalid(`name must be at most ${CHARACTER_NAME_MAX} characters.`);
  }
  return cleaned;
}

function parseDescription(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalid('description must be a string.');
  }
  const cleaned = normalizeCharacterDescription(value);
  if (cleaned.length === 0) {
    throw invalid('description must not be empty.');
  }
  if ([...cleaned].length > CHARACTER_DESCRIPTION_MAX) {
    throw invalid(`description must be at most ${CHARACTER_DESCRIPTION_MAX} characters.`);
  }
  return cleaned;
}

function parseReferenceAssetIds(db: Db, value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw invalid('referenceAssetIds must be an array of asset ids.');
  }
  if (value.length < 1 || value.length > CHARACTER_REFERENCE_MAX) {
    throw invalid(
      `referenceAssetIds must contain between 1 and ${CHARACTER_REFERENCE_MAX} asset ids.`,
    );
  }
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw invalid('referenceAssetIds must contain only non-empty strings.');
    }
    ids.push(entry);
  }
  if (new Set(ids).size !== ids.length) {
    throw invalid('referenceAssetIds must be unique.');
  }
  for (const id of ids) {
    const asset = db.get<AssetNameRow>('SELECT id, name, kind FROM assets WHERE id = ?', id);
    if (!asset || asset.kind !== 'image') {
      throw invalid('referenceAssetIds must refer to existing image assets.');
    }
  }
  return ids;
}

function parseDefaultLookId(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || !LOOKS_BY_ID[value]) {
    throw invalid('defaultLookId must be null or a built-in look id.');
  }
  return value;
}

function parseStoredIds(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return parsed;
    }
  } catch {
    // Fall through to an empty list for corrupt rows.
  }
  return [];
}

function rowToCharacter(db: Db, row: CharacterRow): Character {
  const referenceAssetIds = parseStoredIds(row.reference_asset_ids_json);
  const references: CharacterReference[] = [];
  if (referenceAssetIds.length > 0) {
    const placeholders = referenceAssetIds.map(() => '?').join(', ');
    const assets = db.all<AssetNameRow>(
      `SELECT id, name, kind FROM assets WHERE id IN (${placeholders})`,
      ...referenceAssetIds,
    );
    const imagesById = new Map(
      assets.filter((asset) => asset.kind === 'image').map((asset) => [asset.id, asset]),
    );
    for (const assetId of referenceAssetIds) {
      const asset = imagesById.get(assetId);
      if (!asset) {
        continue;
      }
      references.push({
        assetId: asset.id,
        name: asset.name,
        url: `/api/assets/${asset.id}/file`,
      });
    }
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    referenceAssetIds,
    references,
    defaultLookId: row.default_look_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getCharacterRow(db: Db, id: string): CharacterRow | undefined {
  return db.get<CharacterRow>(`SELECT ${CHARACTER_COLUMNS} FROM characters WHERE id = ?`, id);
}

export function listCharacters(db: Db): Character[] {
  const rows = db.all<CharacterRow>(
    `SELECT ${CHARACTER_COLUMNS} FROM characters ORDER BY created_at ASC, rowid ASC`,
  );
  return rows.map((row) => rowToCharacter(db, row));
}

export function getCharacter(db: Db, id: string): Character | null {
  const row = getCharacterRow(db, id);
  return row ? rowToCharacter(db, row) : null;
}

export function createCharacter(
  db: Db,
  input: {
    name: unknown;
    description: unknown;
    referenceAssetIds: unknown;
    defaultLookId?: unknown;
  },
): Character {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw invalid('Character input must be an object.');
  }
  const name = parseName(input.name);
  const description = parseDescription(input.description);
  const referenceAssetIds = parseReferenceAssetIds(db, input.referenceAssetIds);
  const defaultLookId = parseDefaultLookId(input.defaultLookId);
  const id = newId('char');
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO characters
      (id, name, description, reference_asset_ids_json, default_look_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    name,
    description,
    JSON.stringify(referenceAssetIds),
    defaultLookId,
    now,
    now,
  );
  return getCharacter(db, id)!;
}

export function updateCharacter(
  db: Db,
  id: string,
  patch: {
    name?: unknown;
    description?: unknown;
    referenceAssetIds?: unknown;
    defaultLookId?: unknown;
  },
): Character {
  const row = getCharacterRow(db, id);
  if (!row) {
    throw notFound();
  }
  const has = (key: keyof typeof patch): boolean =>
    Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== undefined;
  const name = has('name') ? parseName(patch.name) : row.name;
  const description = has('description') ? parseDescription(patch.description) : row.description;
  const referenceAssetIds = has('referenceAssetIds')
    ? parseReferenceAssetIds(db, patch.referenceAssetIds)
    : parseStoredIds(row.reference_asset_ids_json);
  const defaultLookId = has('defaultLookId')
    ? parseDefaultLookId(patch.defaultLookId)
    : row.default_look_id;
  const now = new Date().toISOString();
  db.run(
    `UPDATE characters
        SET name = ?, description = ?, reference_asset_ids_json = ?, default_look_id = ?, updated_at = ?
      WHERE id = ?`,
    name,
    description,
    JSON.stringify(referenceAssetIds),
    defaultLookId,
    now,
    id,
  );
  return getCharacter(db, id)!;
}

export function deleteCharacter(db: Db, id: string): void {
  const result = db.run('DELETE FROM characters WHERE id = ?', id);
  if (result.changes === 0) {
    throw notFound();
  }
}

/** Remove an asset id from every character that lists it, updating their timestamps. */
export function pruneCharacterReferences(db: Db, assetId: string): void {
  const rows = db.all<CharacterRow>(
    'SELECT id, reference_asset_ids_json FROM characters',
  );
  let now: string | null = null;
  for (const row of rows) {
    const ids = parseStoredIds(row.reference_asset_ids_json);
    if (!ids.includes(assetId)) {
      continue;
    }
    const next = ids.filter((id) => id !== assetId);
    if (now === null) {
      now = new Date().toISOString();
    }
    db.run(
      'UPDATE characters SET reference_asset_ids_json = ?, updated_at = ? WHERE id = ?',
      JSON.stringify(next),
      now,
      row.id,
    );
  }
}
