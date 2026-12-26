import type { Router } from '../lib/router.ts';
import type { Db } from '../db.ts';
import type { EventHub } from '../events.ts';
import { readJsonBody, sendJson } from '../lib/http.ts';
import { ApiError } from '../../shared/errors.ts';
import {
  createConnection,
  deleteConnection,
  getConnection,
  listConnections,
  updateConnection,
  type CreateConnectionInput,
  type UpdateConnectionPatch,
} from '../stores/connections.ts';

function asBodyObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

function has(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

function buildCreateInput(body: Record<string, unknown>): CreateConnectionInput {
  const input: Record<string, unknown> = { adapter: body.adapter };
  for (const key of ['name', 'baseUrl', 'apiKey', 'headers', 'enabled', 'routingPriority', 'concurrency']) {
    if (has(body, key)) {
      input[key] = body[key];
    }
  }
  return input as unknown as CreateConnectionInput;
}

function buildUpdatePatch(body: Record<string, unknown>): UpdateConnectionPatch {
  const patch: Record<string, unknown> = {};
  for (const key of ['name', 'adapter', 'baseUrl', 'apiKey', 'headers', 'enabled', 'routingPriority', 'concurrency']) {
    if (has(body, key)) {
      patch[key] = body[key];
    }
  }
  return patch as unknown as UpdateConnectionPatch;
}

export function registerConnectionsRoutes(router: Router, db: Db, events: EventHub): void {
  router.add('GET', '/api/connections', (_req, res) => {
    sendJson(res, 200, { connections: listConnections(db) });
  });

  router.add('POST', '/api/connections', async (req, res) => {
    const body = asBodyObject(await readJsonBody(req));
    const connection = createConnection(db, buildCreateInput(body));
    events.publish({ type: 'connection.updated', connectionId: connection.id });
    sendJson(res, 201, { connection });
  });

  router.add('GET', '/api/connections/:id', (_req, res, ctx) => {
    const connection = getConnection(db, ctx.params.id ?? '');
    if (!connection) {
      throw new ApiError(404, 'not_found', 'Connection not found.');
    }
    sendJson(res, 200, { connection });
  });

  router.add('PATCH', '/api/connections/:id', async (req, res, ctx) => {
    const id = ctx.params.id ?? '';
    const body = asBodyObject(await readJsonBody(req));
    const connection = updateConnection(db, id, buildUpdatePatch(body));
    events.publish({ type: 'connection.updated', connectionId: connection.id });
    sendJson(res, 200, { connection });
  });

  router.add('DELETE', '/api/connections/:id', (_req, res, ctx) => {
    const id = ctx.params.id ?? '';
    deleteConnection(db, id);
    events.publish({ type: 'connection.updated', connectionId: id });
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  });
}
