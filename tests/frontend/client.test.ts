import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  ApiClientError,
  api,
  configureClient,
  getAuthToken,
  setAuthToken,
} from '../../src/api/client.ts';

interface CapturedRequest {
  url: Parameters<typeof fetch>[0];
  init: RequestInit | undefined;
}

function fakeJson(body: unknown, status = 200): typeof fetch {
  return async (url, init) => {
    void url;
    void init;
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

function capturingFetch(
  requests: CapturedRequest[],
  respond: () => Response | Promise<Response>,
): typeof fetch {
  return async (url, init) => {
    requests.push({ url, init });
    return respond();
  };
}

afterEach(() => {
  configureClient({});
  setAuthToken(null);
});

test('api sends GET without authorization when no token is configured', async () => {
  const requests: CapturedRequest[] = [];
  configureClient({
    fetchImpl: capturingFetch(requests, () => new Response('{"ok":true}', { status: 200 })),
  });
  const result = await api<{ ok: boolean }>('/api/meta');
  assert.deepEqual(result, { ok: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, '/api/meta');
  assert.equal(requests[0]!.init?.method, 'GET');
  assert.equal(requests[0]!.init?.body, undefined);
  const headers = new Headers(requests[0]!.init?.headers);
  assert.equal(headers.has('authorization'), false);
  assert.equal(headers.get('accept'), 'application/json');
});

test('api JSON-serializes bodies, sets content-type, and sends bearer auth only with a token', async () => {
  const requests: CapturedRequest[] = [];
  configureClient({
    fetchImpl: capturingFetch(
      requests,
      () => new Response('{"connection":{"id":"con_1"}}', { status: 201 }),
    ),
  });

  await api('/api/connections', { method: 'POST', body: { adapter: 'demo', name: 'Demo' } });
  let headers = new Headers(requests[0]!.init?.headers);
  assert.equal(requests[0]!.init?.method, 'POST');
  assert.equal(requests[0]!.init?.body, '{"adapter":"demo","name":"Demo"}');
  assert.equal(headers.get('content-type'), 'application/json');
  assert.equal(headers.has('authorization'), false);

  setAuthToken('secret-token-123');
  assert.equal(getAuthToken(), 'secret-token-123');
  await api('/api/connections', { method: 'POST', body: { adapter: 'demo' } });
  headers = new Headers(requests[1]!.init?.headers);
  assert.equal(headers.get('authorization'), 'Bearer secret-token-123');

  configureClient({
    fetchImpl: capturingFetch(requests, () => new Response('{"ok":true}', { status: 200 })),
    getToken: () => 'configured-token',
  });
  await api('/api/meta');
  headers = new Headers(requests[2]!.init?.headers);
  assert.equal(headers.get('authorization'), 'Bearer configured-token');
});

test('api resolves 204 responses as undefined', async () => {
  configureClient({
    fetchImpl: fakeJson(null, 204),
  });
  configureClient({
    fetchImpl: async () => new Response(null, { status: 204 }),
  });
  assert.equal(await api('/api/items/1', { method: 'DELETE' }), undefined);
});

test('api maps a JSON error envelope into ApiClientError', async () => {
  configureClient({
    fetchImpl: fakeJson(
      {
        error: {
          code: 'missing_capability',
          message: 'The selected model cannot edit images.',
          details: { supported: ['1:1'] },
        },
      },
      422,
    ),
  });
  await assert.rejects(
    () => api('/api/generations', { method: 'POST', body: {} }),
    (error: unknown) => {
      assert.ok(error instanceof ApiClientError);
      assert.equal(error.status, 422);
      assert.equal(error.code, 'missing_capability');
      assert.equal(error.message, 'The selected model cannot edit images.');
      assert.deepEqual(error.details, { supported: ['1:1'] });
      return true;
    },
  );
});

test('api falls back to http_<status> for non-JSON and malformed error responses', async () => {
  configureClient({
    fetchImpl: async () => new Response('<html>boom</html>', { status: 500 }),
  });
  await assert.rejects(
    () => api('/api/meta'),
    (error: unknown) =>
      error instanceof ApiClientError &&
      error.status === 500 &&
      error.code === 'http_500' &&
      error.message.length > 0,
  );

  configureClient({
    fetchImpl: fakeJson({ message: 'not the envelope' }, 418),
  });
  await assert.rejects(
    () => api('/api/meta'),
    (error: unknown) =>
      error instanceof ApiClientError && error.status === 418 && error.code === 'http_418',
  );
});

test('api converts network failures into network_error without leaking secrets', async () => {
  const originalLog = console.log;
  const originalError = console.error;
  const logged: string[] = [];
  console.log = (...args: unknown[]) => logged.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => logged.push(args.map(String).join(' '));
  try {
    setAuthToken('sk-never-log-me');
    configureClient({
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await assert.rejects(
      () => api('/api/meta'),
      (error: unknown) => {
        assert.ok(error instanceof ApiClientError);
        assert.equal(error.status, 0);
        assert.equal(error.code, 'network_error');
        assert.equal(error.message, "Can't reach the Open Field server. Is it running?");
        assert.equal(error.message.includes('sk-never-log-me'), false);
        return true;
      },
    );
    assert.equal(logged.join('\n').includes('sk-never-log-me'), false);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});

test('api rethrows AbortError instead of mapping it to network_error', async () => {
  configureClient({
    fetchImpl: async (_url, init) => {
      if (init?.signal?.aborted) {
        throw new DOMException('The operation was aborted', 'AbortError');
      }
      throw new DOMException('The operation was aborted', 'AbortError');
    },
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => api('/api/meta', { signal: controller.signal }),
    (error: unknown) =>
      error instanceof Error && error.name === 'AbortError' && !(error instanceof ApiClientError),
  );
});

test('api invokes onUnauthorized for 401 responses and remembers the token', async () => {
  const requests: CapturedRequest[] = [];
  let unauthorized = 0;
  setAuthToken('stale-token');
  configureClient({
    fetchImpl: capturingFetch(
      requests,
      () =>
        new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Access token required.' } }), {
          status: 401,
        }),
    ),
    onUnauthorized: () => {
      unauthorized += 1;
    },
  });
  await assert.rejects(
    () => api('/api/meta'),
    (error: unknown) =>
      error instanceof ApiClientError &&
      error.status === 401 &&
      error.code === 'unauthorized' &&
      error.message === 'Access token required.',
  );
  assert.equal(unauthorized, 1);
  const headers = new Headers(requests[0]!.init?.headers);
  assert.equal(headers.get('authorization'), 'Bearer stale-token');
});

test('configureClient resets hooks and falls back to global fetch', async () => {
  const originalFetch = globalThis.fetch;
  let usedGlobal = 0;
  try {
    globalThis.fetch = (async () => {
      usedGlobal += 1;
      return new Response('{"ok":true}', { status: 200 });
    }) as typeof fetch;
    configureClient({ fetchImpl: async () => new Response('{"from":"hook"}', { status: 200 }) });
    assert.deepEqual(await api('/api/meta'), { from: 'hook' });
    configureClient({});
    assert.deepEqual(await api('/api/meta'), { ok: true });
    assert.equal(usedGlobal, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
