import { ApiError } from '../../shared/errors.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import type { EventHub } from '../events.ts';
import { readJsonBody, readRawBody, sendJson, serveAssetFile } from '../lib/http.ts';
import { resolveMediaPath } from '../lib/files.ts';
import type { RouteHandler, Router } from '../lib/router.ts';
import {
  createAsset,
  deleteAsset,
  getAssetRow,
  getAssetView,
  listAssets,
  updateAsset,
} from '../stores/assets.ts';

function optionalQuery(value: string | null): string | undefined {
  if (value === null || value === '') {
    return undefined;
  }
  return value;
}

export function registerAssetsRoutes(
  router: Router,
  db: Db,
  events: EventHub,
  config: Config,
): void {
  router.add('POST', '/api/uploads', async (req, res, ctx) => {
    const bytes = await readRawBody(req, config.maxUploadBytes);
    const params = ctx.url.searchParams;
    const name = optionalQuery(params.get('name'));
    const folderId = optionalQuery(params.get('folderId'));
    const asset = await createAsset(db, config.dataDir, {
      bytes,
      source: 'upload',
      name,
      folderId: folderId ?? null,
    });
    events.publish({ type: 'asset.created', assetId: asset.id });
    sendJson(res, 201, { asset });
  });

  router.add('GET', '/api/assets', (_req, res, ctx) => {
    const params = ctx.url.searchParams;
    const result = listAssets(db, {
      kind: params.get('kind') ?? undefined,
      source: params.get('source') ?? undefined,
      folderId: params.get('folderId') ?? undefined,
      q: params.get('q') ?? undefined,
      favorite: params.get('favorite') ?? undefined,
      limit: params.get('limit') ?? undefined,
      offset: params.get('offset') ?? undefined,
      sort: params.get('sort') ?? undefined,
    });
    sendJson(res, 200, result);
  });

  router.add('GET', '/api/assets/:id', (_req, res, ctx) => {
    const asset = getAssetView(db, ctx.params.id ?? '');
    if (!asset) {
      throw new ApiError(404, 'not_found', 'Asset not found.');
    }
    sendJson(res, 200, { asset });
  });

  router.add('PATCH', '/api/assets/:id', async (req, res, ctx) => {
    const id = ctx.params.id ?? '';
    if (!getAssetView(db, id)) {
      throw new ApiError(404, 'not_found', 'Asset not found.');
    }
    const body = await readJsonBody(req);
    const asset = updateAsset(db, id, body as Record<string, unknown>);
    events.publish({ type: 'asset.updated', assetId: asset.id });
    sendJson(res, 200, { asset });
  });

  router.add('DELETE', '/api/assets/:id', async (_req, res, ctx) => {
    const id = ctx.params.id ?? '';
    await deleteAsset(db, config.dataDir, id);
    events.publish({ type: 'asset.deleted', assetId: id });
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  });

  const serveFile: RouteHandler = async (req, res, ctx) => {
    const id = ctx.params.id ?? '';
    const row = getAssetRow(db, id);
    if (!row) {
      throw new ApiError(404, 'not_found', 'Asset not found.');
    }
    const filePath = resolveMediaPath(config.dataDir, row.path);
    await serveAssetFile(req, res, filePath, row.mime, `${row.name}.${row.ext}`, {
      download: ctx.url.searchParams.get('download') === '1',
    });
  };
  router.add('GET', '/api/assets/:id/file', serveFile);
  router.add('HEAD', '/api/assets/:id/file', serveFile);
}
