import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ApiClientError, configureClient, setAuthToken } from '../../src/api/client.ts';
import { uploadAsset } from '../../src/api/uploads.ts';

afterEach(() => {
  configureClient({});
  setAuthToken(null);
});

function assetPayload(overrides: Record<string, unknown> = {}) {
  return {
    asset: {
      id: 'ast_1',
      kind: 'image',
      mime: 'image/png',
      ext: 'png',
      bytes: 12,
      width: 64,
      height: 64,
      durationMs: null,
      sha256: 'abc',
      source: 'upload',
      generationId: null,
      name: 'Café 写真.png',
      favorite: false,
      folderId: null,
      tags: [],
      meta: {},
      createdAt: '2026-12-26T00:00:00.000Z',
      url: '/api/assets/ast_1/file',
      generation: null,
      ...overrides,
    },
  };
}

test('uploadAsset posts raw bytes to /api/uploads?name= with no auth header and no multipart wrapper', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | null = null;
  configureClient({
    fetchImpl: async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init ?? null;
      return new Response(JSON.stringify(assetPayload()), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  const file = new File(['png-bytes'], 'Café 写真.png', { type: 'image/png' });
  const asset = await uploadAsset(file);
  assert.equal(asset.id, 'ast_1');
  assert.equal(asset.name, 'Café 写真.png');
  assert.equal(capturedUrl, `/api/uploads?name=${encodeURIComponent('Café 写真.png')}`);
  assert.equal(capturedInit!.method, 'POST');
  assert.equal(capturedInit!.body, file);
  const headers = new Headers(capturedInit!.headers);
  assert.equal(headers.get('content-type'), 'image/png');
  assert.equal(headers.has('authorization'), false);
  // The raw file is sent, never a multipart wrapper.
  assert.equal(headers.has('content-disposition'), false);
  assert.equal(typeof (capturedInit!.body as { append?: unknown }).append, 'undefined');
});

test('uploadAsset falls back to application/octet-stream and adds a bearer token only when configured', async () => {
  let capturedHeaders: Headers | null = null;
  setAuthToken('upload-token');
  configureClient({
    fetchImpl: async (_input, init) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify(assetPayload()), { status: 201 });
    },
  });
  const file = new File(['raw'], 'sample.bin', { type: '' });
  await uploadAsset(file);
  assert.equal(capturedHeaders!.get('content-type'), 'application/octet-stream');
  assert.equal(capturedHeaders!.get('authorization'), 'Bearer upload-token');
});

test('uploadAsset maps server error envelopes and notifies on 401', async () => {
  let unauthorized = 0;
  configureClient({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ error: { code: 'unsupported_media_type', message: 'That file type is not supported.' } }),
        { status: 415 },
      ),
  });
  await assert.rejects(
    () => uploadAsset(new File(['x'], 'bad.svg', { type: 'image/svg+xml' })),
    (error: unknown) =>
      error instanceof ApiClientError &&
      error.status === 415 &&
      error.code === 'unsupported_media_type' &&
      error.message === 'That file type is not supported.',
  );

  setAuthToken('expired-token');
  configureClient({
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Access token required.' } }), {
        status: 401,
      }),
    onUnauthorized: () => {
      unauthorized += 1;
    },
  });
  await assert.rejects(
    () => uploadAsset(new File(['x'], 'a.png', { type: 'image/png' })),
    (error: unknown) => error instanceof ApiClientError && error.status === 401,
  );
  assert.equal(unauthorized, 1);
});

test('uploadAsset turns network failures into network_error and rethrows aborts', async () => {
  configureClient({
    fetchImpl: async () => {
      throw new TypeError('offline');
    },
  });
  await assert.rejects(
    () => uploadAsset(new File(['x'], 'a.png', { type: 'image/png' })),
    (error: unknown) =>
      error instanceof ApiClientError &&
      error.status === 0 &&
      error.code === 'network_error' &&
      error.message === "Can't reach the Open Field server. Is it running?",
  );

  configureClient({
    fetchImpl: async () => {
      throw new DOMException('The operation was aborted', 'AbortError');
    },
  });
  await assert.rejects(
    () => uploadAsset(new File(['x'], 'a.png', { type: 'image/png' })),
    (error: unknown) => error instanceof Error && error.name === 'AbortError' && !(error instanceof ApiClientError),
  );
});

test('uploadAsset rejects malformed success responses', async () => {
  configureClient({
    fetchImpl: async () => new Response('not json', { status: 201 }),
  });
  await assert.rejects(
    () => uploadAsset(new File(['x'], 'a.png', { type: 'image/png' })),
    (error: unknown) => error instanceof ApiClientError && error.code === 'invalid_response',
  );

  configureClient({
    fetchImpl: async () => new Response(JSON.stringify({ nope: true }), { status: 201 }),
  });
  await assert.rejects(
    () => uploadAsset(new File(['x'], 'a.png', { type: 'image/png' })),
    (error: unknown) => error instanceof ApiClientError && error.code === 'invalid_response',
  );
});
