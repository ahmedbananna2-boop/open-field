import type { Router } from '../lib/router.ts';
import type { Db } from '../db.ts';
import { readJsonBody, sendJson } from '../lib/http.ts';
import { getSettings, putSettings } from '../stores/settings.ts';

export function registerSettingsRoutes(router: Router, db: Db): void {
  router.add('GET', '/api/settings', (_req, res) => {
    sendJson(res, 200, { settings: getSettings(db) });
  });

  router.add('PUT', '/api/settings', async (req, res) => {
    const body = await readJsonBody(req);
    const settings = putSettings(db, body);
    sendJson(res, 200, { settings });
  });
}
