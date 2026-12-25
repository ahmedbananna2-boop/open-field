import type { RequestListener, ServerResponse } from 'node:http';

const VERSION = '0.1.0';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

export function createApp(): RequestListener {
  return (req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;

    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true, version: VERSION, demo: false });
      return;
    }

    sendJson(res, 404, { error: { code: 'not_found', message: 'Not found' } });
  };
}
