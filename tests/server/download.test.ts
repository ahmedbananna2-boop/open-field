import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import { assertDownloadUrl, downloadBytes } from '../../server/lib/download.ts';
import { startFakeProvider, type FakeRequest, type FakeResponse } from '../helpers/fake-provider.ts';

function isApiError(code?: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof ApiError, `expected ApiError, got ${String(error)}`);
    if (code) assert.equal(error.code, code);
    return true;
  };
}

test('assertDownloadUrl rejects unsafe URLs and accepts public literals', async () => {
  for (const url of [
    'ftp://example.com/x',
    'http://example.com/x',
    'not a url',
    'https://user:pw@example.com/x',
    'https://127.0.0.1/x',
    'https://10.0.0.5/x',
    'https://172.16.1.1/x',
    'https://192.168.1.10/x',
    'https://169.254.169.254/x',
    'https://100.64.0.1/x',
    'https://[::1]/x',
    'https://[::ffff:127.0.0.1]/x',
    'https://localhost/x',
    'https://printer.local/x',
  ]) {
    await assert.rejects(() => assertDownloadUrl(url), isApiError('invalid_provider_response'), url);
  }

  const publicUrl = await assertDownloadUrl('https://93.184.216.34/file.png');
  assert.equal(publicUrl.href, 'https://93.184.216.34/file.png');

  await assert.rejects(
    () => assertDownloadUrl('http://127.0.0.1:123/x'),
    isApiError('invalid_provider_response'),
  );
  const privateUrl = await assertDownloadUrl('http://127.0.0.1:123/x', { allowPrivate: true });
  assert.equal(privateUrl.href, 'http://127.0.0.1:123/x');
});

test('downloadBytes follows 302 when allowed and strips auth and custom headers', async () => {
  const seen: {
    redirected?: Record<string, string | string[] | undefined>;
    first?: Record<string, string | string[] | undefined>;
  } = {};
  const body = Uint8Array.from([9, 8, 7, 6, 5]);
  const provider = await startFakeProvider((req: FakeRequest): FakeResponse => {
    if (req.path === '/start') {
      seen.first = req.headers;
      return { status: 302, headers: { Location: '/final' } };
    }
    if (req.path === '/final') {
      seen.redirected = req.headers;
      return { status: 200, headers: { 'Content-Type': 'image/png' }, body };
    }
    return { status: 404, body: { error: 'not found' } };
  });

  try {
    const bytes = await downloadBytes(`${provider.baseUrl}/start`, {
      headers: { Authorization: 'Bearer top-secret', 'X-Custom': 'secret-value' },
      maxBytes: 1024,
      signal: new AbortController().signal,
      allowPrivate: true,
      redirects: 'follow',
    });
    assert.deepEqual(bytes, body);
    assert.equal(seen.first?.authorization, 'Bearer top-secret');
    assert.equal(seen.first?.['x-custom'], 'secret-value');
    assert.ok(seen.redirected);
    assert.equal(seen.redirected?.authorization, undefined);
    assert.equal(seen.redirected?.['x-custom'], undefined);
    assert.equal(provider.requests.length, 2);
  } finally {
    await provider.close();
  }
});

test('downloadBytes enforces sameOriginOf and rejects cross-origin redirects', async () => {
  const target = await startFakeProvider(() => ({ status: 200, body: Uint8Array.from([1, 2, 3]) }));
  const source = await startFakeProvider((req: FakeRequest) => {
    if (req.path === '/redirect') {
      return { status: 302, headers: { Location: `${target.baseUrl}/file.png` } };
    }
    if (req.path === '/ok') {
      return { status: 200, body: Uint8Array.from([4, 5]) };
    }
    return { status: 404, body: { error: 'not found' } };
  });

  try {
    await assert.rejects(
      () =>
        downloadBytes(`${target.baseUrl}/file.png`, {
          maxBytes: 1024,
          signal: new AbortController().signal,
          allowPrivate: true,
          sameOriginOf: source.baseUrl,
        }),
      isApiError('invalid_provider_response'),
    );
    assert.equal(target.requests.length, 0);

    await assert.rejects(
      () =>
        downloadBytes(`${source.baseUrl}/redirect`, {
          maxBytes: 1024,
          signal: new AbortController().signal,
          allowPrivate: true,
          sameOriginOf: source.baseUrl,
          redirects: 'follow',
        }),
      isApiError('invalid_provider_response'),
    );
    assert.equal(target.requests.length, 0);

    const bytes = await downloadBytes(`${source.baseUrl}/ok`, {
      maxBytes: 1024,
      signal: new AbortController().signal,
      allowPrivate: true,
      sameOriginOf: source.baseUrl,
    });
    assert.deepEqual(bytes, Uint8Array.from([4, 5]));
  } finally {
    await source.close();
    await target.close();
  }
});

test('downloadBytes rejects a fourth redirect and redirects when follow is disabled', async () => {
  const provider = await startFakeProvider((req: FakeRequest) => {
    const match = /^\/r(\d+)$/.exec(req.path);
    if (match) {
      const index = Number(match[1]);
      if (index < 4) {
        return { status: 302, headers: { Location: `/r${index + 1}` } };
      }
      return { status: 200, body: Uint8Array.from([42]) };
    }
    return { status: 404, body: { error: 'not found' } };
  });

  try {
    await assert.rejects(
      () =>
        downloadBytes(`${provider.baseUrl}/r0`, {
          maxBytes: 1024,
          signal: new AbortController().signal,
          allowPrivate: true,
          redirects: 'follow',
        }),
      isApiError(),
    );
    assert.equal(provider.requests.some((req) => req.path === '/r4'), false);

    provider.requests.length = 0;
    await assert.rejects(
      () =>
        downloadBytes(`${provider.baseUrl}/r0`, {
          maxBytes: 1024,
          signal: new AbortController().signal,
          allowPrivate: true,
          redirects: 'error',
        }),
      isApiError(),
    );
    assert.equal(provider.requests.length, 1);
  } finally {
    await provider.close();
  }
});

test('downloadBytes caps response size and maps network failures', async () => {
  const provider = await startFakeProvider((req: FakeRequest) => {
    if (req.path === '/large') {
      return { status: 200, body: new Uint8Array(200).fill(1) };
    }
    return { status: 404, body: { error: 'not found' } };
  });

  try {
    await assert.rejects(
      () =>
        downloadBytes(`${provider.baseUrl}/large`, {
          maxBytes: 100,
          signal: new AbortController().signal,
          allowPrivate: true,
        }),
      isApiError('provider_response_too_large'),
    );
  } finally {
    await provider.close();
  }

  await assert.rejects(
    () =>
      downloadBytes('http://127.0.0.1:65534/nope', {
        maxBytes: 100,
        signal: new AbortController().signal,
        allowPrivate: true,
      }),
    isApiError('connection_failed'),
  );
});
