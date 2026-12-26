import type { Router } from '../lib/router.ts';
import type { Db } from '../db.ts';
import type { EventHub } from '../events.ts';
import { readJsonBody, sendJson } from '../lib/http.ts';
import { ApiError } from '../../shared/errors.ts';
import { sanitizeCapabilityOverrides } from '../../shared/capabilities.ts';
import { redactSecrets } from '../lib/redact.ts';
import { createAdapterRegistry, type AdapterRegistry } from '../adapters/registry.ts';
import type { ConnectionTestResult, DiscoveryResult } from '../adapters/types.ts';
import {
  createConnection,
  deleteConnection,
  getConnection,
  getConnectionSecret,
  listConnections,
  updateConnection,
  type ConnectionSecret,
  type CreateConnectionInput,
  type UpdateConnectionPatch,
} from '../stores/connections.ts';
import {
  listModelRecords,
  replaceDiscoveredModels,
  setModelOverrides,
} from '../stores/models.ts';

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

function connectionSecrets(connection: ConnectionSecret): string[] {
  const secrets: string[] = [];
  if (connection.apiKey) {
    secrets.push(connection.apiKey);
  }
  for (const value of Object.values(connection.headers)) {
    if (value) {
      secrets.push(value);
    }
  }
  return secrets;
}

function testFailure(error: unknown, secrets: string[]): ConnectionTestResult {
  if (error instanceof ApiError) {
    return {
      ok: false,
      code: error.code,
      message: redactSecrets(error.message, secrets),
    };
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return {
      ok: false,
      code: 'provider_timeout',
      message: 'Connection test timed out.',
    };
  }
  const message =
    error instanceof Error && error.message.length > 0
      ? redactSecrets(error.message, secrets)
      : 'Could not reach the provider.';
  return { ok: false, code: 'connection_failed', message };
}

export function registerConnectionsRoutes(
  router: Router,
  db: Db,
  events: EventHub,
  registry: AdapterRegistry = createAdapterRegistry(),
): void {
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

  router.add('POST', '/api/connections/:id/test', async (_req, res, ctx) => {
    const connection = getConnectionSecret(db, ctx.params.id ?? '');
    if (!connection) {
      throw new ApiError(404, 'not_found', 'Connection not found.');
    }
    const adapter = registry.get(connection.adapter);
    const secrets = connectionSecrets(connection);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    timer.unref();
    let result: ConnectionTestResult;
    try {
      const timedOut = new Promise<ConnectionTestResult>((resolve) => {
        controller.signal.addEventListener(
          'abort',
          () => {
            resolve({
              ok: false,
              code: 'provider_timeout',
              message: 'Connection test timed out.',
            });
          },
          { once: true },
        );
      });
      result = await Promise.race([
        adapter.testConnection(connection, controller.signal),
        timedOut,
      ]);
    } catch (error) {
      result = testFailure(error, secrets);
    } finally {
      clearTimeout(timer);
    }
    const safeResult: ConnectionTestResult =
      typeof result.message === 'string'
        ? { ...result, message: redactSecrets(result.message, secrets) }
        : { ...result };
    sendJson(res, 200, { result: safeResult });
  });

  router.add('POST', '/api/connections/:id/sync', async (_req, res, ctx) => {
    const id = ctx.params.id ?? '';
    const connection = getConnectionSecret(db, id);
    if (!connection) {
      throw new ApiError(404, 'not_found', 'Connection not found.');
    }
    const adapter = registry.get(connection.adapter);
    const secrets = connectionSecrets(connection);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    timer.unref();
    let discovery: DiscoveryResult;
    try {
      discovery = await adapter.discoverModels(connection, controller.signal);
    } catch (error) {
      if (error instanceof ApiError) {
        throw new ApiError(
          error.status,
          error.code,
          redactSecrets(error.message, secrets),
          error.details,
          error.retryable,
        );
      }
      if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw new ApiError(504, 'provider_timeout', 'Model discovery timed out.');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }

    const nowIso = new Date().toISOString();
    const models = db.transaction(() => {
      const records = replaceDiscoveredModels(db, id, discovery.models, nowIso);
      db.run('UPDATE connections SET last_sync_at = ? WHERE id = ?', nowIso, id);
      return records;
    });
    events.publish({ type: 'connection.updated', connectionId: id });
    sendJson(res, 200, {
      models,
      warnings: discovery.warnings.map((warning) => redactSecrets(warning, secrets)),
      lastSyncAt: nowIso,
    });
  });

  router.add('GET', '/api/connections/:id/models', (_req, res, ctx) => {
    const id = ctx.params.id ?? '';
    if (!getConnection(db, id)) {
      throw new ApiError(404, 'not_found', 'Connection not found.');
    }
    sendJson(res, 200, { models: listModelRecords(db, id) });
  });

  router.add('PATCH', '/api/connections/:id/models/:modelId', async (req, res, ctx) => {
    const connectionId = ctx.params.id ?? '';
    const modelId = ctx.params.modelId ?? '';
    if (!getConnection(db, connectionId)) {
      throw new ApiError(404, 'not_found', 'Connection not found.');
    }
    const body = asBodyObject(await readJsonBody(req));
    for (const key of Object.keys(body)) {
      if (key !== 'overrides') {
        throw new ApiError(400, 'invalid_request', `Unknown field "${key}".`);
      }
    }
    if (!has(body, 'overrides')) {
      throw new ApiError(400, 'invalid_request', 'overrides is required.');
    }
    const overrides = sanitizeCapabilityOverrides(body.overrides);
    const model = setModelOverrides(db, connectionId, modelId, overrides);
    events.publish({ type: 'connection.updated', connectionId });
    sendJson(res, 200, { model });
  });

  router.add('POST', '/api/connections/:id/models/:modelId/reset', (_req, res, ctx) => {
    const connectionId = ctx.params.id ?? '';
    const modelId = ctx.params.modelId ?? '';
    if (!getConnection(db, connectionId)) {
      throw new ApiError(404, 'not_found', 'Connection not found.');
    }
    const model = setModelOverrides(db, connectionId, modelId, null);
    events.publish({ type: 'connection.updated', connectionId });
    sendJson(res, 200, { model });
  });
}
