import { ApiError } from '../../shared/errors.ts';
import type { Folder } from '../../shared/types.ts';
import type { Db } from '../db.ts';
import { newId } from '../lib/ids.ts';

interface FolderRow {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
}

const MAX_NAME_LENGTH = 80;

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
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

function parseName(value: unknown): string {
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

function parseParentId(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalid('parentId must be a non-empty string or null.');
  }
  return value;
}

function rowToFolder(row: FolderRow): Folder {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parent_id,
    createdAt: row.created_at,
  };
}

function getFolderRow(db: Db, id: string): FolderRow | undefined {
  return db.get<FolderRow>(
    'SELECT id, name, parent_id, created_at FROM folders WHERE id = ?',
    id,
  );
}

function assertParentValid(db: Db, parentId: string | null, selfId: string | null): void {
  if (parentId === null) {
    return;
  }
  if (selfId !== null && parentId === selfId) {
    throw invalid('A folder cannot be its own parent.');
  }
  const parent = getFolderRow(db, parentId);
  if (!parent) {
    throw invalid('Parent folder does not exist.');
  }
  if (selfId === null) {
    return;
  }
  // Walk ancestors to reject moves into a descendant (A -> B -> A cycles).
  const seen = new Set<string>();
  let cursor: string | null = parent.parent_id;
  while (cursor !== null) {
    if (cursor === selfId) {
      throw invalid('A folder cannot be moved into one of its descendants.');
    }
    if (seen.has(cursor)) {
      break;
    }
    seen.add(cursor);
    const row = getFolderRow(db, cursor);
    cursor = row ? row.parent_id : null;
  }
}

export function listFolders(db: Db): Folder[] {
  return db
    .all<FolderRow>(
      'SELECT id, name, parent_id, created_at FROM folders ORDER BY created_at ASC, rowid ASC',
    )
    .map(rowToFolder);
}

export function createFolder(
  db: Db,
  input: { name: string; parentId?: string | null },
): Folder {
  const name = parseName(input?.name);
  const parentId = parseParentId(input?.parentId);
  assertParentValid(db, parentId, null);
  const folder: Folder = {
    id: newId('fld'),
    name,
    parentId,
    createdAt: new Date().toISOString(),
  };
  db.transaction(() => {
    db.run(
      'INSERT INTO folders (id, name, parent_id, created_at) VALUES (?, ?, ?, ?)',
      folder.id,
      folder.name,
      folder.parentId,
      folder.createdAt,
    );
  });
  return folder;
}

export function updateFolder(
  db: Db,
  id: string,
  patch: { name?: string; parentId?: string | null },
): Folder {
  const existing = getFolderRow(db, id);
  if (!existing) {
    throw new ApiError(404, 'not_found', 'Folder not found.');
  }
  const hasName = patch !== null && typeof patch === 'object' && Object.prototype.hasOwnProperty.call(patch, 'name');
  const hasParent =
    patch !== null && typeof patch === 'object' && Object.prototype.hasOwnProperty.call(patch, 'parentId');

  const name = hasName ? parseName(patch.name) : existing.name;
  const parentId = hasParent ? parseParentId(patch.parentId) : existing.parent_id;
  assertParentValid(db, parentId, id);

  const folder: Folder = {
    id: existing.id,
    name,
    parentId,
    createdAt: existing.created_at,
  };
  db.transaction(() => {
    db.run('UPDATE folders SET name = ?, parent_id = ? WHERE id = ?', folder.name, folder.parentId, id);
  });
  return folder;
}

/**
 * Delete a folder without touching assets: direct child folders are
 * re-parented to the deleted folder's parent, and assets directly inside the
 * deleted folder become unassigned (`folder_id = NULL`).
 */
export function deleteFolder(db: Db, id: string): void {
  const existing = getFolderRow(db, id);
  if (!existing) {
    throw new ApiError(404, 'not_found', 'Folder not found.');
  }
  db.transaction(() => {
    db.run('UPDATE folders SET parent_id = ? WHERE parent_id = ?', existing.parent_id, id);
    db.run('UPDATE assets SET folder_id = NULL WHERE folder_id = ?', id);
    db.run('DELETE FROM folders WHERE id = ?', id);
  });
}
