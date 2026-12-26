import { ApiError } from '../../shared/errors.ts';
import type { AdapterRegistry } from '../adapters/registry.ts';
import { prepareGeneration } from '../compiler/service.ts';
import type { Db } from '../db.ts';
import { readJsonBody, sendJson } from '../lib/http.ts';
import type { Router } from '../lib/router.ts';

export function registerCompileRoutes(
  router: Router,
  db: Db,
  registry: AdapterRegistry,
  dataDir: string,
): void {
  router.add('POST', '/api/compile/preview', async (req, res) => {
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
    const prepared = prepareGeneration(dataDir, db, registry, record.intent);
    sendJson(res, 200, { report: prepared.report, intent: prepared.normalized });
  });
}
