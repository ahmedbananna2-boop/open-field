import { ApiError, errorStatus } from '../../shared/errors.ts';
import type { GenerationKind } from '../../shared/types.ts';
import type { AdapterRegistry } from '../adapters/registry.ts';
import type { ChatResult, ConnectionSecret } from '../adapters/types.ts';
import { buildEnhanceMessages, cleanEnhancedPrompt } from '../compiler/enhance.ts';
import type { Db } from '../db.ts';
import { readJsonBody, sendJson } from '../lib/http.ts';
import { redactSecrets, type SecretList } from '../lib/redact.ts';
import type { Router } from '../lib/router.ts';
import { getConnectionSecret } from '../stores/connections.ts';
import { getModelRecord } from '../stores/models.ts';

const ENHANCE_TIMEOUT_MS = 30_000;
// Enhance outputs are short; reserve only a modest completion budget so
// credit- or quota-based providers don't reject the call for the model's full
// max output window (e.g. OpenRouter's 402 "requested up to 65536 tokens").
const ENHANCE_MAX_TOKENS = 2048;
const EMPTY_ENHANCED_MESSAGE = 'The model returned no enhanced prompt.';
const MISSING_CHAT_MESSAGE = 'Select a chat model to enhance prompts.';

interface EnhanceTarget {
  connectionId: string;
  modelId: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function parseBody(raw: unknown): {
  prompt: string;
  kind: GenerationKind;
  target: EnhanceTarget;
} {
  if (!isPlainObject(raw)) {
    throw invalid('Request body must be a JSON object.');
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'prompt' && key !== 'kind' && key !== 'target') {
      throw invalid(`Unknown field "${key}".`);
    }
  }
  if (typeof raw.prompt !== 'string') {
    throw invalid('prompt must be a string.');
  }
  if (raw.prompt.trim().length === 0) {
    throw invalid('prompt must not be empty.');
  }
  if (raw.prompt.length > 8000) {
    throw invalid('prompt must not exceed 8000 characters.');
  }
  if (raw.kind !== 'image' && raw.kind !== 'video') {
    throw invalid('kind must be "image" or "video".');
  }
  if (!isPlainObject(raw.target)) {
    throw invalid('target must be an object with connectionId and modelId.');
  }
  for (const key of Object.keys(raw.target)) {
    if (key !== 'connectionId' && key !== 'modelId') {
      throw invalid(`Unknown field "target.${key}".`);
    }
  }
  if (typeof raw.target.connectionId !== 'string') {
    throw invalid('target.connectionId must be a string.');
  }
  if (typeof raw.target.modelId !== 'string') {
    throw invalid('target.modelId must be a string.');
  }
  return {
    prompt: raw.prompt,
    kind: raw.kind,
    target: {
      connectionId: raw.target.connectionId,
      modelId: raw.target.modelId,
    },
  };
}

function connectionSecrets(connection: ConnectionSecret): string[] {
  const secrets: string[] = [];
  if (connection.apiKey) {
    secrets.push(connection.apiKey);
  }
  for (const value of Object.values(connection.headers)) {
    if (typeof value === 'string' && value.length > 0) {
      secrets.push(value);
    }
  }
  return secrets;
}

function missingChatError(): ApiError {
  return new ApiError(
    errorStatus('missing_capability'),
    'missing_capability',
    MISSING_CHAT_MESSAGE,
  );
}

function invalidResponseError(): ApiError {
  return new ApiError(
    errorStatus('invalid_provider_response'),
    'invalid_provider_response',
    EMPTY_ENHANCED_MESSAGE,
  );
}

function providerTimeoutError(): ApiError {
  return new ApiError(
    errorStatus('provider_timeout'),
    'provider_timeout',
    'Provider request timed out.',
    undefined,
    true,
  );
}

/**
 * Prompt enhancement: an explicit, chosen chat model rewrites one prompt.
 * Nothing is persisted and the provider is called at most once.
 */
export function registerEnhanceRoutes(
  router: Router,
  db: Db,
  registry: AdapterRegistry,
): void {
  router.add('POST', '/api/enhance', async (req, res) => {
    const { prompt, kind, target } = parseBody(await readJsonBody(req));

    const connection = getConnectionSecret(db, target.connectionId);
    if (!connection || !connection.enabled) {
      throw new ApiError(404, 'not_found', 'The selected connection is missing or disabled.');
    }
    const record = getModelRecord(db, connection.id, target.modelId);
    if (!record) {
      throw new ApiError(404, 'not_found', 'The selected model was not found on that connection.');
    }
    if (!record.descriptor.chat) {
      throw missingChatError();
    }
    const adapter = registry.get(connection.adapter);
    if (typeof adapter.chat !== 'function') {
      throw missingChatError();
    }

    const secrets: SecretList = connectionSecrets(connection);
    const disconnect = new AbortController();
    const onClose = (): void => {
      if (!res.writableEnded) {
        disconnect.abort();
      }
    };
    res.once('close', onClose);
    const timeoutSignal = AbortSignal.timeout(ENHANCE_TIMEOUT_MS);
    const signal = AbortSignal.any([disconnect.signal, timeoutSignal]);

    try {
      let result: ChatResult;
      try {
        result = await adapter.chat(
          connection,
          {
            model: target.modelId,
            messages: buildEnhanceMessages(prompt, kind),
            temperature: 0.7,
            max_tokens: ENHANCE_MAX_TOKENS,
          },
          signal,
        );
      } catch (error) {
        if (disconnect.signal.aborted) {
          return;
        }
        if (error instanceof ApiError) {
          throw new ApiError(
            error.status,
            error.code,
            redactSecrets(error.message, secrets),
            error.details,
            error.retryable,
          );
        }
        if (timeoutSignal.aborted) {
          throw providerTimeoutError();
        }
        throw new ApiError(
          errorStatus('internal_error'),
          'internal_error',
          'The prompt could not be enhanced.',
          undefined,
          false,
        );
      }

      if (disconnect.signal.aborted) {
        return;
      }
      if (timeoutSignal.aborted) {
        throw providerTimeoutError();
      }
      if (!isPlainObject(result) || typeof result.text !== 'string') {
        throw invalidResponseError();
      }
      const cleaned = cleanEnhancedPrompt(result.text);
      if (cleaned.prompt.length === 0) {
        throw invalidResponseError();
      }
      const costActualUsd =
        typeof result.costActualUsd === 'number' && Number.isFinite(result.costActualUsd)
          ? result.costActualUsd
          : null;
      sendJson(res, 200, {
        prompt: cleaned.prompt,
        truncated: cleaned.truncated,
        costActualUsd,
      });
    } finally {
      res.off('close', onClose);
    }
  });
}
