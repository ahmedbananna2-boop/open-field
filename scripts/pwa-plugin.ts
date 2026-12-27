import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { generateServiceWorker } from './pwa-template.ts';

export async function precacheFromDist(distDir: string): Promise<{ version: string; precache: string[]; worker: string }> {
  const files: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = path.join(dir, entry);
      const rel = path.posix.join(prefix, entry);
      if (statSync(full).isDirectory()) {
        walk(full, rel + '/');
      } else if (rel !== 'sw.js' && !rel.startsWith('api/')) {
        files.push('/' + rel);
      }
    }
  };
  walk(distDir, '');
  const precache = files.sort();
  const versionInput = precache.map((url) => {
    const content = readFileSync(path.join(distDir, url.slice(1)));
    return `${url}\0${createHash('sha256').update(content).digest('hex')}`;
  }).join('\n');
  const version = createHash('sha256').update(versionInput).digest('hex');
  const worker = generateServiceWorker(precache, version);
  return { version, precache, worker };
}

export function pwaPlugin(): Plugin {
  return {
    name: 'open-field-pwa',
    apply: 'build',
    async closeBundle() {
      const distDir = path.join(process.cwd(), 'dist');
      const { worker } = await precacheFromDist(distDir);
      writeFileSync(path.join(distDir, 'sw.js'), worker);
    },
  };
}
