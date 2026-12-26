import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { ApiError } from '../shared/errors.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { writeSse, type EventHub } from './events.ts';
import {
  assertAuthorized,
  assertHostAllowed,
  requestSecrets,
  sendApiError,
  sendJson,
  serveStatic,
} from './lib/http.ts';
import { createRouter } from './lib/router.ts';
import { createAdapterRegistry, type AdapterRegistry } from './adapters/registry.ts';
import { registerAssetsRoutes } from './routes/assets.ts';
import { registerCompileRoutes } from './routes/compile.ts';
import { registerConnectionsRoutes } from './routes/connections.ts';
import { registerFoldersRoutes } from './routes/folders.ts';
import { registerMetaRoutes } from './routes/meta.ts';
import { registerSettingsRoutes } from './routes/settings.ts';

export interface AppDeps {
  config: Config;
  db: Db;
  events: EventHub;
  registry?: AdapterRegistry;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

/**
 * Build the Open Field HTTP request listener.
 *
 * Wires Host/bearer security, the JSON error envelope, `GET /api/health`,
 * SSE `GET /api/events`, static/SPA serving, and the registered `/api/*`
 * routes (connections, settings, meta, assets/uploads, folders). Asset media
 * is served by `GET/HEAD /api/assets/:id/file` through `serveAssetFile`.
 */
export function createApp(deps: AppDeps): RequestListener {
  const { config, db, events } = deps;
  const registry = deps.registry ?? createAdapterRegistry();
  const logger = deps.logger ?? console;
  const router = createRouter();

  router.add('GET', '/api/health', (_req, res) => {
    // Touch the database so health reflects a usable connection.
    db.raw.prepare('SELECT 1').get();
    sendJson(res, 200, { ok: true, version: config.version, demo: false });
  });

  router.add('GET', '/api/events', (_req, res) => {
    writeSse(res, events);
  });

  registerConnectionsRoutes(router, db, events, registry);
  registerSettingsRoutes(router, db);
  registerMetaRoutes(router, config);
  registerAssetsRoutes(router, db, events, config);
  registerFoldersRoutes(router, db, events);
  registerCompileRoutes(router, db, registry, config.dataDir);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://localhost');
      } catch {
        throw new ApiError(400, 'invalid_request', 'Malformed request URL.');
      }

      assertHostAllowed(req, config);

      const pathname = url.pathname;
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        assertAuthorized(req, config);
        await router.handle(req, res, url, () => {
          throw new ApiError(404, 'not_found', 'Not found');
        });
        return;
      }

      const handled = await serveStatic(req, res, url, config.staticDir);
      if (!handled) {
        throw new ApiError(404, 'not_found', 'Not found');
      }
    } catch (error) {
      sendApiError(req, res, error, { secrets: requestSecrets(req, config), logger });
    }
  }

  return (req, res) => {
    void handle(req, res);
  };
}
