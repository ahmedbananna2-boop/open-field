import { ApiError } from '../../shared/errors.ts';
import type { AdapterRegistry } from '../adapters/registry.ts';
import { prepareGeneration } from '../compiler/service.ts';
import type { Db } from '../db.ts';
import type { JobManager } from '../jobs/queue.ts';
import { readJsonBody, sendJson } from '../lib/http.ts';
import type { Router } from '../lib/router.ts';
import {
  createGeneration,
  getGenerationView,
  listGenerationViews,
} from '../stores/generations.ts';

export function registerGenerationsRoutes(
  router: Router,
  db: Db,
  registry: AdapterRegistry,
  manager: JobManager,
  dataDir: string,
  now: () => number = Date.now,
): void {
  const nowIso = (): string => new Date(now()).toISOString();

  router.add('POST', '/api/generations', async (req, res) => {
    const body = await readJsonBody(req);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
    }
    const record = body as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key !== 'intent') {
        throw new ApiError(400, 'invalid_request', `Unknown field "${key}".`);
      }
    }
    if (!Object.prototype.hasOwnProperty.call(record, 'intent')) {
      throw new ApiError(400, 'invalid_request', 'intent is required.');
    }

    const prepared = prepareGeneration(dataDir, db, registry, record.intent, nowIso());
    const id = createGeneration(db, prepared.normalized, prepared.report, nowIso());
    const generation = getGenerationView(db, id);
    if (!generation) {
      throw new ApiError(500, 'internal_error', 'Could not create the generation.');
    }
    manager.kick();
    sendJson(res, 201, { generation });
  });

  router.add('GET', '/api/generations', (_req, res, ctx) => {
    const params = ctx.url.searchParams;
    const result = listGenerationViews(db, {
      status: params.get('status') ?? undefined,
      kind: params.get('kind') ?? undefined,
      active: params.get('active') ?? undefined,
      limit: params.get('limit') ?? undefined,
      offset: params.get('offset') ?? undefined,
    });
    sendJson(res, 200, result);
  });

  router.add('GET', '/api/generations/:id', (_req, res, ctx) => {
    const generation = getGenerationView(db, ctx.params.id ?? '');
    if (!generation) {
      throw new ApiError(404, 'not_found', 'Generation not found.');
    }
    sendJson(res, 200, { generation });
  });

  router.add('POST', '/api/generations/:id/cancel', (_req, res, ctx) => {
    const generation = manager.cancel(ctx.params.id ?? '');
    sendJson(res, 200, { generation });
  });

  router.add('POST', '/api/generations/:id/retry', (_req, res, ctx) => {
    const generation = manager.retry(ctx.params.id ?? '');
    sendJson(res, 200, { generation });
  });
}
