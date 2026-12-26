import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import type { CompileReport } from '../../shared/types.ts';
import {
  buildOpenAiSpeechRequest,
  createOpenAiAdapter,
  executeSpeech,
} from '../../server/adapters/openai.ts';
import type {
  ConnectionSecret,
  LoadedInput,
  ProviderAdapter,
} from '../../server/adapters/types.ts';
import { startFakeProvider, type FakeProvider, type FakeRequest } from '../helpers/fake-provider.ts';

const PNG_1 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PNG_2 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6]);
const PNG_B64_1 = Buffer.from(PNG_1).toString('base64');
const PNG_B64_2 = Buffer.from(PNG_2).toString('base64');

function makeConn(baseUrl: string, overrides: Partial<ConnectionSecret> = {}): ConnectionSecret {
  return {
    id: 'con_1',
    name: 'Test',
    adapter: 'openai',
    baseUrl,
    hasKey: true,
    keyLast4: '1234',
    headers: {},
    enabled: true,
    routingPriority: 100,
    concurrency: 1,
    createdAt: '2026-12-26T00:00:00.000Z',
    lastSyncAt: null,
    apiKey: 'sk-test-1234',
    ...overrides,
  };
}

function makeReport(
  baseUrl: string,
  nativeParams: Record<string, unknown> = {},
  overrides: Partial<CompileReport> = {},
): CompileReport {
  return {
    kind: 'image',
    target: {
      mode: 'pinned',
      connectionId: 'con_1',
      connectionName: 'Test',
      adapter: 'openai',
      modelId: 'sd-cpp-local',
      displayName: 'sd-cpp-local',
    },
    prompt: 'a red fox',
    finalPrompt: 'a red fox',
    nativeParams,
    promptGuided: [],
    inputs: [],
    estimate: { usd: null, basis: 'unknown' },
    warnings: [],
    request: {
      adapter: 'openai',
      method: 'POST',
      url: `${baseUrl}/images/generations`,
      body: {},
    },
    compiledAt: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

function makeInput(index: number, bytes: Uint8Array): LoadedInput {
  return {
    assetId: `ast_${index}`,
    role: 'reference',
    kind: 'image',
    mime: 'image/png',
    ext: 'png',
    bytes,
  };
}

async function withProvider(
  handler: (req: FakeRequest) => ReturnType<Parameters<typeof startFakeProvider>[0]> extends never
    ? never
    : { status: number; headers?: Record<string, string>; body?: string | Buffer | Uint8Array | object },
  fn: (provider: FakeProvider) => Promise<void>,
): Promise<void> {
  const provider = await startFakeProvider(handler as Parameters<typeof startFakeProvider>[0]);
  try {
    await fn(provider);
  } finally {
    await provider.close();
  }
}

const signal = () => new AbortController().signal;

test('discovery lists ids in provider order, skips unsupported models, and warns', async () => {
  await withProvider(
    (req) => {
      assert.equal(req.method, 'GET');
      assert.equal(req.path, '/v1/models');
      return {
        status: 200,
        body: {
          data: [
            { id: 'sd-cpp-local' },
            { id: 'nomic-embed-text' },
            { id: 'llava-13b' },
            { id: 'kokoro-tts' },
          ],
        },
      };
    },
    async (provider) => {
      const adapter: ProviderAdapter = createOpenAiAdapter();
      const conn = makeConn(`${provider.baseUrl}/v1`, {
        headers: { 'X-Custom': 'custom-value' },
      });
      const result = await adapter.discoverModels(conn, signal());
      assert.deepEqual(
        result.models.map((model) => model.modelId),
        ['sd-cpp-local', 'llava-13b', 'kokoro-tts'],
      );
      assert.deepEqual(result.warnings, ['Excluded 1 unsupported model(s): nomic-embed-text']);
      for (const model of result.models) {
        assert.equal(model.connectionId, 'con_1');
        assert.equal(model.source, 'inferred');
      }
      const request = provider.requests[0]!;
      assert.equal(request.headers.authorization, 'Bearer sk-test-1234');
      assert.equal(request.headers['x-custom'], 'custom-value');
    },
  );
});

test('testConnection maps 401 to provider_auth and counts models on 200', async () => {
  let mode: 'unauthorized' | 'ok' = 'unauthorized';
  await withProvider(
    () => {
      if (mode === 'unauthorized') {
        return { status: 401, body: { error: { message: 'bad key sk-test-1234' } } };
      }
      return { status: 200, body: { data: [{ id: 'a' }, { id: 'b' }] } };
    },
    async (provider) => {
      const adapter = createOpenAiAdapter();
      const conn = makeConn(`${provider.baseUrl}/v1`);
      const unauthorized = await adapter.testConnection(conn, signal());
      assert.equal(unauthorized.ok, false);
      assert.equal(unauthorized.code, 'provider_auth');
      assert.match(unauthorized.message ?? '', /401/);
      assert.equal(unauthorized.message?.includes('sk-test-1234'), false);

      mode = 'ok';
      const ok = await adapter.testConnection(conn, signal());
      assert.deepEqual(ok, { ok: true, modelCount: 2 });
    },
  );
});

test('generate sends the expected JSON body and decodes two base64 PNGs', async () => {
  let received: Record<string, unknown> | null = null;
  await withProvider(
    (req) => {
      assert.equal(req.method, 'POST');
      assert.equal(req.path, '/v1/images/generations');
      received = JSON.parse(req.body) as Record<string, unknown>;
      return { status: 200, body: { data: [{ b64_json: PNG_B64_1 }, { b64_json: PNG_B64_2 }] } };
    },
    async (provider) => {
      const adapter = createOpenAiAdapter();
      const conn = makeConn(`${provider.baseUrl}/v1`, { headers: { 'X-Custom': 'yes' } });
      const report = makeReport(`${provider.baseUrl}/v1`, {
        n: 2,
        aspectRatio: '16:9',
        resolution: '1K',
      });
      const result = await adapter.execute(conn, report, [], { signal: signal() });
      assert.deepEqual(received, {
        model: 'sd-cpp-local',
        prompt: 'a red fox',
        n: 2,
        size: '1536x864',
        response_format: 'b64_json',
      });
      assert.equal(result.outputs.length, 2);
      assert.deepEqual(result.outputs[0]!.bytes, PNG_1);
      assert.deepEqual(result.outputs[1]!.bytes, PNG_2);
      assert.equal(result.outputs[0]!.mime, 'image/png');
      assert.equal(result.outputs[0]!.kind, 'image');
      assert.equal(result.costActualUsd, 0);
      const request = provider.requests[0]!;
      assert.equal(request.headers.authorization, 'Bearer sk-test-1234');
      assert.equal(request.headers['x-custom'], 'yes');
      assert.match(String(request.headers['content-type']), /application\/json/);
    },
  );
});

test('generate includes seed and negative_prompt only when supplied', async () => {
  let received: Record<string, unknown> | null = null;
  await withProvider(
    (req) => {
      received = JSON.parse(req.body) as Record<string, unknown>;
      return { status: 200, body: { data: [{ b64_json: PNG_B64_1 }] } };
    },
    async (provider) => {
      const adapter = createOpenAiAdapter();
      const conn = makeConn(`${provider.baseUrl}/v1`);
      const report = makeReport(`${provider.baseUrl}/v1`, {
        seed: 42,
        negativePrompt: 'blurry',
      });
      await adapter.execute(conn, report, [], { signal: signal() });
      assert.deepEqual(received, {
        model: 'sd-cpp-local',
        prompt: 'a red fox',
        n: 1,
        size: '1024x1024',
        response_format: 'b64_json',
        seed: 42,
        negative_prompt: 'blurry',
      });
    },
  );
});

test('edit sends multipart image[] parts with fields and no response_format', async () => {
  let request: FakeRequest | null = null;
  await withProvider(
    (req) => {
      request = req;
      return { status: 200, body: { data: [{ b64_json: PNG_B64_1 }] } };
    },
    async (provider) => {
      const adapter = createOpenAiAdapter();
      const conn = makeConn(`${provider.baseUrl}/v1`);
      const report = makeReport(`${provider.baseUrl}/v1`, {
        n: 2,
        aspectRatio: '16:9',
        resolution: '1K',
        seed: 7,
        negativePrompt: 'blurry',
      });
      const inputs = [makeInput(0, PNG_1), makeInput(1, PNG_2)];
      const result = await adapter.execute(conn, report, inputs, { signal: signal() });
      assert.ok(request);
      const seen = request as FakeRequest;
      assert.equal(seen.method, 'POST');
      assert.equal(seen.path, '/v1/images/edits');
      assert.match(String(seen.headers['content-type']), /^multipart\/form-data; boundary=/);
      assert.equal(seen.headers.authorization, 'Bearer sk-test-1234');
      assert.equal((seen.body.match(/name="image\[\]"/g) ?? []).length, 2);
      assert.match(seen.body, /filename="input-0\.png"/);
      assert.match(seen.body, /filename="input-1\.png"/);
      assert.match(seen.body, /name="model"\r\n\r\nsd-cpp-local/);
      assert.match(seen.body, /name="prompt"\r\n\r\na red fox/);
      assert.match(seen.body, /name="n"\r\n\r\n2/);
      assert.match(seen.body, /name="size"\r\n\r\n1536x864/);
      assert.match(seen.body, /name="seed"\r\n\r\n7/);
      assert.match(seen.body, /name="negative_prompt"\r\n\r\nblurry/);
      assert.equal(seen.body.includes('response_format'), false);
      assert.equal(seen.body.includes('b64_json'), false);
      assert.deepEqual(result.outputs[0]!.bytes, PNG_1);
      assert.equal(result.outputs[0]!.mime, 'image/png');
    },
  );
});

test('url outputs download from the same origin with connection headers', async () => {
  await withProvider(
    (req) => {
      if (req.path === '/v1/images/generations') {
        return { status: 200, body: { data: [{ url: '/files/out.png' }] } };
      }
      if (req.path === '/files/out.png') {
        return { status: 200, headers: { 'Content-Type': 'image/png' }, body: PNG_2 };
      }
      return { status: 404, body: { error: 'nope' } };
    },
    async (provider) => {
      const adapter = createOpenAiAdapter();
      const conn = makeConn(`${provider.baseUrl}/v1`, { headers: { 'X-Custom': 'yes' } });
      const report = makeReport(`${provider.baseUrl}/v1`);
      const result = await adapter.execute(conn, report, [], { signal: signal() });
      assert.deepEqual(result.outputs[0]!.bytes, PNG_2);
      const fileReq = provider.requests.find((req) => req.path === '/files/out.png');
      assert.ok(fileReq);
      assert.equal(fileReq.headers.authorization, 'Bearer sk-test-1234');
      assert.equal(fileReq.headers['x-custom'], 'yes');
      assert.equal(fileReq.method, 'GET');
    },
  );
});

test('url outputs on another origin obey allowPrivateDownloads and never send auth', async () => {
  let cdnHeaders: Record<string, string | string[] | undefined> | null = null;
  const cdn = await startFakeProvider((req) => {
    if (req.path === '/signed.png') {
      cdnHeaders = req.headers;
      return { status: 200, headers: { 'Content-Type': 'image/png' }, body: PNG_2 };
    }
    return { status: 404, body: { error: 'nope' } };
  });
  try {
    await withProvider(
      (req) => {
        if (req.path === '/v1/images/generations') {
          return { status: 200, body: { data: [{ url: `${cdn.baseUrl}/signed.png?token=abc` }] } };
        }
        return { status: 404, body: { error: 'nope' } };
      },
      async (provider) => {
        const conn = makeConn(`${provider.baseUrl}/v1`, { headers: { 'X-Custom': 'yes' } });
        const report = makeReport(`${provider.baseUrl}/v1`);

        const strict = createOpenAiAdapter();
        await assert.rejects(
          () => strict.execute(conn, report, [], { signal: signal() }),
          (error: unknown) => error instanceof ApiError && error.code === 'invalid_provider_response',
        );
        assert.equal(cdnHeaders, null);
        assert.equal(
          provider.requests.some((req) => req.path === '/signed.png'),
          false,
        );

        const permissive = createOpenAiAdapter({ allowPrivateDownloads: true });
        const result = await permissive.execute(conn, report, [], { signal: signal() });
        assert.deepEqual(result.outputs[0]!.bytes, PNG_2);
        assert.ok(cdnHeaders);
        assert.equal(cdnHeaders?.authorization, undefined);
        assert.equal(cdnHeaders?.['x-custom'], undefined);
      },
    );
  } finally {
    await cdn.close();
  }
});

test('chat returns text from string or parts, forwards auth, and maps provider failures', async () => {
  let mode: 'string' | 'parts' | 'error' | 'redirect' = 'string';
  const sink = await startFakeProvider(() => ({
    status: 200,
    body: { choices: [{ message: { content: 'should not be called' } }] },
  }));
  try {
    await withProvider(
      (req) => {
        if (mode === 'error') {
          return { status: 500, body: { error: { message: 'boom sk-test-1234' } } };
        }
        if (mode === 'redirect') {
          return {
            status: 302,
            headers: { Location: `${sink.baseUrl}/sink` },
            body: '',
          };
        }
        if (mode === 'parts') {
          return {
            status: 200,
            body: {
              choices: [
                {
                  message: {
                    content: [
                      { type: 'text', text: 'hel' },
                      { type: 'text', text: 'lo' },
                    ],
                  },
                },
              ],
            },
          };
        }
        return { status: 200, body: { choices: [{ message: { content: 'hello there' } }] } };
      },
      async (provider) => {
        const adapter = createOpenAiAdapter();
        const conn = makeConn(`${provider.baseUrl}/v1`, { headers: { 'X-Custom': 'yes' } });
        const messages = [{ role: 'user', content: 'hi' }];

        const first = await adapter.chat!(
          conn,
          { model: 'llava-13b', messages, temperature: 0.2, max_tokens: 50 },
          signal(),
        );
        assert.equal(first.text, 'hello there');
        assert.equal(first.costActualUsd, 0);
        const sent = provider.requests[0]!;
        assert.equal(sent.method, 'POST');
        assert.equal(sent.path, '/v1/chat/completions');
        assert.equal(sent.headers.authorization, 'Bearer sk-test-1234');
        assert.equal(sent.headers['x-custom'], 'yes');
        assert.deepEqual(JSON.parse(sent.body), {
          model: 'llava-13b',
          messages,
          stream: false,
          temperature: 0.2,
          max_tokens: 50,
        });

        mode = 'parts';
        const parts = await adapter.chat!(conn, { model: 'llava-13b', messages }, signal());
        assert.equal(parts.text, 'hello');

        mode = 'error';
        await assert.rejects(
          () => adapter.chat!(conn, { model: 'llava-13b', messages }, signal()),
          (error: unknown) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.code, 'provider_error');
            assert.equal(error.retryable, true);
            assert.match(error.message, /500/);
            assert.match(error.message, /boom/);
            assert.equal(error.message.includes('sk-test-1234'), false);
            return true;
          },
        );

        mode = 'redirect';
        await assert.rejects(
          () => adapter.chat!(conn, { model: 'llava-13b', messages }, signal()),
          (error: unknown) => error instanceof ApiError && error.code === 'connection_failed',
        );
        assert.equal(sink.requests.length, 0);
      },
    );
  } finally {
    await sink.close();
  }
});

test('speech helper builds the expected request and executeSpeech posts it', async () => {
  const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 1, 2, 3]);
  await withProvider(
    (req) => {
      assert.equal(req.method, 'POST');
      assert.equal(req.path, '/v1/audio/speech');
      return { status: 200, headers: { 'Content-Type': 'audio/mpeg' }, body: audioBytes };
    },
    async (provider) => {
      const conn = makeConn(`${provider.baseUrl}/v1`, { headers: { 'X-Custom': 'yes' } });
      const built = buildOpenAiSpeechRequest(
        conn,
        { model: 'kokoro-tts', input: 'Hello world', voice: 'af_heart' },
        conn.baseUrl,
      );
      assert.equal(built.url, `${provider.baseUrl}/v1/audio/speech`);
      assert.equal(built.headers.Authorization, 'Bearer sk-test-1234');
      assert.equal(built.headers['X-Custom'], 'yes');
      assert.equal(built.headers['Content-Type'], 'application/json');
      assert.deepEqual(built.body, {
        model: 'kokoro-tts',
        input: 'Hello world',
        voice: 'af_heart',
        response_format: 'mp3',
      });

      const wavBuilt = buildOpenAiSpeechRequest(
        conn,
        { model: 'kokoro-tts', input: 'Hi', voice: 'af_heart', responseFormat: 'wav' },
        conn.baseUrl,
      );
      assert.equal(wavBuilt.body.response_format, 'wav');

      const result = await executeSpeech(
        conn,
        { model: 'kokoro-tts', input: 'Hello world', voice: 'af_heart' },
        { signal: signal() },
      );
      assert.deepEqual(result.bytes, audioBytes);
      assert.equal(result.mime, 'audio/mpeg');
      const request = provider.requests[0]!;
      assert.equal(request.headers.authorization, 'Bearer sk-test-1234');
      assert.equal(request.headers['x-custom'], 'yes');
      assert.match(String(request.headers['content-type']), /application\/json/);
      assert.deepEqual(JSON.parse(request.body), built.body);
    },
  );
});

test('previewRequest shows the target URL and body without auth', () => {
  const adapter = createOpenAiAdapter();
  const conn = makeConn('http://localhost:1234/v1');
  const textReport = makeReport('http://localhost:1234/v1', {
    n: 1,
    aspectRatio: '1:1',
    resolution: '1K',
  });
  const preview = adapter.previewRequest(conn, textReport, []);
  assert.equal(preview.adapter, 'openai');
  assert.equal(preview.method, 'POST');
  assert.equal(preview.url, 'http://localhost:1234/v1/images/generations');
  assert.deepEqual(preview.body, {
    model: 'sd-cpp-local',
    prompt: 'a red fox',
    n: 1,
    size: '1024x1024',
    response_format: 'b64_json',
  });
  const serialized = JSON.stringify(preview);
  assert.equal(serialized.includes('sk-test-1234'), false);
  assert.equal(serialized.includes('Bearer'), false);

  const editPreview = adapter.previewRequest(conn, makeReport('http://localhost:1234/v1'), [
    { assetId: 'ast_1', role: 'reference', kind: 'image', mime: 'image/png', ext: 'png' },
    { assetId: 'ast_2', role: 'reference', kind: 'image', mime: 'image/png', ext: 'png' },
  ]);
  assert.equal(editPreview.url, 'http://localhost:1234/v1/images/edits');
  const editBody = editPreview.body as Record<string, unknown>;
  assert.equal(editBody['image[]'], '[multipart: image[] = 2 file(s)]');
  assert.equal('response_format' in editBody, false);
  assert.equal(JSON.stringify(editPreview).includes('sk-test-1234'), false);
});

test('video reports are rejected with missing_capability', async () => {
  const adapter = createOpenAiAdapter();
  const conn = makeConn(`${'http://127.0.0.1:9'}/v1`);
  const report = makeReport('http://127.0.0.1:9/v1', {}, { kind: 'video' });
  await assert.rejects(
    () => adapter.execute(conn, report, [], { signal: signal() }),
    (error: unknown) => error instanceof ApiError && error.code === 'missing_capability',
  );
  assert.throws(
    () => adapter.previewRequest(conn, report, []),
    (error: unknown) => error instanceof ApiError && error.code === 'missing_capability',
  );
});
