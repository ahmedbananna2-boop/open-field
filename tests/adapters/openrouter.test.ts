import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import type { CompileReport, InputRole } from '../../shared/types.ts';
import { createOpenRouterAdapter } from '../../server/adapters/openrouter.ts';
import type { ConnectionSecret, LoadedInput } from '../../server/adapters/types.ts';
import { startFakeProvider, type FakeProvider, type FakeRequest, type FakeResponse } from '../helpers/fake-provider.ts';

const PNG_1 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PNG_2 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6]);
const MP4 = Uint8Array.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
]);
const PNG_B64_1 = Buffer.from(PNG_1).toString('base64');
const BASE64_DATA_URL = `data:image/png;base64,${PNG_B64_1}`;
const NOW_MS = 1_700_000_000_000;

function makeConn(baseUrl: string, overrides: Partial<ConnectionSecret> = {}): ConnectionSecret {
  return {
    id: 'conn_or',
    name: 'OpenRouter',
    adapter: 'openrouter',
    baseUrl,
    hasKey: true,
    keyLast4: 'key1',
    headers: { 'X-Custom': 'custom-value' },
    enabled: true,
    routingPriority: 100,
    concurrency: 2,
    createdAt: '2026-12-26T00:00:00.000Z',
    lastSyncAt: null,
    apiKey: 'or-secret-key',
    ...overrides,
  };
}

function makeReport(
  kind: 'image' | 'video',
  nativeParams: Record<string, unknown> = {},
  overrides: Partial<CompileReport> = {},
): CompileReport {
  const modelId = kind === 'video' ? 'google/veo-3.1' : 'bytedance-seed/seedream-4.5';
  return {
    kind,
    target: {
      mode: 'pinned',
      connectionId: 'conn_or',
      connectionName: 'OpenRouter',
      adapter: 'openrouter',
      modelId,
      displayName: modelId,
    },
    prompt: 'a red fox',
    finalPrompt: 'a red fox',
    nativeParams,
    promptGuided: [],
    inputs: [],
    estimate: { usd: null, basis: 'unknown' },
    warnings: [],
    request: {
      adapter: 'openrouter',
      method: 'POST',
      url: 'http://preview.invalid',
      body: {},
    },
    compiledAt: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

function makeInput(
  role: InputRole,
  bytes: Uint8Array = PNG_1,
  meta?: Record<string, unknown>,
): LoadedInput {
  return {
    assetId: `ast_${role}`,
    role,
    kind: 'image',
    mime: 'image/png',
    ext: 'png',
    bytes,
    ...(meta ? { meta } : {}),
  };
}

async function withProvider(
  handler: (req: FakeRequest, provider: FakeProvider) => FakeResponse | Promise<FakeResponse>,
  fn: (provider: FakeProvider) => Promise<void>,
): Promise<void> {
  let provider!: FakeProvider;
  provider = await startFakeProvider((req) => handler(req, provider));
  try {
    await fn(provider);
  } finally {
    await provider.close();
  }
}

const signal = () => new AbortController().signal;

test('async image submit sends mapped native fields and returns a pollable job', async () => {
  await withProvider(
    (req, provider) => {
      if (req.method === 'POST' && req.path === '/api/v1/images/jobs') {
        return {
          status: 200,
          body: {
            id: 'imgjob1',
            polling_url: `${provider.baseUrl}/api/v1/images/jobs/imgjob1`,
          },
        };
      }
      return { status: 404, body: { error: 'not found' } };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({
        allowPrivateDownloads: true,
        now: () => NOW_MS,
      });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const report = makeReport('image', {
        n: 2,
        aspectRatio: '16:9',
        resolution: '2K',
        seed: 42,
        quality: 'hd',
        outputFormat: 'png',
        negativePrompt: 'blurry',
      });

      const result = await adapter.execute(conn, report, [], { signal: signal() });
      assert.deepEqual(result.outputs, []);
      assert.deepEqual(result.providerJob, {
        providerJobId: 'imgjob1',
        pollingUrl: `${provider.baseUrl}/api/v1/images/jobs/imgjob1`,
        pollKind: 'image',
        submittedAt: NOW_MS,
      });

      const submit = provider.requests[0]!;
      assert.equal(submit.method, 'POST');
      assert.equal(submit.path, '/api/v1/images/jobs');
      assert.equal(submit.headers.authorization, 'Bearer or-secret-key');
      assert.equal(submit.headers['x-custom'], 'custom-value');
      assert.match(String(submit.headers['content-type']), /application\/json/);
      assert.deepEqual(JSON.parse(submit.body), {
        model: 'bytedance-seed/seedream-4.5',
        prompt: 'a red fox',
        n: 2,
        aspect_ratio: '16:9',
        resolution: '2K',
        seed: 42,
        quality: 'hd',
        output_format: 'png',
        negative_prompt: 'blurry',
      });
    },
  );
});

test('image poll maps statuses, downloads completed urls publicly, and reports cost', async () => {
  let pollCount = 0;
  await withProvider(
    (req, provider) => {
      if (req.path === '/api/v1/images/jobs/imgjob1' && req.method === 'GET') {
        pollCount += 1;
        if (pollCount === 1) return { status: 200, body: { status: 'in_progress' } };
        return {
          status: 200,
          body: {
            status: 'completed',
            urls: [`${provider.baseUrl}/files/out.png`],
            usage: { cost: 0.04 },
          },
        };
      }
      if (req.path === '/files/out.png') {
        return { status: 200, headers: { 'Content-Type': 'image/png' }, body: PNG_2 };
      }
      return { status: 404, body: { error: 'not found' } };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const ref = {
        providerJobId: 'imgjob1',
        pollingUrl: `${provider.baseUrl}/api/v1/images/jobs/imgjob1`,
        pollKind: 'image' as const,
        submittedAt: NOW_MS,
      };

      const running = await adapter.pollJob!(conn, ref, { signal: signal() });
      assert.equal(running.status, 'running');

      const completed = await adapter.pollJob!(conn, ref, { signal: signal() });
      assert.equal(completed.status, 'completed');
      assert.equal(completed.costActualUsd, 0.04);
      assert.equal(completed.outputs?.length, 1);
      assert.deepEqual(completed.outputs?.[0]?.bytes, PNG_2);
      assert.equal(completed.outputs?.[0]?.kind, 'image');
      assert.equal(completed.outputs?.[0]?.mime, 'image/png');

      const polls = provider.requests.filter((req) => req.path === '/api/v1/images/jobs/imgjob1');
      assert.equal(polls.length, 2);
      for (const poll of polls) {
        assert.equal(poll.headers.authorization, 'Bearer or-secret-key');
        assert.equal(poll.headers['x-custom'], 'custom-value');
      }
      const download = provider.requests.find((req) => req.path === '/files/out.png');
      assert.ok(download);
      assert.equal(download.headers.authorization, undefined);
      assert.equal(download.headers['x-custom'], undefined);
    },
  );
});

test('sync image edit sends data URL references and image_edit_details, and parses b64 and url items', async () => {
  let sentBody: Record<string, unknown> | null = null;
  await withProvider(
    (req, provider) => {
      if (req.method === 'POST' && req.path === '/api/v1/images') {
        sentBody = JSON.parse(req.body) as Record<string, unknown>;
        return {
          status: 200,
          body: {
            data: [
              {
                b64_json: PNG_B64_1,
                image_edit_details: [
                  { type: 'image_edit.encrypted', format: 'openai-images-v1', data: 'server-1' },
                ],
              },
              {
                url: `${provider.baseUrl}/files/edit-out.png`,
                image_edit_details: [
                  { type: 'image_edit.encrypted', format: 'openai-images-v1', data: 'server-2' },
                ],
              },
            ],
            usage: { cost: 0.07 },
          },
        };
      }
      if (req.path === '/files/edit-out.png') {
        return { status: 200, headers: { 'Content-Type': 'image/png' }, body: PNG_2 };
      }
      return { status: 404, body: { error: 'not found' } };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const report = makeReport('image', {
        n: 1,
        aspectRatio: '1:1',
        resolution: '1K',
        seed: 7,
        negativePrompt: 'blurry',
      });
      const details = [
        { type: 'image_edit.encrypted', format: 'openai-images-v1', data: 'client-1' },
        { type: 'image_edit.encrypted', format: 'openai-images-v1', data: 'client-2' },
      ];
      const inputs = [
        makeInput('reference', PNG_1, { openrouterImageEditDetails: details }),
        makeInput('reference', PNG_2),
      ];

      const result = await adapter.execute(conn, report, inputs, { signal: signal() });
      assert.ok(sentBody);
      const body = sentBody as Record<string, unknown>;
      assert.equal(body.model, 'bytedance-seed/seedream-4.5');
      assert.equal(body.prompt, 'a red fox');
      assert.equal(body.n, 1);
      assert.equal(body.aspect_ratio, '1:1');
      assert.equal(body.resolution, '1K');
      assert.equal(body.seed, 7);
      assert.equal(body.negative_prompt, 'blurry');
      assert.equal(body.response_format, 'url');
      assert.deepEqual(body.image_edit_details, [details[0]]);
      assert.deepEqual(body.input_references, [
        { type: 'image_url', image_url: { url: BASE64_DATA_URL } },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(PNG_2).toString('base64')}` } },
      ]);

      const request = provider.requests.find((req) => req.path === '/api/v1/images')!;
      assert.equal(request.headers.authorization, 'Bearer or-secret-key');
      assert.equal(request.headers['x-custom'], 'custom-value');
      assert.match(String(request.headers['content-type']), /application\/json/);

      assert.equal(result.costActualUsd, 0.07);
      assert.equal(result.outputs.length, 2);
      assert.deepEqual(result.outputs[0]!.bytes, PNG_1);
      assert.equal(result.outputs[0]!.mime, 'image/png');
      assert.deepEqual(result.outputs[0]!.meta, {
        openrouterImageEditDetails: [
          { type: 'image_edit.encrypted', format: 'openai-images-v1', data: 'server-1' },
        ],
      });
      assert.deepEqual(result.outputs[1]!.bytes, PNG_2);
      assert.deepEqual(result.outputs[1]!.meta, {
        openrouterImageEditDetails: [
          { type: 'image_edit.encrypted', format: 'openai-images-v1', data: 'server-2' },
        ],
      });

      const download = provider.requests.find((req) => req.path === '/files/edit-out.png');
      assert.ok(download);
      assert.equal(download.headers.authorization, undefined);
    },
  );
});

test('image submissions map payment and rate limit errors and returned poll urls are validated', async () => {
  let mode: '402' | '429' | 'bad-url' = '402';
  await withProvider(
    (req) => {
      if (req.path !== '/api/v1/images/jobs') return { status: 404, body: {} };
      if (mode === '402') return { status: 402, body: { error: { message: 'credits needed' } } };
      if (mode === '429') return { status: 429, body: { error: { message: 'slow down' } } };
      return {
        status: 200,
        body: { id: 'bad', polling_url: 'https://evil.example/api/v1/images/jobs/bad' },
      };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const report = makeReport('image');

      await assert.rejects(
        () => adapter.execute(conn, report, [], { signal: signal() }),
        (error: unknown) => error instanceof ApiError && error.code === 'payment_required',
      );
      mode = '429';
      await assert.rejects(
        () => adapter.execute(conn, report, [], { signal: signal() }),
        (error: unknown) => error instanceof ApiError && error.code === 'rate_limited',
      );
      mode = 'bad-url';
      await assert.rejects(
        () => adapter.execute(conn, report, [], { signal: signal() }),
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === 'invalid_provider_response' &&
          /Unexpected provider URL/.test(error.message),
      );
    },
  );
});

test('video submit sends frame_images, returns a job, and polls through pending, running, completed', async () => {
  let pollCount = 0;
  let submitBody: Record<string, unknown> | null = null;
  await withProvider(
    (req, provider) => {
      if (req.method === 'POST' && req.path === '/api/v1/videos') {
        submitBody = JSON.parse(req.body) as Record<string, unknown>;
        return {
          status: 202,
          body: {
            id: 'vidjob1',
            polling_url: `${provider.baseUrl}/api/v1/videos/vidjob1`,
          },
        };
      }
      if (req.method === 'GET' && req.path === '/api/v1/videos/vidjob1') {
        pollCount += 1;
        if (pollCount === 1) return { status: 200, body: { status: 'pending' } };
        if (pollCount === 2) return { status: 200, body: { status: 'in_progress' } };
        return {
          status: 200,
          body: {
            status: 'completed',
            unsigned_urls: [`${provider.baseUrl}/api/v1/videos/vidjob1/content`],
            usage: { cost: 0.5 },
          },
        };
      }
      if (req.method === 'GET' && req.path === '/api/v1/videos/vidjob1/content') {
        return { status: 200, headers: { 'Content-Type': 'video/mp4' }, body: MP4 };
      }
      return { status: 404, body: { error: 'not found' } };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({
        allowPrivateDownloads: true,
        now: () => NOW_MS,
      });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const report = makeReport('video', {
        durationSec: 8,
        aspectRatio: '16:9',
        resolution: '1080p',
        generateAudio: true,
        seed: 7,
      });
      const frame = makeInput('first_frame', PNG_1);

      const submitted = await adapter.execute(conn, report, [frame], { signal: signal() });
      assert.equal(submitted.providerJob?.providerJobId, 'vidjob1');
      assert.equal(submitted.providerJob?.pollingUrl, `${provider.baseUrl}/api/v1/videos/vidjob1`);
      assert.equal(submitted.providerJob?.pollKind, 'video');
      assert.equal(submitted.providerJob?.submittedAt, NOW_MS);

      assert.deepEqual(submitBody, {
        model: 'google/veo-3.1',
        prompt: 'a red fox',
        duration: 8,
        aspect_ratio: '16:9',
        resolution: '1080p',
        generate_audio: true,
        seed: 7,
        frame_images: [
          {
            type: 'image_url',
            image_url: { url: BASE64_DATA_URL },
            frame_type: 'first_frame',
          },
        ],
      });
      const submit = provider.requests.find((req) => req.path === '/api/v1/videos')!;
      assert.equal(submit.headers.authorization, 'Bearer or-secret-key');
      assert.equal(submit.headers['x-custom'], 'custom-value');

      const ref = submitted.providerJob!;
      assert.equal((await adapter.pollJob!(conn, ref, { signal: signal() })).status, 'pending');
      assert.equal((await adapter.pollJob!(conn, ref, { signal: signal() })).status, 'running');
      const completed = await adapter.pollJob!(conn, ref, { signal: signal() });
      assert.equal(completed.status, 'completed');
      assert.equal(completed.costActualUsd, 0.5);
      assert.equal(completed.outputs?.length, 1);
      assert.deepEqual(completed.outputs?.[0]?.bytes, MP4);
      assert.equal(completed.outputs?.[0]?.kind, 'video');
      assert.equal(completed.outputs?.[0]?.mime, 'video/mp4');

      const download = provider.requests.find((req) => req.path === '/api/v1/videos/vidjob1/content');
      assert.ok(download);
      assert.equal(download.headers.authorization, 'Bearer or-secret-key');
      assert.equal(download.headers['x-custom'], 'custom-value');
    },
  );
});

test('video submit sends input_references for reference inputs and never mixes frame_images', async () => {
  let submitBody: Record<string, unknown> | null = null;
  await withProvider(
    (req, provider) => {
      if (req.method === 'POST' && req.path === '/api/v1/videos') {
        submitBody = JSON.parse(req.body) as Record<string, unknown>;
        return {
          status: 202,
          body: { id: 'vidref', polling_url: `${provider.baseUrl}/api/v1/videos/vidref` },
        };
      }
      return { status: 404, body: {} };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const report = makeReport('video', { durationSec: 4 });
      await adapter.execute(conn, report, [makeInput('reference', PNG_2)], { signal: signal() });
      assert.deepEqual(submitBody, {
        model: 'google/veo-3.1',
        prompt: 'a red fox',
        duration: 4,
        input_references: [
          { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(PNG_2).toString('base64')}` } },
        ],
      });
    },
  );
});

test('video poll reports failed states and rejects invalid poll URLs before fetch', async () => {
  let status: 'failed' | 'cancelled' | 'expired' | 'completed-empty' = 'failed';
  await withProvider(
    (req) => {
      if (req.path === '/api/v1/videos/v1') {
        if (status === 'failed') {
          return { status: 200, body: { status: 'failed', error: { message: 'content policy' } } };
        }
        if (status === 'cancelled') {
          return { status: 200, body: { status: 'cancelled', error: 'user cancelled' } };
        }
        if (status === 'expired') return { status: 200, body: { status: 'expired' } };
        return { status: 200, body: { status: 'completed', unsigned_urls: [] } };
      }
      return { status: 404, body: {} };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const ref = {
        providerJobId: 'v1',
        pollingUrl: `${provider.baseUrl}/api/v1/videos/v1`,
        pollKind: 'video' as const,
        submittedAt: NOW_MS,
      };

      assert.deepEqual(await adapter.pollJob!(conn, ref, { signal: signal() }), {
        status: 'failed',
        error: { message: 'content policy' },
      });
      status = 'cancelled';
      assert.deepEqual(await adapter.pollJob!(conn, ref, { signal: signal() }), {
        status: 'failed',
        error: { message: 'user cancelled' },
      });
      status = 'expired';
      const expired = await adapter.pollJob!(conn, ref, { signal: signal() });
      assert.equal(expired.status, 'failed');
      assert.match(expired.error?.message ?? '', /expired/i);
      status = 'completed-empty';
      await assert.rejects(
        () => adapter.pollJob!(conn, ref, { signal: signal() }),
        (error: unknown) => error instanceof ApiError && error.code === 'invalid_provider_response',
      );

      const before = provider.requests.length;
      for (const badUrl of [
        'https://evil.example/api/v1/videos/v1',
        `${provider.baseUrl}/api/v1/images/jobs/v1`,
        `${provider.baseUrl}/api/v1/other/videos/v1`,
      ]) {
        await assert.rejects(
          () =>
            adapter.pollJob!(
              conn,
              { ...ref, pollingUrl: badUrl },
              { signal: signal() },
            ),
          (error: unknown) =>
            error instanceof ApiError &&
            error.code === 'invalid_provider_response' &&
            /Unexpected provider URL/.test(error.message),
        );
      }
      await assert.rejects(
        () =>
          adapter.pollJob!(
            conn,
            {
              ...ref,
              pollKind: 'image',
              pollingUrl: `${provider.baseUrl}/api/v1/videos/v1`,
            },
            { signal: signal() },
          ),
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === 'invalid_provider_response' &&
          /Unexpected provider URL/.test(error.message),
      );
      assert.equal(provider.requests.length, before);
    },
  );
});

test('image poll handles failed, unknown status, and invalid poll URLs', async () => {
  let mode: 'failed' | 'unknown' | 'completed' = 'failed';
  await withProvider(
    (req, provider) => {
      if (req.path === '/api/v1/images/jobs/i1') {
        if (mode === 'failed') {
          return { status: 200, body: { status: 'failed', error: { message: 'bad prompt' } } };
        }
        if (mode === 'unknown') return { status: 200, body: { status: 'queued_elsewhere' } };
        return {
          status: 200,
          body: { status: 'completed', urls: [`${provider.baseUrl}/files/i1.png`] },
        };
      }
      if (req.path === '/files/i1.png') return { status: 200, body: PNG_1 };
      return { status: 404, body: {} };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const ref = {
        providerJobId: 'i1',
        pollingUrl: `${provider.baseUrl}/api/v1/images/jobs/i1`,
        pollKind: 'image' as const,
        submittedAt: NOW_MS,
      };

      assert.deepEqual(await adapter.pollJob!(conn, ref, { signal: signal() }), {
        status: 'failed',
        error: { message: 'bad prompt' },
      });
      mode = 'unknown';
      await assert.rejects(
        () => adapter.pollJob!(conn, ref, { signal: signal() }),
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === 'invalid_provider_response' &&
          error.retryable === false,
      );
      mode = 'completed';
      const completed = await adapter.pollJob!(conn, ref, { signal: signal() });
      assert.equal(completed.status, 'completed');
      assert.equal(completed.costActualUsd, null);
      assert.deepEqual(completed.outputs?.[0]?.bytes, PNG_1);

      const before = provider.requests.length;
      await assert.rejects(
        () =>
          adapter.pollJob!(
            conn,
            { ...ref, pollingUrl: 'https://evil.example/api/v1/images/jobs/i1' },
            { signal: signal() },
          ),
        (error: unknown) => error instanceof ApiError && error.code === 'invalid_provider_response',
      );
      assert.equal(provider.requests.length, before);
    },
  );
});

test('video poll rejects redirects on auth download and maps 500 poll errors retryably', async () => {
  let mode: 'redirect' | 'error' = 'redirect';
  await withProvider(
    (req, provider) => {
      if (req.path === '/api/v1/videos/v2') {
        if (mode === 'error') {
          return { status: 500, body: { error: { message: 'poll exploded for or-secret-key' } } };
        }
        return {
          status: 200,
          body: {
            status: 'completed',
            unsigned_urls: [`${provider.baseUrl}/api/v1/videos/v2/redirect`],
          },
        };
      }
      if (req.path === '/api/v1/videos/v2/redirect') {
        return { status: 302, headers: { Location: '/files/video.mp4' }, body: '' };
      }
      if (req.path === '/files/video.mp4') return { status: 200, body: MP4 };
      return { status: 404, body: {} };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const ref = {
        providerJobId: 'v2',
        pollingUrl: `${provider.baseUrl}/api/v1/videos/v2`,
        pollKind: 'video' as const,
        submittedAt: NOW_MS,
      };
      await assert.rejects(
        () => adapter.pollJob!(conn, ref, { signal: signal() }),
        (error: unknown) => error instanceof ApiError && error.code === 'invalid_provider_response',
      );
      assert.equal(provider.requests.some((req) => req.path === '/files/video.mp4'), false);

      mode = 'error';
      await assert.rejects(
        () => adapter.pollJob!(conn, ref, { signal: signal() }),
        (error: unknown) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.code, 'provider_error');
          assert.equal(error.retryable, true);
          assert.match(error.message, /500/);
          assert.match(error.message, /poll exploded/);
          assert.equal(error.message.includes('or-secret-key'), false);
          return true;
        },
      );
    },
  );
});

test('missing API key fails provider_auth before any network call for every method', async () => {
  await withProvider(
    () => ({ status: 200, body: {} }),
    async (provider) => {
      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      const conn = makeConn(`${provider.baseUrl}/api/v1`, { apiKey: null, hasKey: false });
      const imageReport = makeReport('image');
      const videoReport = makeReport('video');
      const ref = {
        providerJobId: 'x',
        pollingUrl: `${provider.baseUrl}/api/v1/images/jobs/x`,
        pollKind: 'image' as const,
        submittedAt: NOW_MS,
      };
      const checks = [
        () => adapter.execute(conn, imageReport, [], { signal: signal() }),
        () => adapter.execute(conn, imageReport, [makeInput('reference')], { signal: signal() }),
        () => adapter.execute(conn, videoReport, [], { signal: signal() }),
        () => adapter.pollJob!(conn, ref, { signal: signal() }),
        () =>
          adapter.chat!(
            conn,
            { model: 'anthropic/claude-3.5-sonnet', messages: [{ role: 'user', content: 'hi' }] },
            signal(),
          ),
      ];
      for (const check of checks) {
        await assert.rejects(
          check,
          (error: unknown) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.code, 'provider_auth');
            assert.equal(error.status, 502);
            return true;
          },
        );
      }
      assert.equal(provider.requests.length, 0);
      const preview = adapter.previewRequest(conn, imageReport, []);
      assert.equal(preview.url, `${provider.baseUrl}/api/v1/images/jobs`);
    },
  );
});

test('ambiguous submission handling distinguishes safe network failures from unknown outcomes', async () => {
  await withProvider(
    (req) => {
      if (req.path === '/api/v1/images/jobs' || req.path === '/api/v1/images' || req.path === '/api/v1/videos') {
        return { status: 400, body: { error: { message: 'bad request' } } };
      }
      return { status: 404, body: {} };
    },
    async (provider) => {
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const imageReport = makeReport('image');
      const editReport = makeReport('image');
      const videoReport = makeReport('video');

      const typeErrorFetch = (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch;
      const typeErrorAdapter = createOpenRouterAdapter({
        fetchImpl: typeErrorFetch,
        allowPrivateDownloads: true,
      });
      for (const call of [
        () => typeErrorAdapter.execute(conn, imageReport, [], { signal: signal() }),
        () =>
          typeErrorAdapter.execute(conn, editReport, [makeInput('reference')], {
            signal: signal(),
          }),
        () => typeErrorAdapter.execute(conn, videoReport, [], { signal: signal() }),
      ]) {
        await assert.rejects(call, (error: unknown) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.code, 'ambiguous_submission');
          assert.equal(error.status, 504);
          assert.equal(
            error.message,
            'Provider outcome unknown — check your provider dashboard before retrying.',
          );
          return true;
        });
      }

      const refusedAdapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      await assert.rejects(
        () =>
          refusedAdapter.execute(
            makeConn('http://127.0.0.1:65534/api/v1'),
            imageReport,
            [],
            { signal: signal() },
          ),
        (error: unknown) => error instanceof ApiError && error.code === 'connection_failed',
      );

      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      await assert.rejects(
        () => adapter.execute(conn, imageReport, [], { signal: signal() }),
        (error: unknown) => error instanceof ApiError && error.code === 'provider_error',
      );
    },
  );
});

test('chat forwards requests, returns text and cost, and supports content parts', async () => {
  let mode: 'text' | 'parts' | 'no-usage' = 'text';
  await withProvider(
    (req) => {
      if (req.path !== '/api/v1/chat/completions') return { status: 404, body: {} };
      if (mode === 'parts') {
        return {
          status: 200,
          body: {
            choices: [{ message: { content: [{ type: 'text', text: 'hel' }, { type: 'text', text: 'lo' }] } }],
            usage: { cost: 0.01 },
          },
        };
      }
      if (mode === 'no-usage') {
        return {
          status: 200,
          body: { choices: [{ message: { content: 'plain' } }] },
        };
      }
      return {
        status: 200,
        body: {
          choices: [{ message: { content: 'hello there' } }],
          usage: { cost: 0.0002 },
        },
      };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ allowPrivateDownloads: true });
      const conn = makeConn(`${provider.baseUrl}/api/v1`);
      const messages = [{ role: 'user', content: 'hi' }];

      const first = await adapter.chat!(
        conn,
        { model: 'anthropic/claude-3.5-sonnet', messages, temperature: 0.2, max_tokens: 50 },
        signal(),
      );
      assert.equal(first.text, 'hello there');
      assert.equal(first.costActualUsd, 0.0002);
      const request = provider.requests[0]!;
      assert.equal(request.method, 'POST');
      assert.equal(request.path, '/api/v1/chat/completions');
      assert.equal(request.headers.authorization, 'Bearer or-secret-key');
      assert.equal(request.headers['x-custom'], 'custom-value');
      assert.match(String(request.headers['content-type']), /application\/json/);
      assert.deepEqual(JSON.parse(request.body), {
        model: 'anthropic/claude-3.5-sonnet',
        messages,
        stream: false,
        temperature: 0.2,
        max_tokens: 50,
      });

      mode = 'parts';
      const parts = await adapter.chat!(
        conn,
        { model: 'anthropic/claude-3.5-sonnet', messages },
        signal(),
      );
      assert.equal(parts.text, 'hello');
      assert.equal(parts.costActualUsd, 0.01);

      mode = 'no-usage';
      const noUsage = await adapter.chat!(
        conn,
        { model: 'anthropic/claude-3.5-sonnet', messages },
        signal(),
      );
      assert.equal(noUsage.text, 'plain');
      assert.equal(noUsage.costActualUsd, null);
    },
  );
});

test('previewRequest shows OpenRouter request shape with placeholders and no credentials', () => {
  const adapter = createOpenRouterAdapter();
  const conn = makeConn('http://localhost:4321/api/v1');

  const textImage = adapter.previewRequest(
    conn,
    makeReport('image', { n: 2, aspectRatio: '16:9', resolution: '1K' }),
    [],
  );
  assert.equal(textImage.adapter, 'openrouter');
  assert.equal(textImage.method, 'POST');
  assert.equal(textImage.url, 'http://localhost:4321/api/v1/images/jobs');
  assert.deepEqual(textImage.body, {
    model: 'bytedance-seed/seedream-4.5',
    prompt: 'a red fox',
    n: 2,
    aspect_ratio: '16:9',
    resolution: '1K',
  });

  const editImage = adapter.previewRequest(conn, makeReport('image', { n: 1 }), [
    { assetId: 'ast_1', role: 'reference', kind: 'image', mime: 'image/png', ext: 'png' },
  ]);
  assert.equal(editImage.url, 'http://localhost:4321/api/v1/images');
  assert.deepEqual(editImage.body, {
    model: 'bytedance-seed/seedream-4.5',
    prompt: 'a red fox',
    n: 1,
    response_format: 'url',
    input_references: [
      { type: 'image_url', image_url: { url: '[asset:ast_1 image data URL]' } },
    ],
  });
  const serializedEdit = JSON.stringify(editImage);
  assert.equal(serializedEdit.includes('or-secret-key'), false);
  assert.equal(serializedEdit.includes('Authorization'), false);
  assert.equal(
    serializedEdit.includes('data:image/png;base64,AA=='),
    false,
  );

  const video = adapter.previewRequest(
    conn,
    makeReport('video', { durationSec: 6, generateAudio: true }),
    [{ assetId: 'frame_1', role: 'first_frame', kind: 'image', mime: 'image/png', ext: 'png' }],
  );
  assert.equal(video.url, 'http://localhost:4321/api/v1/videos');
  assert.deepEqual(video.body, {
    model: 'google/veo-3.1',
    prompt: 'a red fox',
    duration: 6,
    generate_audio: true,
    frame_images: [
      {
        type: 'image_url',
        image_url: { url: '[asset:frame_1 image data URL]' },
        frame_type: 'first_frame',
      },
    ],
  });
  const serializedVideo = JSON.stringify(video);
  assert.equal(serializedVideo.includes('or-secret-key'), false);
  assert.equal(serializedVideo.includes('base64,'), false);
});
