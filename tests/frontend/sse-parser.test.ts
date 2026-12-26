import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { configureClient, setAuthToken } from '../../src/api/client.ts';
import {
  createSseParser,
  reconnectDelay,
  subscribeEvents,
  type ServerEvent,
} from '../../src/api/sse.ts';

afterEach(() => {
  configureClient({});
  setAuthToken(null);
});

test('createSseParser handles events split across arbitrary chunks', () => {
  const parse = createSseParser();
  assert.deepEqual(parse('event: asset.cr'), []);
  assert.deepEqual(parse('eated\nda'), []);
  assert.deepEqual(parse('ta: {"type":"asset.created","assetId":"a1"}'), []);
  assert.deepEqual(parse('\n'), []);
  assert.deepEqual(parse('\n'), [
    { event: 'asset.created', data: '{"type":"asset.created","assetId":"a1"}' },
  ]);
});

test('createSseParser accepts CRLF line endings and multiple events per chunk', () => {
  const parse = createSseParser();
  const events = parse(
    'event: one\r\ndata: 1\r\n\r\nevent: two\r\ndata: 2\r\n\r\n',
  );
  assert.deepEqual(events, [
    { event: 'one', data: '1' },
    { event: 'two', data: '2' },
  ]);
});

test('createSseParser ignores comments/heartbeats and empty events', () => {
  const parse = createSseParser();
  assert.deepEqual(parse(': heartbeat\n\n'), []);
  assert.deepEqual(parse(': heartbeat\n: another\n\nevent: lonely\n\ndata:\n\n'), []);
  assert.deepEqual(parse('event: ok\ndata: yes\n\n'), [{ event: 'ok', data: 'yes' }]);
});

test('createSseParser joins multi-line data with newlines and strips one leading space', () => {
  const parse = createSseParser();
  const events = parse('event: note\ndata: line one\ndata:  line two\ndata:line three\n\n');
  assert.deepEqual(events, [{ event: 'note', data: 'line one\n line two\nline three' }]);
});

test('createSseParser preserves split UTF-8 sequences via streaming TextDecoder', () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8');
  const parse = createSseParser();
  const payload =
    'event: asset.created\ndata: {"type":"asset.created","assetId":"写真-🌾"}\n\n';
  const bytes = encoder.encode(payload);
  // Split in the middle of the multi-byte UTF-8 sequence for 写.
  const cut = payload.indexOf('写');
  const byteCut = encoder.encode(payload.slice(0, cut)).length + 1;
  const events = [
    ...parse(decoder.decode(bytes.slice(0, byteCut), { stream: true })),
    ...parse(decoder.decode(bytes.slice(byteCut), { stream: true })),
    ...parse(decoder.decode()),
  ];
  assert.equal(events.length, 1);
  assert.equal(events[0]!.event, 'asset.created');
  assert.equal(JSON.parse(events[0]!.data).assetId, '写真-🌾');
});

test('reconnectDelay grows exponentially and caps at 15 seconds', () => {
  assert.equal(reconnectDelay(0), 1000);
  assert.equal(reconnectDelay(1), 2000);
  assert.equal(reconnectDelay(2), 4000);
  assert.equal(reconnectDelay(3), 8000);
  assert.equal(reconnectDelay(4), 15000);
  assert.equal(reconnectDelay(5), 15000);
  assert.equal(reconnectDelay(50), 15000);
  assert.equal(reconnectDelay(-3), 1000);
  assert.equal(reconnectDelay(Number.NaN), 1000);
});

test('subscribeEvents streams parsed events, skips malformed JSON, and sends auth headers', async () => {
  const requests: Array<{ url: string; headers: Headers }> = [];
  const encoder = new TextEncoder();
  setAuthToken('sse-token-1');
  configureClient({
    fetchImpl: async (input, init) => {
      requests.push({ url: String(input), headers: new Headers(init?.headers) });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'event: asset.created\ndata: {"type":"asset.created","assetId":"a1"}\n\n' +
                'event: broken\ndata: {not-json}\n\n' +
                'event: folders.updated\ndata: {"type":"folders.updated"}\n\n',
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
  });

  const seen: ServerEvent[] = [];
  let opened = 0;
  const controller = new AbortController();
  await subscribeEvents(
    {
      onEvent(event) {
        seen.push(event);
        if (seen.length === 2) {
          controller.abort();
        }
      },
      onOpen() {
        opened += 1;
      },
    },
    controller.signal,
  );

  assert.equal(opened, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.headers.get('accept'), 'text/event-stream');
  assert.equal(requests[0]!.headers.get('authorization'), 'Bearer sse-token-1');
  assert.deepEqual(seen, [
    { type: 'asset.created', assetId: 'a1' },
    { type: 'folders.updated' },
  ]);
});

test('subscribeEvents sends no authorization header without a token', async () => {
  const requests: Array<{ headers: Headers }> = [];
  const encoder = new TextEncoder();
  configureClient({
    fetchImpl: async (_input, init) => {
      requests.push({ headers: new Headers(init?.headers) });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"type":"folders.updated"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    },
  });
  const controller = new AbortController();
  await subscribeEvents(
    {
      onEvent() {
        controller.abort();
      },
    },
    controller.signal,
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.headers.has('authorization'), false);
});

test('subscribeEvents stops and reports 401 without reconnecting', async () => {
  let calls = 0;
  let authErrors = 0;
  let opens = 0;
  configureClient({
    fetchImpl: async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ error: { code: 'unauthorized', message: 'Access token required.' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    },
  });
  await subscribeEvents(
    {
      onEvent() {},
      onOpen() {
        opens += 1;
      },
      onAuthError() {
        authErrors += 1;
      },
    },
    new AbortController().signal,
  );
  assert.equal(calls, 1);
  assert.equal(authErrors, 1);
  assert.equal(opens, 0);
});

test('subscribeEvents resolves immediately when the signal is already aborted', async () => {
  let calls = 0;
  configureClient({
    fetchImpl: async () => {
      calls += 1;
      return new Response(null, { status: 200 });
    },
  });
  const controller = new AbortController();
  controller.abort();
  await subscribeEvents({ onEvent() {} }, controller.signal);
  assert.equal(calls, 0);
});

test('subscribeEvents reconnects after transient failures and aborts cleanly', async () => {
  let calls = 0;
  let reconnecting = 0;
  configureClient({
    fetchImpl: async (_input, init) => {
      calls += 1;
      if (init?.signal?.aborted) {
        throw new DOMException('aborted', 'AbortError');
      }
      if (calls === 1) {
        throw new TypeError('server down');
      }
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"type":"folders.updated"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    },
  });

  const controller = new AbortController();
  const events: ServerEvent[] = [];
  const done = subscribeEvents(
    {
      onEvent(event) {
        events.push(event);
        controller.abort();
      },
      onReconnecting() {
        reconnecting += 1;
      },
    },
    controller.signal,
  );

  // First call fails immediately; the retry waits in the 0.8-1.2s jittered delay.
  await new Promise((resolve) => setTimeout(resolve, 1400));
  await done;
  assert.ok(calls >= 2, `expected a reconnect, got ${calls} call(s)`);
  assert.ok(reconnecting >= 1);
  assert.deepEqual(events, [{ type: 'folders.updated' }]);
});
