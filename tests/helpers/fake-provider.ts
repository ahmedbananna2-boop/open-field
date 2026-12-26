import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeRequest {
  method: string;
  path: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  /** Request body decoded as UTF-8 (safe for JSON and multipart field inspection). */
  body: string;
  /** Exact request bytes. */
  rawBody: Buffer;
}

export interface FakeResponse {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array | Record<string, unknown> | unknown[];
}

export type FakeHandler = (req: FakeRequest) => FakeResponse | Promise<FakeResponse>;

export interface FakeProvider {
  port: number;
  baseUrl: string;
  /** Requests received, in order. */
  requests: FakeRequest[];
  /** Alias for `requests` (the request log). */
  log: FakeRequest[];
  /** Register a handler for an exact path (query ignored). */
  on(path: string, handler: FakeHandler): void;
  /** Register a handler for a method+path. */
  onMethod(method: string, path: string, handler: FakeHandler): void;
  /** Replace all handlers for a path. */
  setHandler(path: string, handler: FakeHandler): void;
  close(): Promise<void>;
}

interface RouteEntry {
  method: string | null;
  handler: FakeHandler;
}

/**
 * Start a fake provider HTTP server on 127.0.0.1 with an ephemeral port.
 *
 * `defaultHandler` handles any route without a more specific registration;
 * `on` / `onMethod` / `setHandler` can override individual paths.
 */
export async function startFakeProvider(defaultHandler?: FakeHandler): Promise<FakeProvider> {
  const routes = new Map<string, RouteEntry[]>();
  const requests: FakeRequest[] = [];
  let server: Server;

  const findHandler = (method: string, pathname: string): FakeHandler | null => {
    const entries = routes.get(pathname);
    if (entries) {
      for (const entry of entries) {
        if (entry.method === method) return entry.handler;
      }
      for (const entry of entries) {
        if (entry.method === null) return entry.handler;
      }
    }
    return defaultHandler ?? null;
  };

  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', async () => {
      const rawBody = Buffer.concat(chunks);
      const url = req.url ?? '/';
      let pathname = '/';
      try {
        pathname = new URL(url, 'http://127.0.0.1').pathname;
      } catch {
        pathname = url;
      }
      const fakeReq: FakeRequest = {
        method: req.method ?? 'GET',
        path: pathname,
        url,
        headers: req.headers as Record<string, string | string[] | undefined>,
        body: rawBody.toString('utf8'),
        rawBody,
      };
      requests.push(fakeReq);

      const handler = findHandler(fakeReq.method, pathname);
      if (!handler) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }

      try {
        const result = await handler(fakeReq);
        const headers: Record<string, string> = { ...(result.headers ?? {}) };
        let payload: string | Uint8Array;
        if (result.body instanceof Uint8Array) {
          payload = result.body;
        } else if (typeof result.body === 'string') {
          payload = result.body;
        } else if (result.body !== undefined) {
          payload = JSON.stringify(result.body);
          if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/json';
          }
        } else {
          payload = '';
        }
        res.writeHead(result.status, headers);
        res.end(payload);
      } catch (error: unknown) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'handler error' }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  const port = address.port;

  const addRoute = (method: string | null, path: string, handler: FakeHandler) => {
    const entries = routes.get(path) ?? [];
    entries.push({ method, handler });
    routes.set(path, entries);
  };

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    log: requests,
    on(path: string, handler: FakeHandler) {
      addRoute(null, path, handler);
    },
    onMethod(method: string, path: string, handler: FakeHandler) {
      addRoute(method.toUpperCase(), path, handler);
    },
    setHandler(path: string, handler: FakeHandler) {
      routes.set(path, [{ method: null, handler }]);
    },
    close(): Promise<void> {
      return new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
