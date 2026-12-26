import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ApiClientError, configureClient, setAuthToken } from '../../src/api/client.ts';
import { fetchMediaBlob, mediaFilePath, saveAssetFile } from '../../src/api/media.ts';

interface AnchorStub {
  href: string;
  download: string;
  rel: string;
  style: Record<string, string>;
  clicked: number;
  removed: number;
  click(): void;
  remove(): void;
}

interface DownloadHarness {
  anchors: AnchorStub[];
  appended: AnchorStub[];
  createdUrls: Blob[];
  revokedUrls: string[];
  restore(): void;
}

function installDownloadHarness(): DownloadHarness {
  const g = globalThis as unknown as Record<string, unknown>;
  const originalDocument = Object.getOwnPropertyDescriptor(g, 'document');
  const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

  const anchors: AnchorStub[] = [];
  const appended: AnchorStub[] = [];
  const createdUrls: Blob[] = [];
  const revokedUrls: string[] = [];
  let nextUrl = 0;

  g.document = {
    createElement(tag: string): AnchorStub {
      assert.equal(tag, 'a');
      const anchor: AnchorStub = {
        href: '',
        download: '',
        rel: '',
        style: {},
        clicked: 0,
        removed: 0,
        click() {
          this.clicked += 1;
        },
        remove() {
          this.removed += 1;
        },
      };
      anchors.push(anchor);
      return anchor;
    },
    body: {
      appendChild(node: AnchorStub) {
        appended.push(node);
      },
    },
  };

  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value(blob: Blob): string {
      createdUrls.push(blob);
      nextUrl += 1;
      return `blob:mock-${nextUrl}`;
    },
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value(url: string): void {
      revokedUrls.push(url);
    },
  });

  return {
    anchors,
    appended,
    createdUrls,
    revokedUrls,
    restore() {
      if (originalDocument) {
        Object.defineProperty(g, 'document', originalDocument);
      } else {
        delete g.document;
      }
      if (originalCreate) {
        Object.defineProperty(URL, 'createObjectURL', originalCreate);
      } else {
        delete (URL as unknown as Record<string, unknown>).createObjectURL;
      }
      if (originalRevoke) {
        Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      } else {
        delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
      }
    },
  };
}

afterEach(() => {
  configureClient({});
  setAuthToken(null);
});

test('mediaFilePath returns the asset file endpoint', () => {
  assert.equal(mediaFilePath('asset_123'), '/api/assets/asset_123/file');
});

test('fetchMediaBlob returns a Blob and omits Authorization without a token', async () => {
  let capturedUrl = '';
  let capturedHeaders: Headers | null = null;
  configureClient({
    fetchImpl: async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = new Headers(init?.headers);
      return new Response(new Blob(['png-bytes'], { type: 'image/png' }), { status: 200 });
    },
  });
  const blob = await fetchMediaBlob('/api/assets/a1/file');
  assert.ok(blob instanceof Blob);
  assert.equal(blob.size, 'png-bytes'.length);
  assert.equal(capturedUrl, '/api/assets/a1/file');
  assert.equal(capturedHeaders!.has('authorization'), false);
});

test('fetchMediaBlob sends bearer auth when a token is configured', async () => {
  let capturedHeaders: Headers | null = null;
  setAuthToken('media-token');
  configureClient({
    fetchImpl: async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(new Blob(['x'], { type: 'video/mp4' }), { status: 200 });
    },
  });
  const blob = await fetchMediaBlob('/api/assets/a2/file');
  assert.equal(await blob.text(), 'x');
  assert.equal(capturedHeaders!.get('authorization'), 'Bearer media-token');
});

test('fetchMediaBlob maps JSON error envelopes and non-JSON failures', async () => {
  configureClient({
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: { code: 'not_found', message: 'Asset not found.' } }), {
        status: 404,
      }),
  });
  await assert.rejects(
    () => fetchMediaBlob('/api/assets/missing/file'),
    (error: unknown) =>
      error instanceof ApiClientError &&
      error.status === 404 &&
      error.code === 'not_found' &&
      error.message === 'Asset not found.',
  );

  configureClient({
    fetchImpl: async () => new Response('upstream failure', { status: 500 }),
  });
  await assert.rejects(
    () => fetchMediaBlob('/api/assets/a1/file'),
    (error: unknown) =>
      error instanceof ApiClientError && error.status === 500 && error.code === 'http_500',
  );
});

test('fetchMediaBlob converts network failures and rethrows aborts', async () => {
  configureClient({
    fetchImpl: async () => {
      throw new TypeError('network down');
    },
  });
  await assert.rejects(
    () => fetchMediaBlob('/api/assets/a1/file'),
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
    () => fetchMediaBlob('/api/assets/a1/file'),
    (error: unknown) =>
      error instanceof Error && error.name === 'AbortError' && !(error instanceof ApiClientError),
  );
});

test('fetchMediaBlob invokes onUnauthorized for 401 responses', async () => {
  let unauthorized = 0;
  setAuthToken('expired');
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
    () => fetchMediaBlob('/api/assets/a1/file'),
    (error: unknown) => error instanceof ApiClientError && error.status === 401,
  );
  assert.equal(unauthorized, 1);
});

test('saveAssetFile without a token clicks a direct ?download=1 link', async () => {
  const harness = installDownloadHarness();
  let fetches = 0;
  try {
    configureClient({
      fetchImpl: async () => {
        fetches += 1;
        return new Response(new Blob(['never']), { status: 200 });
      },
    });
    await saveAssetFile({ id: 'a1', name: 'Café 写真', ext: 'png' });
    assert.equal(fetches, 0);
    assert.equal(harness.createdUrls.length, 0);
    assert.equal(harness.anchors.length, 1);
    const anchor = harness.anchors[0]!;
    assert.equal(anchor.href, '/api/assets/a1/file?download=1');
    assert.equal(anchor.download, 'Café 写真.png');
    assert.equal(anchor.clicked, 1);
    assert.deepEqual(harness.appended, [anchor]);
    assert.equal(anchor.removed, 1);
  } finally {
    harness.restore();
  }
});

test('saveAssetFile with a token fetches an authenticated blob, sanitizes the name, and revokes the URL', async () => {
  const harness = installDownloadHarness();
  let capturedHeaders: Headers | null = null;
  let capturedUrl = '';
  try {
    setAuthToken('download-token');
    configureClient({
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        capturedHeaders = new Headers(init?.headers);
        return new Response(new Blob(['media-bytes'], { type: 'image/png' }), { status: 200 });
      },
    });
    await saveAssetFile({ id: 'a2', name: '../Café 写真\n evil', ext: 'png' });

    assert.equal(capturedUrl, '/api/assets/a2/file');
    assert.equal(capturedHeaders!.get('authorization'), 'Bearer download-token');
    assert.equal(harness.createdUrls.length, 1);
    assert.equal(harness.createdUrls[0]!.size, 'media-bytes'.length);

    assert.equal(harness.anchors.length, 1);
    const anchor = harness.anchors[0]!;
    assert.equal(anchor.href, 'blob:mock-1');
    assert.equal(anchor.download.includes('Café 写真'), true);
    assert.equal(anchor.download.endsWith('.png'), true);
    assert.equal(anchor.download.includes('/'), false);
    assert.equal(anchor.download.includes('\\'), false);
    assert.equal(
      [...anchor.download].every((char) => {
        const code = char.codePointAt(0) ?? 0;
        return code > 0x1f && code !== 0x7f;
      }),
      true,
    );
    assert.equal(anchor.download.startsWith('..'), false);
    assert.equal(anchor.clicked, 1);
    assert.equal(anchor.removed, 1);
    assert.deepEqual(harness.revokedUrls, ['blob:mock-1']);
  } finally {
    harness.restore();
  }
});
