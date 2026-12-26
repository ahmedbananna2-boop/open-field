import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import { createOpenRouterAdapter } from '../../server/adapters/openrouter.ts';
import type { ConnectionSecret } from '../../server/adapters/types.ts';
import { mapOpenRouterModels } from '../../server/capabilities/openrouter.ts';
import {
  openrouterChatModel,
  openrouterEditOnlyEndpointsPath,
  openrouterImageModelsResponse,
  openrouterModelsResponse,
  openrouterSeedreamEndpointsPath,
  openrouterSeedreamEndpointsResponse,
  openrouterSeedreamModel,
  openrouterVideoModelsResponse,
} from '../fixtures/openrouter.ts';
import { startFakeProvider, type FakeProvider, type FakeRequest, type FakeResponse } from '../helpers/fake-provider.ts';

const NOW_ISO = '2026-12-26T00:00:00.000Z';

function makeConn(baseUrl: string, overrides: Partial<ConnectionSecret> = {}): ConnectionSecret {
  return {
    id: 'conn_or',
    name: 'OpenRouter',
    adapter: 'openrouter',
    baseUrl,
    hasKey: true,
    keyLast4: 'key1',
    headers: {},
    enabled: true,
    routingPriority: 100,
    concurrency: 2,
    createdAt: NOW_ISO,
    lastSyncAt: null,
    apiKey: 'or-secret-key',
    ...overrides,
  };
}

async function withProvider(
  handler: (req: FakeRequest) => FakeResponse,
  fn: (provider: FakeProvider) => Promise<void>,
): Promise<void> {
  const provider = await startFakeProvider(handler);
  try {
    await fn(provider);
  } finally {
    await provider.close();
  }
}

test('mapOpenRouterModels maps the documented image, chat, and video fixtures', () => {
  const models = mapOpenRouterModels(
    {
      models: openrouterModelsResponse,
      images: openrouterImageModelsResponse,
      imageEndpoints: {
        [openrouterSeedreamModel.id]: openrouterSeedreamEndpointsResponse,
      },
      videos: openrouterVideoModelsResponse,
    },
    'conn_or',
    NOW_ISO,
  );

  assert.deepEqual(
    models.map((model) => model.modelId),
    [
      openrouterChatModel.id,
      'bytedance-seed/seedream-4.5',
      'google/veo-3.1',
      'openai/gpt-image-1',
      'google/veo-3.1-upscale',
    ],
  );
  for (const model of models) {
    assert.equal(model.connectionId, 'conn_or');
    assert.equal(model.source, 'discovered');
    assert.equal(model.updatedAt, NOW_ISO);
  }

  const seedream = models.find((model) => model.modelId === 'bytedance-seed/seedream-4.5')!;
  assert.equal(seedream.displayName, 'Seedream 4.5');
  assert.equal(seedream.chat, undefined);
  assert.deepEqual(seedream.image, {
    generate: true,
    maxN: 4,
    seed: true,
    negativePrompt: true,
    edit: { references: { min: 0, max: 14 }, mask: false, strength: false },
    aspectRatios: ['16:9', '9:16', '1:1', '21:9', '4:3'],
    resolutions: ['1K', '2K', '4K'],
    sizes: ['1024x1024', '1536x1024'],
    quality: ['standard', 'hd'],
    outputFormats: ['png', 'jpeg'],
  });
  assert.deepEqual(seedream.pricing, {
    image: {
      perImageUsd: 0.05,
      byResolutionUsd: { '2K': 0.08 },
      perMegapixelUsd: 0.02,
    },
  });

  const editOnly = models.find((model) => model.modelId === 'openai/gpt-image-1')!;
  assert.equal(editOnly.displayName, 'GPT Image 1');
  assert.equal(editOnly.image?.generate, false);
  assert.equal(editOnly.image?.maxN, 1);
  assert.deepEqual(editOnly.image?.edit, {
    references: { min: 1, max: 4 },
    mask: true,
    strength: true,
  });
  assert.deepEqual(editOnly.image?.aspectRatios, ['1:1', '3:2']);
  assert.equal(editOnly.pricing, undefined);

  const chat = models.find((model) => model.modelId === openrouterChatModel.id)!;
  assert.equal(chat.displayName, 'Claude 3.5 Sonnet');
  assert.deepEqual(chat.chat, { vision: true, tools: true });
  assert.deepEqual(chat.pricing, {
    chat: { inputPerMTokUsd: 3, outputPerMTokUsd: 15 },
  });
  assert.equal(chat.image, undefined);
  assert.equal(chat.video, undefined);

  const veo = models.find((model) => model.modelId === 'google/veo-3.1')!;
  assert.deepEqual(veo.video, {
    textToVideo: true,
    imageToVideo: true,
    referenceToVideo: true,
    frameInputs: ['first_frame', 'last_frame'],
    maxReferenceImages: 4,
    maxReferenceVideos: 2,
    referenceAudio: true,
    tasks: ['generate', 'edit'],
    durationsSec: [4, 6, 8],
    aspectRatios: ['16:9', '9:16', '4:3'],
    resolutions: ['720p', '1080p', '4K'],
    generateAudio: true,
    seed: true,
  });
  assert.deepEqual(veo.pricing?.video?.perSecond, [
    { usdPerSecond: 0.1, resolutions: ['720p'], audio: false },
    { usdPerSecond: 0.15, resolutions: ['720p'], audio: true },
    { usdPerSecond: 0.12, resolutions: ['720p'] },
    { usdPerSecond: 0.2, resolutions: ['1080p'], audio: false },
    { usdPerSecond: 0.25, resolutions: ['1080p'], audio: true },
    { usdPerSecond: 0.3, resolutions: ['4K'], audio: false },
    { usdPerSecond: 0.4, resolutions: ['4K'], audio: true },
  ]);

  const upscale = models.find((model) => model.modelId === 'google/veo-3.1-upscale')!;
  assert.equal(upscale.displayName, 'Veo 3.1 Upscale');
  assert.equal(upscale.video?.textToVideo, false);
  assert.equal(upscale.video?.imageToVideo, false);
  assert.equal(upscale.video?.referenceToVideo, true);
  assert.equal(upscale.video?.maxReferenceImages, 1);
  assert.equal(upscale.video?.referenceAudio, false);
  assert.deepEqual(upscale.video?.frameInputs, []);
  assert.equal(upscale.pricing, undefined);
});

test('mapOpenRouterModels handles empty inputs and merges duplicate ids in first-seen order', () => {
  assert.deepEqual(mapOpenRouterModels({}, 'conn_or', NOW_ISO), []);
  assert.deepEqual(
    mapOpenRouterModels({ models: [], images: [], videos: [] }, 'conn_or', NOW_ISO),
    [],
  );

  const models = mapOpenRouterModels(
    {
      models: {
        data: [
          {
            id: 'vendor/multi',
            name: 'Multi Model',
            architecture: {
              output_modalities: ['text', 'image'],
              input_modalities: ['text', 'image'],
            },
            supported_parameters: ['tools'],
            pricing: { prompt: '0.000001', completion: '0.000002' },
          },
        ],
      },
      images: {
        data: [
          {
            id: 'vendor/multi',
            name: 'Multi Image',
            supported_parameters: {
              input_references: { min: 0, max: 3 },
              seed: true,
            },
          },
        ],
      },
      videos: {
        data: [
          {
            id: 'vendor/multi',
            name: 'Multi Video',
            required_input_modalities: ['text'],
            supported_durations: [5],
          },
        ],
      },
    },
    'conn_or',
    NOW_ISO,
  );

  assert.equal(models.length, 1);
  assert.equal(models[0]?.modelId, 'vendor/multi');
  assert.equal(models[0]?.displayName, 'Multi Model');
  assert.deepEqual(models[0]?.chat, { vision: true, tools: true });
  assert.equal(models[0]?.image?.generate, true);
  assert.equal(models[0]?.image?.maxN, 1);
  assert.equal(models[0]?.image?.seed, true);
  assert.deepEqual(models[0]?.image?.edit?.references, { min: 0, max: 3 });
  assert.equal(models[0]?.video?.textToVideo, true);
  assert.deepEqual(models[0]?.video?.durationsSec, [5]);
  assert.deepEqual(models[0]?.pricing, {
    chat: { inputPerMTokUsd: 1, outputPerMTokUsd: 2 },
  });
});

test('discoverModels fetches all lists and endpoint pricing, warning on one endpoint failure', async () => {
  await withProvider(
    (req) => {
      switch (req.path) {
        case '/api/v1/models':
          return { status: 200, body: openrouterModelsResponse };
        case '/api/v1/images/models':
          return { status: 200, body: openrouterImageModelsResponse };
        case '/api/v1/videos/models':
          return { status: 200, body: openrouterVideoModelsResponse };
        case openrouterSeedreamEndpointsPath:
          return { status: 200, body: openrouterSeedreamEndpointsResponse };
        case openrouterEditOnlyEndpointsPath:
          return { status: 500, body: { error: { message: 'endpoint pricing unavailable' } } };
        default:
          return { status: 404, body: { error: 'not found' } };
      }
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ now: () => 0 });
      const result = await adapter.discoverModels(
        makeConn(`${provider.baseUrl}/api/v1`, {
          headers: { 'X-Custom': 'custom-value' },
        }),
        new AbortController().signal,
      );

      assert.deepEqual(
        result.models.map((model) => model.modelId),
        [
          openrouterChatModel.id,
          'bytedance-seed/seedream-4.5',
          'google/veo-3.1',
          'openai/gpt-image-1',
          'google/veo-3.1-upscale',
        ],
      );
      assert.equal(result.models[1]?.updatedAt, new Date(0).toISOString());
      assert.equal(result.models[1]?.pricing?.image?.perImageUsd, 0.05);
      assert.equal(result.models[3]?.pricing, undefined);
      assert.ok(
        result.warnings.some((warning) => warning.includes('openai/gpt-image-1')),
        `expected endpoint warning, got ${JSON.stringify(result.warnings)}`,
      );

      const requestedPaths = provider.requests.map((request) => request.path);
      for (const expectedPath of [
        '/api/v1/models',
        '/api/v1/images/models',
        '/api/v1/videos/models',
        openrouterSeedreamEndpointsPath,
        openrouterEditOnlyEndpointsPath,
      ]) {
        assert.ok(requestedPaths.includes(expectedPath), `missing request to ${expectedPath}`);
      }
      for (const request of provider.requests) {
        assert.equal(request.method, 'GET');
        assert.equal(request.headers.authorization, 'Bearer or-secret-key');
        assert.equal(request.headers['x-custom'], 'custom-value');
      }
    },
  );
});

test('discoverModels continues with image and video discovery when /models fails', async () => {
  await withProvider(
    (req) => {
      switch (req.path) {
        case '/api/v1/models':
          return { status: 500, body: { error: { message: 'models endpoint down' } } };
        case '/api/v1/images/models':
          return { status: 200, body: openrouterImageModelsResponse };
        case '/api/v1/videos/models':
          return { status: 200, body: openrouterVideoModelsResponse };
        case openrouterSeedreamEndpointsPath:
          return { status: 200, body: openrouterSeedreamEndpointsResponse };
        case openrouterEditOnlyEndpointsPath:
          return { status: 200, body: { data: [] } };
        default:
          return { status: 404, body: { error: 'not found' } };
      }
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ now: () => 0 });
      const result = await adapter.discoverModels(makeConn(`${provider.baseUrl}/api/v1`));

      assert.deepEqual(
        result.models.map((model) => model.modelId),
        ['bytedance-seed/seedream-4.5', 'openai/gpt-image-1', 'google/veo-3.1', 'google/veo-3.1-upscale'],
      );
      assert.equal(result.models[0]?.pricing?.image?.perImageUsd, 0.05);
      assert.ok(result.models.some((model) => model.video !== undefined));
      assert.ok(result.warnings.some((warning) => warning.includes('models endpoint down')));
    },
  );
});

test('discoverModels throws the first error when all three lists fail', async () => {
  await withProvider(
    () => ({ status: 500, body: { error: { message: 'everything is down' } } }),
    async (provider) => {
      const adapter = createOpenRouterAdapter({ now: () => 0 });
      await assert.rejects(
        () => adapter.discoverModels(makeConn(`${provider.baseUrl}/api/v1`)),
        (error: unknown) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.code, 'provider_error');
          return true;
        },
      );
    },
  );
});

test('discoverModels skips invalid cross-origin endpoints URLs without fetching them', async () => {
  await withProvider(
    (req) => {
      if (req.path === '/api/v1/models') return { status: 200, body: { data: [openrouterChatModel] } };
      if (req.path === '/api/v1/images/models') {
        return {
          status: 200,
          body: {
            data: [
              {
                ...openrouterSeedreamModel,
                endpoints: 'https://evil.example/api/v1/images/models/x/endpoints',
              },
            ],
          },
        };
      }
      if (req.path === '/api/v1/videos/models') return { status: 200, body: { data: [] } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter({ now: () => 0 });
      const result = await adapter.discoverModels(makeConn(`${provider.baseUrl}/api/v1`));
      const seedream = result.models.find((model) => model.modelId === 'bytedance-seed/seedream-4.5');
      assert.ok(seedream);
      assert.equal(seedream.pricing, undefined);
      assert.equal(provider.requests.length, 3);
    },
  );
});

test('discoverModels and testConnection require an API key before any request', async () => {
  await withProvider(
    () => ({ status: 200, body: openrouterModelsResponse }),
    async (provider) => {
      const adapter = createOpenRouterAdapter();
      const conn = makeConn(`${provider.baseUrl}/api/v1`, { apiKey: null, hasKey: false });

      await assert.rejects(
        () => adapter.discoverModels(conn),
        (error: unknown) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.code, 'provider_auth');
          assert.equal(error.status, 502);
          assert.match(error.message, /API key/i);
          return true;
        },
      );
      assert.deepEqual(await adapter.testConnection(conn), {
        ok: false,
        code: 'provider_auth',
        message: 'OpenRouter requires an API key',
      });
      assert.equal(provider.requests.length, 0);
    },
  );
});

test('testConnection counts models on 200 and maps failures', async () => {
  let status = 200;
  await withProvider(
    () => {
      if (status === 200) return { status: 200, body: { data: [{ id: 'a' }, { id: 'b' }] } };
      return { status: 401, body: { error: { message: 'bad key or-secret-key' } } };
    },
    async (provider) => {
      const adapter = createOpenRouterAdapter();
      const conn = makeConn(`${provider.baseUrl}/api/v1`, { headers: { 'X-Custom': 'yes' } });
      assert.deepEqual(await adapter.testConnection(conn), { ok: true, modelCount: 2 });
      const okRequest = provider.requests[0]!;
      assert.equal(okRequest.path, '/api/v1/models');
      assert.equal(okRequest.headers.authorization, 'Bearer or-secret-key');
      assert.equal(okRequest.headers['x-custom'], 'yes');

      status = 401;
      const failed = await adapter.testConnection(conn);
      assert.equal(failed.ok, false);
      assert.equal(failed.code, 'provider_auth');
      assert.match(failed.message ?? '', /401/);
      assert.equal(failed.message?.includes('or-secret-key'), false);
    },
  );
});

test('registry registers the OpenRouter adapter', async () => {
  const { createAdapterRegistry } = await import('../../server/adapters/registry.ts');
  const registry = createAdapterRegistry();
  const adapter = registry.get('openrouter');
  assert.equal(adapter.kind, 'openrouter');
  assert.equal(typeof adapter.discoverModels, 'function');
});
