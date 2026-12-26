import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AdapterKind } from '../../shared/types.ts';
import { createApp, type OpenFieldApp } from '../../server/app.ts';
import {
  createAdapterRegistry,
  type AdapterRegistry,
} from '../../server/adapters/registry.ts';
import type { ProviderAdapter } from '../../server/adapters/types.ts';
import { loadConfig, type Config } from '../../server/config.ts';
import { openDatabase, type Db } from '../../server/db.ts';
import { createEventHub, type EventHub, type ServerEvent } from '../../server/events.ts';
import type { JobOptions } from '../../server/jobs/queue.ts';

export const FAST_JOB_OPTIONS: JobOptions = {
  pollBaseMs: 5,
  pollErrorBaseMs: 5,
  pollMaxMs: 20,
  maxPollFailures: 5,
  shutdownGraceMs: 100,
};

export interface ApiResult {
  status: number;
  json: any;
  text: string;
  res: Response;
}

export interface BootOptions {
  registry?: Partial<Record<AdapterKind, ProviderAdapter>>;
  jobs?: JobOptions;
  now?: () => number;
  maxMediaBytes?: number;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
  seed?: (db: Db, config: Config) => void | Promise<void>;
}

export interface BootedApp {
  app: OpenFieldApp;
  server: Server;
  db: Db;
  events: EventHub;
  config: Config;
  registry: AdapterRegistry;
  baseUrl: string;
  tempDir: string;
  serverEvents: ServerEvent[];
  request(method: string, route: string, body?: unknown): Promise<ApiResult>;
  close(): Promise<void>;
}

export async function bootTestApp(options: BootOptions = {}): Promise<BootedApp> {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'open-field-jobs-'));
  const dataDir = path.join(tempDir, 'data');
  const staticDir = path.join(tempDir, 'dist');
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Open Field</title>');
  const env: NodeJS.ProcessEnv = {
    OPENFIELD_DATA_DIR: dataDir,
    PORT: '0',
  };
  if (options.maxMediaBytes !== undefined) {
    env.OPENFIELD_MAX_MEDIA_BYTES = String(options.maxMediaBytes);
  }
  const config: Config = {
    ...loadConfig(env, []),
    staticDir,
  };
  const db = openDatabase(path.join(config.dataDir, 'open-field.db'));
  await options.seed?.(db, config);
  const events = createEventHub();
  const serverEvents: ServerEvent[] = [];
  events.subscribe((event) => serverEvents.push(event));
  const registry = createAdapterRegistry(options.registry ?? {});
  const logger = options.logger ?? { info() {}, warn() {}, error() {} };
  const app = createApp({
    config,
    db,
    events,
    registry,
    jobs: { ...FAST_JOB_OPTIONS, ...(options.jobs ?? {}) },
    now: options.now,
    logger,
  });
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const request = async (method: string, route: string, body?: unknown): Promise<ApiResult> => {
    const headers: Record<string, string> = {};
    let payload: string | undefined;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
    const text = await res.text();
    let json: any;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    return { status: res.status, json, text, res };
  };

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await app.close();
    db.close();
    rmSync(tempDir, { recursive: true, force: true });
  };

  return {
    app,
    server,
    db,
    events,
    config,
    registry,
    baseUrl,
    tempDir,
    serverEvents,
    request,
    close,
  };
}

export interface SseClient {
  events: ServerEvent[];
  waitFor(
    predicate: (event: ServerEvent) => boolean,
    timeoutMs?: number,
  ): Promise<ServerEvent>;
  close(): void;
}

/**
 * Open a real SSE connection to `/api/events` (loopback, no auth) and collect
 * parsed event frames. Resolves once response headers and the first chunk have
 * arrived so events published afterwards are captured.
 */
export async function openSse(baseUrl: string): Promise<SseClient> {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
  if (!res.ok || !res.body) {
    throw new Error(`SSE connect failed with status ${res.status}`);
  }
  const events: ServerEvent[] = [];
  const waiters: Array<{
    predicate: (event: ServerEvent) => boolean;
    resolve: (event: ServerEvent) => void;
  }> = [];
  let buffer = '';
  let sawChunk = false;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sawChunk = true;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const dataLine = frame
            .split('\n')
            .find((line) => line.startsWith('data: '));
          if (dataLine) {
            try {
              const event = JSON.parse(dataLine.slice(6)) as ServerEvent;
              events.push(event);
              for (let index = waiters.length - 1; index >= 0; index -= 1) {
                const waiter = waiters[index]!;
                if (waiter.predicate(event)) {
                  waiters.splice(index, 1);
                  waiter.resolve(event);
                }
              }
            } catch {
              // Ignore malformed frames.
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch {
      // Aborted on close.
    }
  })();

  // Wait briefly for the initial heartbeat so the subscription is active.
  const readyDeadline = Date.now() + 1000;
  while (!sawChunk && Date.now() < readyDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  return {
    events,
    waitFor(predicate, timeoutMs = 3000) {
      const existing = events.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise<ServerEvent>((resolve, reject) => {
        const waiter = { predicate, resolve };
        waiters.push(waiter);
        const timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for SSE event.`));
        }, timeoutMs);
        const original = waiter.resolve;
        waiter.resolve = (event) => {
          clearTimeout(timer);
          original(event);
        };
      });
    },
    close() {
      controller.abort();
      void pump;
    },
  };
}
