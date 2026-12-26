import { ApiError } from '../../shared/errors.ts';
import type { Db } from '../db.ts';
import type { EventHub } from '../events.ts';
import { readJsonBody, sendJson } from '../lib/http.ts';
import type { Router } from '../lib/router.ts';
import {
  createFolder,
  deleteFolder,
  listFolders,
  updateFolder,
} from '../stores/folders.ts';

function asBodyObject(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new ApiError(400, 'invalid_request', `Unknown field "${key}".`);
    }
  }
  return record;
}

export function registerFoldersRoutes(router: Router, db: Db, events: EventHub): void {
  router.add('GET', '/api/folders', (_req, res) => {
    sendJson(res, 200, { folders: listFolders(db) });
  });

  router.add('POST', '/api/folders', async (req, res) => {
    const body = asBodyObject(await readJsonBody(req), ['name', 'parentId']);
    const folder = createFolder(db, {
      name: body.name as string,
      parentId: body.parentId as string | null | undefined,
    });
    events.publish({ type: 'folders.updated' });
    sendJson(res, 201, { folder });
  });

  router.add('PATCH', '/api/folders/:id', async (req, res, ctx) => {
    const id = ctx.params.id ?? '';
    const body = asBodyObject(await readJsonBody(req), ['name', 'parentId']);
    const patch: { name?: string; parentId?: string | null } = {};
    if (Object.prototype.hasOwnProperty.call(body, 'name')) {
      patch.name = body.name as string;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'parentId')) {
      patch.parentId = body.parentId as string | null;
    }
    const folder = updateFolder(db, id, patch);
    events.publish({ type: 'folders.updated' });
    sendJson(res, 200, { folder });
  });

  router.add('DELETE', '/api/folders/:id', (_req, res, ctx) => {
    deleteFolder(db, ctx.params.id ?? '');
    events.publish({ type: 'folders.updated' });
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  });
}
