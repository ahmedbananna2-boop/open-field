import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import type { ModelDescriptor } from '../../shared/types.ts';
import { createDemoModels } from '../../server/adapters/demo.ts';
import { createOpenAiAdapter } from '../../server/adapters/openai.ts';
import type {
  ChatMessage,
  ChatRequest,
  ChatResult,
  ConnectionSecret,
  ConnectionTestResult,
  DiscoveryResult,
  ProviderAdapter,
  ProviderResult,
} from '../../server/adapters/types.ts';
import { buildEnhanceMessages, cleanEnhancedPrompt } from '../../server/compiler/enhance.ts';
import { createConnection } from '../../server/stores/connections.ts';
import { replaceDiscoveredModels } from '../../server/stores/models.ts';
import { bootTestApp, type BootedApp } from '../helpers/boot.ts';
import { startFakeProvider } from '../helpers/fake-provider.ts';
import { deferred, waitFor } from '../helpers/wait.ts';

const NOW = '2026-06-01T12:00:00.000Z';
const API_KEY = 'sk-enhance-secret-123456';
const HEADER_SECRET = 'enhance-header-secret-abcdef';
const UNICODE_PROMPT = '  Café 写真 🌾 at dawn  ';
const FENCED_ANSWER = '  ```text\n  A cinematic café at dawn 写真 🌾  \n```  ';
const CLEAN_ANSWER = 'A cinematic café at dawn 写真 🌾';

function chatDescriptor(connectionId: string, modelId = 'chat-model'): ModelDescriptor {
  return {
    connectionId,
    modelId,
    displayName: 'Chat Model',
    source: 'discovered',
    updatedAt: NOW,
    chat: { vision: true, tools: false },
  };
}

function imageOnlyDescriptor(connectionId: string, modelId = 'image-model'): ModelDescriptor {
  return {
    connectionId,
    modelId,
    displayName: 'Image Only Model',
    source: 'discovered',
    updatedAt: NOW,
    image: {
      generate: true,
      edit: { references: { min: 1, max: 1 } },
      maxN: 1,
      aspectRatios: ['1:1'],
      resolutions: ['1K'],
      seed: false,
      negativePrompt: false,
    },
  };
}

interface ChatCall {
  conn: ConnectionSecret;
  req: ChatRequest;
  signal: AbortSignal | undefined;
}

type ChatHandler = (call: ChatCall) => ChatResult | Promise<ChatResult>;

interface ChatHarness {
  adapter: ProviderAdapter;
  calls: ChatCall[];
  setHandler(handler: ChatHandler): void;
}

function baseAdapter(): ProviderAdapter {
  return {
    kind: 'openai',
    defaultConcurrency: 1,
    async testConnection(): Promise<ConnectionTestResult> {
      return { ok: true, modelCount: 1 };
    },
    async discoverModels(): Promise<DiscoveryResult> {
      return { models: [], warnings: [] };
    },
    previewRequest() {
      return {
        adapter: 'openai',
        method: 'POST',
        url: 'http://localhost:1234/v1/chat/completions',
        body: {},
      };
    },
    async execute(): Promise<ProviderResult> {
      return { outputs: [] };
    },
  };
}

function createChatHarness(withChat = true): ChatHarness {
  let handler: ChatHandler = () => ({ text: 'Enhanced prompt.' });
  const calls: ChatCall[] = [];
  const adapter = baseAdapter();
  if (withChat) {
    adapter.chat = async (conn, req, signal) => {
      const call: ChatCall = { conn, req, signal };
      calls.push(call);
      return handler(call);
    };
  }
  return {
    adapter,
    calls,
    setHandler(next) {
      handler = next;
    },
  };
}

interface BootEnhanceOptions {
  adapter?: ProviderAdapter;
  harness?: ChatHarness;
  baseUrl?: string;
  apiKey?: string;
}

interface EnhanceBoot {
  ctx: BootedApp;
  harness: ChatHarness | null;
  ids: { active: string; disabled: string };
}

async function bootEnhance(options: BootEnhanceOptions = {}): Promise<EnhanceBoot> {
  const harness = options.harness ?? (options.adapter ? null : createChatHarness());
  const adapter = options.adapter ?? harness!.adapter;
  let active = '';
  let disabled = '';
  const ctx = await bootTestApp({
    registry: { openai: adapter },
    seed(db) {
      const activeConnection = createConnection(db, {
        name: 'Enhance Studio',
        adapter: 'openai',
        baseUrl: options.baseUrl ?? 'http://localhost:1234/v1',
        apiKey: options.apiKey ?? API_KEY,
        headers: { 'X-Studio-Token': HEADER_SECRET },
      });
      const disabledConnection = createConnection(db, {
        name: 'Disabled Studio',
        adapter: 'openai',
        baseUrl: options.baseUrl ?? 'http://localhost:1234/v1',
        apiKey: 'sk-disabled-key-000000',
        enabled: false,
      });
      replaceDiscoveredModels(
        db,
        activeConnection.id,
        [chatDescriptor(activeConnection.id), imageOnlyDescriptor(activeConnection.id)],
        NOW,
      );
      replaceDiscoveredModels(
        db,
        disabledConnection.id,
        [chatDescriptor(disabledConnection.id)],
        NOW,
      );
      active = activeConnection.id;
      disabled = disabledConnection.id;
    },
  });
  return { ctx, harness, ids: { active, disabled } };
}

function validBody(
  ids: { active: string },
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    prompt: UNICODE_PROMPT,
    kind: 'image',
    target: { connectionId: ids.active, modelId: 'chat-model' },
    ...overrides,
  };
}

function tableCount(ctx: BootedApp, table: 'generations' | 'jobs' | 'assets'): number {
  const row = ctx.db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`);
  return Number(row?.count ?? 0);
}

function assertNoRows(ctx: BootedApp): void {
  assert.equal(tableCount(ctx, 'generations'), 0);
  assert.equal(tableCount(ctx, 'jobs'), 0);
  assert.equal(tableCount(ctx, 'assets'), 0);
}

function userContent(messages: ChatMessage[]): string {
  const user = messages.find((message) => message.role === 'user');
  assert.ok(user);
  assert.equal(typeof user.content, 'string');
  return user.content as string;
}

function systemContent(messages: ChatMessage[]): string {
  const system = messages.find((message) => message.role === 'system');
  assert.ok(system);
  assert.equal(typeof system.content, 'string');
  return system.content as string;
}

test('buildEnhanceMessages gives image and video rewrite instructions plus the original prompt', () => {
  for (const kind of ['image', 'video'] as const) {
    const messages = buildEnhanceMessages(UNICODE_PROMPT, kind);
    assert.equal(messages.length, 2);
    assert.equal(messages[0]!.role, 'system');
    assert.equal(messages[1]!.role, 'user');
    assert.equal(userContent(messages), UNICODE_PROMPT);
    const system = systemContent(messages);
    assert.match(system, /rewrite|production-ready/i);
    assert.match(system, /no commentary/i);
    assert.match(system, /markdown/i);
    assert.match(system, /same language/i);
    assert.match(system, /preserve/i);
    assert.match(system, /brand/i);
  }

  const imageSystem = systemContent(buildEnhanceMessages('a field', 'image'));
  for (const term of [/composition/i, /lighting/i, /lens/i, /style/i]) {
    assert.match(imageSystem, term);
  }
  const videoSystem = systemContent(buildEnhanceMessages('a field', 'video'));
  for (const term of [/subject motion/i, /camera movement/i, /pacing/i, /lighting/i]) {
    assert.match(videoSystem, term);
  }
  assert.notEqual(imageSystem, videoSystem);
});

test('cleanEnhancedPrompt trims, unwraps one fence, keeps inner text, and caps at 8000 characters', () => {
  assert.deepEqual(cleanEnhancedPrompt('  A quiet field  '), {
    prompt: 'A quiet field',
    truncated: false,
  });
  assert.deepEqual(cleanEnhancedPrompt(FENCED_ANSWER), {
    prompt: CLEAN_ANSWER,
    truncated: false,
  });
  assert.deepEqual(cleanEnhancedPrompt('```\nline one\n\nline two\n```'), {
    prompt: 'line one\n\nline two',
    truncated: false,
  });
  assert.deepEqual(cleanEnhancedPrompt('```text\n  fenced café  \n```'), {
    prompt: 'fenced café',
    truncated: false,
  });
  assert.deepEqual(cleanEnhancedPrompt('   \n\t'), { prompt: '', truncated: false });
  assert.deepEqual(cleanEnhancedPrompt('```\n   \n```'), { prompt: '', truncated: false });

  const exact = cleanEnhancedPrompt('a'.repeat(8000));
  assert.equal(exact.prompt.length, 8000);
  assert.equal(exact.truncated, false);

  const over = cleanEnhancedPrompt('a'.repeat(8001));
  assert.equal(over.prompt.length, 8000);
  assert.equal(over.truncated, true);

  const fencedOver = cleanEnhancedPrompt(`\`\`\`text\n${'b'.repeat(8005)}\n\`\`\``);
  assert.equal(fencedOver.prompt, 'b'.repeat(8000));
  assert.equal(fencedOver.truncated, true);
});

test('POST /api/enhance calls the chosen chat model, cleans the output, and persists nothing', async () => {
  const { ctx, harness, ids } = await bootEnhance();
  try {
    harness!.setHandler(() => ({ text: FENCED_ANSWER, costActualUsd: 0.0042 }));
    const first = await ctx.request('POST', '/api/enhance', validBody(ids));
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(first.json, {
      prompt: CLEAN_ANSWER,
      truncated: false,
      costActualUsd: 0.0042,
    });

    assert.equal(harness!.calls.length, 1);
    const call = harness!.calls[0]!;
    assert.equal(call.req.model, 'chat-model');
    assert.equal(call.req.temperature, 0.7);
    assert.equal(call.req.max_tokens, 2048);
    assert.equal(call.req.messages.length, 2);
    assert.equal(call.req.messages[0]!.role, 'system');
    assert.equal(call.req.messages[1]!.role, 'user');
    assert.ok(userContent(call.req.messages).includes('Café 写真 🌾 at dawn'));
    assert.ok(call.signal instanceof AbortSignal);

    assertNoRows(ctx);
    assert.equal(ctx.serverEvents.length, 0);

    // Missing cost from the adapter is reported as null, never estimated. A
    // prompt of exactly 8000 characters is accepted.
    harness!.setHandler(() => ({ text: 'Plain rewrite.' }));
    const noCost = await ctx.request(
      'POST',
      '/api/enhance',
      validBody(ids, { prompt: 'p'.repeat(8000) }),
    );
    assert.equal(noCost.status, 200, noCost.text);
    assert.deepEqual(noCost.json, {
      prompt: 'Plain rewrite.',
      truncated: false,
      costActualUsd: null,
    });

    // A provider-reported zero cost stays zero.
    harness!.setHandler(() => ({ text: 'Local rewrite.', costActualUsd: 0 }));
    const zeroCost = await ctx.request('POST', '/api/enhance', validBody(ids));
    assert.equal(zeroCost.status, 200, zeroCost.text);
    assert.equal(zeroCost.json.costActualUsd, 0);
    assert.equal(harness!.calls.length, 3);
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});

test('POST /api/enhance caps oversized model output and reports truncated', async () => {
  const { ctx, harness, ids } = await bootEnhance();
  try {
    harness!.setHandler(() => ({ text: `\`\`\`text\n${'x'.repeat(8100)}\n\`\`\`` }));
    const res = await ctx.request('POST', '/api/enhance', validBody(ids));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.prompt, 'x'.repeat(8000));
    assert.equal(res.json.truncated, true);
    assert.equal(res.json.costActualUsd, null);
    assert.equal(harness!.calls.length, 1);
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});

test('POST /api/enhance rejects empty cleaned output with invalid_provider_response', async () => {
  const { ctx, harness, ids } = await bootEnhance();
  try {
    for (const text of ['   \n\t', '```text\n  \n```']) {
      harness!.setHandler(() => ({ text }));
      const res = await ctx.request('POST', '/api/enhance', validBody(ids));
      assert.equal(res.status, 502, res.text);
      assert.equal(res.json.error.code, 'invalid_provider_response');
      assert.equal(res.json.error.message, 'The model returned no enhanced prompt.');
    }
    assert.equal(harness!.calls.length, 2);
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});

test('POST /api/enhance rejects a model without chat capability without calling the adapter', async () => {
  const { ctx, harness, ids } = await bootEnhance();
  try {
    const res = await ctx.request(
      'POST',
      '/api/enhance',
      validBody(ids, { target: { connectionId: ids.active, modelId: 'image-model' } }),
    );
    assert.equal(res.status, 422, res.text);
    assert.equal(res.json.error.code, 'missing_capability');
    assert.equal(res.json.error.message, 'Select a chat model to enhance prompts.');
    assert.equal(harness!.calls.length, 0);
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});

test('POST /api/enhance rejects an adapter without chat support with missing_capability', async () => {
  const harness = createChatHarness(false);
  const { ctx, ids } = await bootEnhance({ harness });
  try {
    const res = await ctx.request('POST', '/api/enhance', validBody(ids));
    assert.equal(res.status, 422, res.text);
    assert.equal(res.json.error.code, 'missing_capability');
    assert.equal(res.json.error.message, 'Select a chat model to enhance prompts.');
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});

test('POST /api/enhance returns 404 for missing/disabled connections and missing models', async () => {
  const { ctx, harness, ids } = await bootEnhance();
  try {
    const missingConnection = await ctx.request(
      'POST',
      '/api/enhance',
      validBody(ids, { target: { connectionId: 'con_missing', modelId: 'chat-model' } }),
    );
    assert.equal(missingConnection.status, 404, missingConnection.text);
    assert.equal(missingConnection.json.error.code, 'not_found');

    const disabledConnection = await ctx.request(
      'POST',
      '/api/enhance',
      validBody(ids, { target: { connectionId: ids.disabled, modelId: 'chat-model' } }),
    );
    assert.equal(disabledConnection.status, 404, disabledConnection.text);
    assert.equal(disabledConnection.json.error.code, 'not_found');

    const missingModel = await ctx.request(
      'POST',
      '/api/enhance',
      validBody(ids, { target: { connectionId: ids.active, modelId: 'no-such-model' } }),
    );
    assert.equal(missingModel.status, 404, missingModel.text);
    assert.equal(missingModel.json.error.code, 'not_found');

    assert.equal(harness!.calls.length, 0);
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});

test('POST /api/enhance maps adapter errors and redacts secrets without retrying', async () => {
  const { ctx, harness, ids } = await bootEnhance();
  try {
    harness!.setHandler(() => {
      throw new ApiError(502, 'provider_auth', `Incorrect API key provided: ${API_KEY}`, {
        status: 401,
      });
    });
    const unauthorized = await ctx.request('POST', '/api/enhance', validBody(ids));
    assert.equal(unauthorized.status, 502, unauthorized.text);
    assert.equal(unauthorized.json.error.code, 'provider_auth');
    assert.equal(unauthorized.text.includes(API_KEY), false);
    assert.equal(unauthorized.text.includes(HEADER_SECRET), false);
    assert.equal(harness!.calls.length, 1);

    harness!.setHandler(() => {
      throw new ApiError(429, 'rate_limited', 'Too many requests; slow down.', { status: 429 }, true);
    });
    const limited = await ctx.request('POST', '/api/enhance', validBody(ids));
    assert.equal(limited.status, 429, limited.text);
    assert.equal(limited.json.error.code, 'rate_limited');
    assert.equal(harness!.calls.length, 2);

    harness!.setHandler(() => {
      throw new Error(`socket failed with ${API_KEY} and ${HEADER_SECRET}`);
    });
    const unexpected = await ctx.request('POST', '/api/enhance', validBody(ids));
    assert.equal(unexpected.status, 500, unexpected.text);
    assert.equal(unexpected.json.error.code, 'internal_error');
    assert.equal(unexpected.text.includes(API_KEY), false);
    assert.equal(unexpected.text.includes(HEADER_SECRET), false);
    assert.equal(harness!.calls.length, 3);
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});

test('POST /api/enhance uses provider HTTP error mapping through the real OpenAI adapter', async () => {
  const provider = await startFakeProvider();
  try {
    provider.on('/v1/chat/completions', () => ({
      status: 401,
      body: { error: { message: `Incorrect API key provided: ${API_KEY}` } },
    }));
    const { ctx, ids } = await bootEnhance({
      adapter: createOpenAiAdapter(),
      baseUrl: `${provider.baseUrl}/v1`,
    });
    try {
      const unauthorized = await ctx.request('POST', '/api/enhance', validBody(ids));
      assert.equal(unauthorized.status, 502, unauthorized.text);
      assert.equal(unauthorized.json.error.code, 'provider_auth');
      assert.equal(unauthorized.text.includes(API_KEY), false);
      assert.equal(unauthorized.text.includes('apiKey'), false);
      assert.equal(provider.requests.length, 1);
      const sent = provider.requests[0]!;
      assert.equal(sent.headers.authorization, `Bearer ${API_KEY}`);
      const payload = JSON.parse(sent.body) as ChatRequest;
      assert.equal(payload.model, 'chat-model');
      assert.equal(payload.temperature, 0.7);

      provider.setHandler('/v1/chat/completions', () => ({
        status: 429,
        body: { error: { message: 'Rate limit reached.' } },
      }));
      const limited = await ctx.request('POST', '/api/enhance', validBody(ids));
      assert.equal(limited.status, 429, limited.text);
      assert.equal(limited.json.error.code, 'rate_limited');
      assert.equal(provider.requests.length, 2);
      assertNoRows(ctx);
    } finally {
      await ctx.close();
    }
  } finally {
    await provider.close();
  }
});

test('POST /api/enhance rejects malformed client requests with 400 invalid_request', async () => {
  const { ctx, harness, ids } = await bootEnhance();
  try {
    const target = { connectionId: ids.active, modelId: 'chat-model' };
    const badBodies: unknown[] = [
      null,
      [],
      {},
      { prompt: UNICODE_PROMPT, kind: 'image' },
      { prompt: UNICODE_PROMPT, kind: 'image', target, extra: 1 },
      { prompt: 42, kind: 'image', target },
      { prompt: '', kind: 'image', target },
      { prompt: '   \n\t', kind: 'image', target },
      { prompt: 'a'.repeat(8001), kind: 'image', target },
      { prompt: UNICODE_PROMPT, kind: 'audio', target },
      { prompt: UNICODE_PROMPT, kind: 'image', target: null },
      { prompt: UNICODE_PROMPT, kind: 'image', target: [] },
      { prompt: UNICODE_PROMPT, kind: 'image', target: { mode: 'auto' } },
      {
        prompt: UNICODE_PROMPT,
        kind: 'image',
        target: { mode: 'pinned', ...target },
      },
      { prompt: UNICODE_PROMPT, kind: 'image', target: { ...target, extra: true } },
      { prompt: UNICODE_PROMPT, kind: 'image', target: { connectionId: ids.active } },
      { prompt: UNICODE_PROMPT, kind: 'image', target: { ...target, modelId: 7 } },
      { prompt: UNICODE_PROMPT, kind: 'image', target: { ...target, connectionId: null } },
    ];
    for (const body of badBodies) {
      const res = await ctx.request('POST', '/api/enhance', body);
      assert.equal(res.status, 400, `${JSON.stringify(body)} -> ${res.text}`);
      assert.equal(res.json.error.code, 'invalid_request');
    }
    assert.equal(harness!.calls.length, 0);
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});

test('POST /api/enhance aborts the adapter signal when the client disconnects', async () => {
  const { ctx, harness, ids } = await bootEnhance();
  try {
    const started = deferred<void>();
    let captured: AbortSignal | undefined;
    harness!.setHandler((call) => {
      captured = call.signal;
      started.resolve();
      return new Promise<ChatResult>((_resolve, reject) => {
        call.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true },
        );
      });
    });
    const controller = new AbortController();
    const pending = fetch(`${ctx.baseUrl}/api/enhance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody(ids)),
      signal: controller.signal,
    });
    await started.promise;
    assert.ok(captured instanceof AbortSignal);
    assert.equal(captured!.aborted, false);
    controller.abort();
    await assert.rejects(pending);
    await waitFor(() => captured!.aborted, {
      label: 'adapter signal aborted on client disconnect',
      timeoutMs: 2000,
    });
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});

test('POST /api/enhance works with the real Demo registry chat model deterministically', async () => {
  let demoConnectionId = '';
  const ctx = await bootTestApp({
    seed(db) {
      const connection = createConnection(db, { name: 'Demo Studio', adapter: 'demo' });
      replaceDiscoveredModels(db, connection.id, createDemoModels(NOW), NOW);
      demoConnectionId = connection.id;
    },
  });
  try {
    const body = {
      prompt: 'A quiet field at first light',
      kind: 'image',
      target: { connectionId: demoConnectionId, modelId: 'demo-chat' },
    };
    const first = await ctx.request('POST', '/api/enhance', body);
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.truncated, false);
    assert.equal(first.json.costActualUsd, 0);
    assert.ok(first.json.prompt.includes('A quiet field at first light'));

    const second = await ctx.request('POST', '/api/enhance', body);
    assert.equal(second.status, 200, second.text);
    assert.deepEqual(second.json, first.json);
    assertNoRows(ctx);
  } finally {
    await ctx.close();
  }
});
