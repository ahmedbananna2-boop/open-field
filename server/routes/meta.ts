import { spawnSync } from 'node:child_process';
import { CHANGELOG_RELEASES } from '../../shared/changelog.ts';
import type { Config } from '../config.ts';
import { sendJson } from '../lib/http.ts';
import type { Router } from '../lib/router.ts';

let cachedFfmpeg: boolean | null = null;

/** Report whether ffmpeg is on PATH (informational only; never required). */
export function detectFfmpeg(): boolean {
  if (cachedFfmpeg !== null) {
    return cachedFfmpeg;
  }
  try {
    const result = spawnSync('ffmpeg', ['-version'], {
      stdio: 'ignore',
      timeout: 2000,
    });
    cachedFfmpeg = result.status === 0;
  } catch {
    cachedFfmpeg = false;
  }
  return cachedFfmpeg;
}

export function registerMetaRoutes(router: Router, config: Config): void {
  router.add('GET', '/api/meta', (_req, res) => {
    sendJson(res, 200, {
      version: config.version,
      node: process.version,
      platform: process.platform,
      ffmpeg: detectFfmpeg(),
      dataDir: config.dataDir,
      host: config.host,
      port: config.port,
      authRequired: config.authRequired,
      demoAvailable: true,
    });
  });

  router.add('GET', '/api/changelog', (_req, res) => {
    sendJson(res, 200, { releases: CHANGELOG_RELEASES });
  });
}
