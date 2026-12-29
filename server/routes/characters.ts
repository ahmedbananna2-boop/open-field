import { ApiError } from '../../shared/errors.ts';
import type { Db } from '../db.ts';
import { readJsonBody, sendJson } from '../lib/http.ts';
import type { Router } from '../lib/router.ts';
import {
  createCharacter,
  deleteCharacter,
  getCharacter,
  listCharacters,
  updateCharacter,
} from '../stores/characters.ts';

const ALLOWED_FIELDS = ['name', 'description', 'referenceAssetIds', 'defaultLookId'] as const;

function asBodyObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(ALLOWED_FIELDS as readonly string[]).includes(key)) {
      throw new ApiError(400, 'invalid_request', `Unknown field "${key}".`);
    }
  }
  return record;
}

function has(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

export function registerCharactersRoutes(router: Router, db: Db): void {
  router.add('GET', '/api/characters', (_req, res) => {
    sendJson(res, 200, { characters: listCharacters(db) });
  });

  router.add('GET', '/api/characters/:id', (_req, res, ctx) => {
    const character = getCharacter(db, ctx.params.id ?? '');
    if (!character) {
      throw new ApiError(404, 'not_found', 'Character not found.');
    }
    sendJson(res, 200, { character });
  });

  router.add('POST', '/api/characters', async (req, res) => {
    const body = asBodyObject(await readJsonBody(req));
    const character = createCharacter(db, {
      name: body.name,
      description: body.description,
      referenceAssetIds: body.referenceAssetIds,
      ...(has(body, 'defaultLookId') ? { defaultLookId: body.defaultLookId } : {}),
    });
    sendJson(res, 201, { character });
  });

  router.add('PATCH', '/api/characters/:id', async (req, res, ctx) => {
    const id = ctx.params.id ?? '';
    const body = asBodyObject(await readJsonBody(req));
    const patch: {
      name?: unknown;
      description?: unknown;
      referenceAssetIds?: unknown;
      defaultLookId?: unknown;
    } = {};
    for (const field of ALLOWED_FIELDS) {
      if (has(body, field)) {
        patch[field] = body[field];
      }
    }
    const character = updateCharacter(db, id, patch);
    sendJson(res, 200, { character });
  });

  router.add('DELETE', '/api/characters/:id', (_req, res, ctx) => {
    deleteCharacter(db, ctx.params.id ?? '');
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  });
}
