import { ApiError, errorStatus } from '../../shared/errors.ts';
import type { AdapterKind } from '../../shared/types.ts';
import { createOpenAiAdapter } from './openai.ts';
import { createOpenRouterAdapter } from './openrouter.ts';
import type { ProviderAdapter } from './types.ts';

export interface AdapterRegistry {
  get(adapter: AdapterKind): ProviderAdapter;
}

export function createAdapterRegistry(
  overrides: Partial<Record<AdapterKind, ProviderAdapter>> = {},
): AdapterRegistry {
  const adapters: Partial<Record<AdapterKind, ProviderAdapter>> = {
    openai: createOpenAiAdapter(),
    openrouter: createOpenRouterAdapter(),
    ...overrides,
  };
  return {
    get(adapter) {
      const found = adapters[adapter];
      if (!found) {
        throw new ApiError(
          errorStatus('invalid_request'),
          'invalid_request',
          `No adapter is registered for "${adapter}".`,
        );
      }
      return found;
    },
  };
}
