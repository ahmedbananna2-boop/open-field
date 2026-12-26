import type { Target } from '../../../shared/types.ts';

export interface EnhanceModelOption {
  target: Target;
  chat: boolean;
  favorite: boolean;
}

export type EnhanceStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface EnhanceState {
  open: boolean;
  model: Target | null;
  status: EnhanceStatus;
  result: string;
  truncated: boolean;
  error: string | null;
}

export type EnhanceAction =
  | { type: 'open'; models: EnhanceModelOption[] }
  | { type: 'close' }
  | { type: 'chooseModel'; target: Target }
  | { type: 'start' }
  | { type: 'success'; prompt: string; truncated?: boolean }
  | { type: 'failure'; message: string }
  | { type: 'editResult'; text: string }
  | { type: 'reset' };

export function createInitialEnhanceState(): EnhanceState {
  return {
    open: false,
    model: null,
    status: 'idle',
    result: '',
    truncated: false,
    error: null,
  };
}

function isPinned(target: Target | null | undefined): target is Extract<Target, { mode: 'pinned' }> {
  return Boolean(target && target.mode === 'pinned');
}

function clonePinned(target: Extract<Target, { mode: 'pinned' }>): Target {
  return { mode: 'pinned', connectionId: target.connectionId, modelId: target.modelId };
}

function pinnedChatOptions(models: EnhanceModelOption[]): Array<{
  target: Extract<Target, { mode: 'pinned' }>;
  favorite: boolean;
}> {
  const out: Array<{ target: Extract<Target, { mode: 'pinned' }>; favorite: boolean }> = [];
  for (const option of models) {
    if (!option.chat || !isPinned(option.target)) continue;
    out.push({ target: option.target, favorite: option.favorite });
  }
  return out;
}

/**
 * Pick the default chat model for Prompt Enhance: keep the current model when
 * it is still chat-capable, otherwise the first favorite chat model, otherwise
 * the first chat model. Never picks Auto or a non-chat model.
 */
export function defaultEnhanceTarget(
  models: EnhanceModelOption[],
  current: Target | null | undefined,
): Target | null {
  const candidates = pinnedChatOptions(models);
  if (candidates.length === 0) {
    return null;
  }
  if (isPinned(current)) {
    const match = candidates.find(
      (candidate) =>
        candidate.target.connectionId === current.connectionId &&
        candidate.target.modelId === current.modelId,
    );
    if (match) {
      return clonePinned(match.target);
    }
  }
  const favorite = candidates.find((candidate) => candidate.favorite);
  if (favorite) {
    return clonePinned(favorite.target);
  }
  return clonePinned(candidates[0]!.target);
}

export function enhanceReducer(state: EnhanceState, action: EnhanceAction): EnhanceState {
  switch (action.type) {
    case 'open':
      return {
        open: true,
        model: defaultEnhanceTarget(action.models, state.model),
        status: 'idle',
        result: '',
        truncated: false,
        error: null,
      };
    case 'close':
      return {
        ...state,
        open: false,
        status: state.status === 'loading' ? 'idle' : state.status,
      };
    case 'chooseModel': {
      if (!isPinned(action.target)) {
        return state;
      }
      return {
        ...state,
        model: clonePinned(action.target),
        status: 'idle',
        result: '',
        truncated: false,
        error: null,
      };
    }
    case 'start': {
      if (!isPinned(state.model)) {
        return state;
      }
      return { ...state, status: 'loading', error: null };
    }
    case 'success':
      return {
        ...state,
        status: 'ready',
        result: action.prompt,
        truncated: Boolean(action.truncated),
        error: null,
      };
    case 'failure':
      return {
        ...state,
        status: 'error',
        result: '',
        truncated: false,
        error: action.message,
      };
    case 'editResult':
      return { ...state, result: action.text };
    case 'reset':
      return createInitialEnhanceState();
  }
}

/** Return the usable enhanced prompt only when the result is ready and non-empty. */
export function applyEnhance(state: EnhanceState): string | null {
  if (state.status !== 'ready') {
    return null;
  }
  const trimmed = state.result.trim();
  return trimmed.length > 0 ? trimmed : null;
}
