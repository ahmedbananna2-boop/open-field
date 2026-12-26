import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import {
  createFolder,
  deleteFolder,
  listFolders,
  updateFolder,
} from '../../server/stores/folders.ts';

let tempDir = '';
let db: Db;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'open-field-folders-'));
  db = openDatabase(path.join(tempDir, 'open-field.db'));
});

afterEach(() => {
  db.close();
  rmSync(tempDir, { recursive: true, force: true });
});

function expectError(fn: () => unknown, status: number, code: string): ApiError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ApiError, `expected ApiError, got ${String(error)}`);
    assert.strictEqual(error.status, status);
    assert.strictEqual(error.code, code);
    return error;
  }
  assert.fail('expected function to throw');
}

function insertRawAsset(id: string, folderId: string | null): void {
  db.run(
    `INSERT INTO assets
      (id, kind, mime, ext, path, bytes, sha256, source, name, folder_id, tags_json, meta_json, created_at)
     VALUES (?, 'image', 'image/png', 'png', ?, 1, 'abc', 'upload', 'Raw', ?, '[]', '{}', '2026-01-01T00:00:00.000Z')`,
    id,
    `${id}.png`,
    folderId,
  );
}

test('create nested folders, list them, and rename', () => {
  const root = createFolder(db, { name: '  Portraits  ' });
  assert.match(root.id, /^fld_/);
  assert.strictEqual(root.name, 'Portraits');
  assert.strictEqual(root.parentId, null);
  assert.ok(Number.isFinite(Date.parse(root.createdAt)));

  const child = createFolder(db, { name: 'Studio', parentId: root.id });
  assert.strictEqual(child.parentId, root.id);
  const grandchild = createFolder(db, { name: '2026', parentId: child.id });
  assert.strictEqual(grandchild.parentId, child.id);

  const folders = listFolders(db);
  assert.deepEqual(
    folders.map((folder) => ({ id: folder.id, name: folder.name, parentId: folder.parentId })),
    [
      { id: root.id, name: 'Portraits', parentId: null },
      { id: child.id, name: 'Studio', parentId: root.id },
      { id: grandchild.id, name: '2026', parentId: child.id },
    ],
  );

  const renamed = updateFolder(db, child.id, { name: 'On Location' });
  assert.strictEqual(renamed.name, 'On Location');
  assert.strictEqual(renamed.parentId, root.id);
  assert.strictEqual(listFolders(db).find((folder) => folder.id === child.id)?.name, 'On Location');

  const moved = updateFolder(db, grandchild.id, { parentId: root.id });
  assert.strictEqual(moved.parentId, root.id);
  assert.strictEqual(moved.name, '2026');

  const movedToRoot = updateFolder(db, grandchild.id, { parentId: null });
  assert.strictEqual(movedToRoot.parentId, null);
});

test('folder names reject empty, whitespace-only, and names over 80 characters', () => {
  expectError(() => createFolder(db, { name: '' }), 400, 'invalid_request');
  expectError(() => createFolder(db, { name: '   ' }), 400, 'invalid_request');
  expectError(() => createFolder(db, { name: 'a'.repeat(81) }), 400, 'invalid_request');
  expectError(() => createFolder(db, { name: 123 as unknown as string }), 400, 'invalid_request');

  const edge = createFolder(db, { name: 'b'.repeat(80) });
  assert.strictEqual(edge.name.length, 80);
  const renamed = updateFolder(db, edge.id, { name: 'ok' });
  expectError(() => updateFolder(db, renamed.id, { name: '' }), 400, 'invalid_request');
  expectError(() => updateFolder(db, renamed.id, { name: 'c'.repeat(81) }), 400, 'invalid_request');
});

test('missing parents and cycles are rejected with invalid_request', () => {
  expectError(() => createFolder(db, { name: 'Orphan', parentId: 'fld_missing' }), 400, 'invalid_request');
  const a = createFolder(db, { name: 'A' });
  expectError(() => updateFolder(db, a.id, { parentId: 'fld_missing' }), 400, 'invalid_request');
  expectError(() => updateFolder(db, a.id, { parentId: a.id }), 400, 'invalid_request');
  const b = createFolder(db, { name: 'B', parentId: a.id });
  expectError(() => updateFolder(db, a.id, { parentId: b.id }), 400, 'invalid_request');
  expectError(() => updateFolder(db, a.id, { parentId: a.id }), 400, 'invalid_request');
  // The tree is unchanged after rejected moves.
  assert.strictEqual(listFolders(db).find((folder) => folder.id === a.id)?.parentId, null);
  assert.strictEqual(listFolders(db).find((folder) => folder.id === b.id)?.parentId, a.id);
  expectError(() => updateFolder(db, 'fld_missing', { name: 'Nope' }), 404, 'not_found');
  expectError(() => deleteFolder(db, 'fld_missing'), 404, 'not_found');
});

test('deleting a middle folder re-parents children and keeps assets', () => {
  const root = createFolder(db, { name: 'Root' });
  const middle = createFolder(db, { name: 'Middle', parentId: root.id });
  const leaf = createFolder(db, { name: 'Leaf', parentId: middle.id });
  const other = createFolder(db, { name: 'Other' });
  insertRawAsset('ast_in_middle', middle.id);
  insertRawAsset('ast_in_leaf', leaf.id);
  insertRawAsset('ast_in_root', root.id);
  insertRawAsset('ast_elsewhere', other.id);

  deleteFolder(db, middle.id);

  const remaining = listFolders(db);
  assert.equal(remaining.some((folder) => folder.id === middle.id), false);
  assert.strictEqual(remaining.find((folder) => folder.id === leaf.id)?.parentId, root.id);
  assert.strictEqual(remaining.find((folder) => folder.id === root.id)?.parentId, null);

  const folderOf = (id: string) =>
    db.get<{ folder_id: string | null }>('SELECT folder_id FROM assets WHERE id = ?', id)?.folder_id;
  assert.strictEqual(folderOf('ast_in_middle'), null);
  assert.strictEqual(folderOf('ast_in_leaf'), leaf.id);
  assert.strictEqual(folderOf('ast_in_root'), root.id);
  assert.strictEqual(folderOf('ast_elsewhere'), other.id);
  // All four asset rows still exist.
  const count = db.get<{ count: number }>('SELECT COUNT(*) AS count FROM assets')?.count;
  assert.strictEqual(count, 4);

  // Deleting a top-level folder moves its children to root (null) and clears assets.
  deleteFolder(db, root.id);
  assert.strictEqual(listFolders(db).find((folder) => folder.id === leaf.id)?.parentId, null);
  assert.strictEqual(folderOf('ast_in_root'), null);
  assert.strictEqual(folderOf('ast_in_leaf'), leaf.id);
});
