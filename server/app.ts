import type { IncomingMessage, ServerResponse } from 'node:http';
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
import { createJobManager } from './jobs/queue.ts';
import type { JobOptions } from './jobs/queue.ts';
import { registerAssetsRoutes } from './routes/assets.ts';
import { registerCharactersRoutes } from './routes/characters.ts';
import { registerCompileRoutes } from './routes/compile.ts';
import { registerConnectionsRoutes } from './routes/connections.ts';
import { registerEnhanceRoutes } from './routes/enhance.ts';
import { registerFoldersRoutes } from './routes/folders.ts';
import { registerGenerationsRoutes } from './routes/generations.ts';
import { registerMetaRoutes } from './routes/meta.ts';
import { registerSettingsRoutes } from './routes/settings.ts';

export type OpenFieldApp = ((req: IncomingMessage, res: ServerResponse) => void) & {
  close(): Promise<void>;
};

export interface AppDeps {
  config: Config;
  db: Db;
  events: EventHub;
  registry?: AdapterRegistry;
  jobs?: JobOptions;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
  now?: () => number;
}

/**
 * Build the Open Field HTTP request listener.
 *
 * Wires Host/bearer security, the JSON error envelope, `GET /api/health`,
 * SSE `GET /api/events`, static/SPA serving, the registered `/api/*` routes,
 * and the persistent job manager. `close()` stops timers, aborts in-flight
 * provider calls, and waits for the shutdown grace window.
 */
export function createApp(deps: AppDeps): OpenFieldApp {
  const { config, db, events } = deps;
  const registry = deps.registry ?? createAdapterRegistry();
  const logger = deps.logger ?? console;
  const router = createRouter();
  const manager = createJobManager({
    db,
    events,
    registry,
    logger,
    dataDir: config.dataDir,
    maxMediaBytes: config.maxMediaBytes,
    options: deps.jobs,
    now: deps.now,
  });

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
  registerCharactersRoutes(router, db);
  registerCompileRoutes(router, db, registry, config.dataDir);
  registerEnhanceRoutes(router, db, registry);
  registerGenerationsRoutes(router, db, registry, manager, config.dataDir, deps.now);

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

  manager.start();

  const handler: ((req: IncomingMessage, res: ServerResponse) => void) = (req, res) => {
    void handle(req, res);
  };
  return Object.assign(handler, {
    close: () => manager.stop(),
  });
}
