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
import { summarizeUsage } from '../../shared/usage.ts';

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

  router.add('GET', '/api/generations/usage', (_req, res) => {
    const rows = db.all<{
      status: string;
      cost_estimate_usd: number | null;
      cost_actual_usd: number | null;
      compiled_json: string | null;
    }>(
      'SELECT status, cost_estimate_usd, cost_actual_usd, compiled_json FROM generations',
    );
    const items = rows.map((row) => {
      let adapter = '';
      let basis: string | null = null;
      let usd: number | null = null;
      if (row.compiled_json) {
        try {
          const parsed = JSON.parse(row.compiled_json) as {
            target?: { adapter?: unknown };
            estimate?: { basis?: unknown; usd?: unknown };
          };
          if (typeof parsed?.target?.adapter === 'string') {
            adapter = parsed.target.adapter;
          }
          if (typeof parsed?.estimate?.basis === 'string') {
            basis = parsed.estimate.basis;
          }
          if (typeof parsed?.estimate?.usd === 'number' && Number.isFinite(parsed.estimate.usd)) {
            usd = parsed.estimate.usd;
          }
        } catch {
          // Ignore malformed compiled reports; treat as unknown adapter/estimate.
        }
      }
      return {
        status: row.status,
        costActualUsd: row.cost_actual_usd,
        costEstimateUsd: row.cost_estimate_usd,
        compiled: {
          target: { adapter },
          estimate: { basis, usd },
        },
      };
    });
    sendJson(res, 200, { summary: summarizeUsage(items) });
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
