import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fetchJson, httpError, mergeSignals } from '../../server/lib/fetch.ts';
import { ApiError } from '../../shared/errors.ts';
import { startFakeProvider, type FakeProvider } from '../helpers/fake-provider.ts';

let provider: FakeProvider;

before(async () => {
  provider = await startFakeProvider();
});

after(async () => {
  await provider.close();
});

const opts = () => ({ timeoutMs: 2000, maxBytes: 64 * 1024 });

test('fetchJson refuses redirects with connection_failed', async () => {
  let targetHits = 0;
  provider.setHandler('/redirect', () => ({
    status: 302,
    headers: { Location: `${provider.baseUrl}/redirect-target` },
    body: '',
  }));
  provider.setHandler('/redirect-target', () => {
    targetHits += 1;
    return { status: 200, body: { ok: true } };
  });

  await assert.rejects(
    () => fetchJson(`${provider.baseUrl}/redirect`, {}, opts()),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, 'connection_failed');
      assert.match(error.message, /redirect/i);
      return true;
    },
  );
  assert.equal(targetHits, 0);
});

test('fetchJson rejects non-JSON 200 responses', async () => {
  provider.setHandler('/html', () => ({
    status: 200,
    headers: { 'Content-Type': 'text/html' },
    body: '<html><body>not json</body></html>',
  }));
  await assert.rejects(
    () => fetchJson(`${provider.baseUrl}/html`, {}, opts()),
    (error: unknown) => error instanceof ApiError && error.code === 'invalid_provider_response',
  );
});

test('fetchJson extracts the provider error message and redacts secrets', async () => {
  provider.setHandler('/bad-request', () => ({
    status: 400,
    body: { error: { message: 'bad key header-secret-999 and sk-or-supersecret' } },
  }));
  await assert.rejects(
    () =>
      fetchJson(
        `${provider.baseUrl}/bad-request`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer sk-or-supersecret',
            'X-Custom-Key': 'header-secret-999',
          },
          body: '{}',
        },
        opts(),
      ),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, 'provider_error');
      assert.equal(error.retryable, false);
      assert.match(error.message, /400/);
      assert.match(error.message, /bad key/);
      assert.equal(error.message.includes('header-secret-999'), false);
      assert.equal(error.message.includes('sk-or-supersecret'), false);
      return true;
    },
  );
});

test('httpError maps statuses, extracts error.message, and redacts supplied secrets', () => {
  const auth = httpError(401, '{"error":{"message":"invalid token key-123"}}', new Headers(), ['key-123']);
  assert.equal(auth.code, 'provider_auth');
  assert.equal(auth.status, 502);
  assert.match(auth.message, /401/);
  assert.equal(auth.message.includes('key-123'), false);

  const payment = httpError(402, '{"error":{"message":"credits"}}', new Headers());
  assert.equal(payment.code, 'payment_required');

  const rate = httpError(429, '{"error":"slow down"}', new Headers());
  assert.equal(rate.code, 'rate_limited');
  assert.match(rate.message, /slow down/);

  const server = httpError(503, 'oops', new Headers());
  assert.equal(server.code, 'provider_error');
  assert.equal(server.retryable, true);
  assert.match(server.message, /503/);

  const plain = httpError(404, '{"message":"missing model"}', new Headers());
  assert.equal(plain.code, 'provider_error');
  assert.equal(plain.retryable, false);
  assert.match(plain.message, /missing model/);
});

test('fetchJson maps 429 to rate_limited', async () => {
  provider.setHandler('/rate-limited', () => ({
    status: 429,
    body: { error: { message: 'too many requests' } },
  }));
  await assert.rejects(
    () => fetchJson(`${provider.baseUrl}/rate-limited`, {}, opts()),
    (error: unknown) => error instanceof ApiError && error.code === 'rate_limited' && error.status === 429,
  );
});

test('fetchJson rejects bodies larger than maxBytes', async () => {
  provider.setHandler('/large', () => ({
    status: 200,
    body: JSON.stringify({ data: 'x'.repeat(5000) }),
  }));
  await assert.rejects(
    () => fetchJson(`${provider.baseUrl}/large`, {}, { timeoutMs: 2000, maxBytes: 100 }),
    (error: unknown) => error instanceof ApiError && error.code === 'provider_response_too_large',
  );
});

test('fetchJson aborts immediately with an abort error when the caller signal is already aborted', async () => {
  let hits = 0;
  provider.setHandler('/never', () => {
    hits += 1;
    return { status: 200, body: { ok: true } };
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      fetchJson(
        `${provider.baseUrl}/never`,
        {},
        { ...opts(), signal: controller.signal },
      ),
    (error: unknown) => {
      assert.equal((error as Error).name, 'AbortError');
      return true;
    },
  );
  assert.equal(hits, 0);
});

test('fetchJson maps timeouts to provider_timeout', async () => {
  provider.setHandler('/slow', async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { status: 200, body: { ok: true } };
  });
  await assert.rejects(
    () => fetchJson(`${provider.baseUrl}/slow`, {}, { timeoutMs: 25, maxBytes: 1000 }),
    (error: unknown) => error instanceof ApiError && error.code === 'provider_timeout',
  );
});

test('fetchJson maps refused connections to connection_failed with networkCode', async () => {
  await assert.rejects(
    () => fetchJson('http://127.0.0.1:65534/never', {}, opts()),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, 'connection_failed');
      const details = error.details as { networkCode?: string } | undefined;
      assert.ok(details?.networkCode, 'networkCode in details');
      return true;
    },
  );
});

test('mergeSignals aborts when the timeout elapses', async () => {
  const controller = new AbortController();
  const merged = mergeSignals(controller.signal, 20);
  assert.equal(merged.aborted, false);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(merged.aborted, true);
});
