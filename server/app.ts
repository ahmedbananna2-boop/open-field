import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import path from 'node:path';
import { ApiError } from '../shared/errors.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { writeSse, type EventHub } from './events.ts';
import { getMediaDir } from './lib/files.ts';
import {
  assertAuthorized,
  assertHostAllowed,
  requestSecrets,
  sendApiError,
  sendJson,
  serveAssetFile,
  serveStatic,
} from './lib/http.ts';
import { createRouter, type RouteHandler } from './lib/router.ts';
import { createAdapterRegistry, type AdapterRegistry } from './adapters/registry.ts';
import { registerConnectionsRoutes } from './routes/connections.ts';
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
 * Task 2 wires the server core only: Host/bearer security, JSON error
 * envelope, `GET /api/health`, SSE `GET /api/events`, and static/SPA serving.
 * Later tasks register their `/api/*` routes on this router (and Task 10 adds
 * `GET/HEAD /api/assets/:id/file` using `serveAssetFile`).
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

  // -------------------------------------------------------------------------
  // Asset file range route. This is the single placeholder spot that Task 10
  // replaces with the real DB-backed asset route (server/routes/assets.ts,
  // using the asset store and resolveMediaPath). Keep GET and HEAD on
  // /api/assets/:id/file and `serveAssetFile` as the response helper.
  // -------------------------------------------------------------------------
  const serveAssetFileRoute: RouteHandler = async (req, res, ctx) => {
    const row = db.get<{ path: string; mime: string; name: string; ext: string }>(
      'SELECT path, mime, name, ext FROM assets WHERE id = ?',
      ctx.params.id ?? '',
    );
    if (!row) {
      throw new ApiError(404, 'not_found', 'Asset not found.');
    }
    const mediaDir = path.resolve(getMediaDir(config.dataDir));
    const filePath = path.resolve(mediaDir, row.path);
    if (filePath === mediaDir || !filePath.startsWith(mediaDir + path.sep)) {
      throw new ApiError(404, 'not_found', 'Asset not found.');
    }
    await serveAssetFile(req, res, filePath, row.mime, `${row.name}.${row.ext}`, {
      download: ctx.url.searchParams.get('download') === '1',
    });
  };
  router.add('GET', '/api/assets/:id/file', serveAssetFileRoute);
  router.add('HEAD', '/api/assets/:id/file', serveAssetFileRoute);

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
