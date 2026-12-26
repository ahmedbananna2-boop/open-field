import { useEffect, useMemo, useReducer, useRef } from 'react';
import { api, ApiClientError } from '../../api/client.ts';
import { Button } from '../../components/Button.tsx';
import { groupModelOptions } from '../connections/connection-logic.ts';
import { useStudio } from '../../store/studio.ts';
import {
  applyEnhance,
  createInitialEnhanceState,
  defaultEnhanceTarget,
  enhanceReducer,
  type EnhanceModelOption,
} from './enhance-logic.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { favoriteKey } from '../../../shared/types.ts';
import type { GenerationKind } from '../../../shared/types.ts';
import type { ToastTone } from '../../store/studio.ts';

interface PromptEnhanceProps {
  open: boolean;
  kind: GenerationKind;
  prompt: string;
  onClose: () => void;
  onApply: (prompt: string) => void;
  toast: (message: string, tone?: ToastTone) => void;
}


function chatModelOptions(
  connections: ReturnType<typeof useStudio.getState>['connections'],
  modelsByConnection: ReturnType<typeof useStudio.getState>['modelsByConnection'],
  favorites: string[],
): EnhanceModelOption[] {
  const groups = groupModelOptions(connections, modelsByConnection, {
    chatOnly: true,
    includeDemo: true,
  });
  return groups.flatMap((group) =>
    group.models.map((option) => ({
      target: {
        mode: 'pinned',
        connectionId: option.record.connectionId,
        modelId: option.record.modelId,
      },
      chat: Boolean(option.record.descriptor.chat),
      favorite: favorites.includes(favoriteKey(option.record.connectionId, option.record.modelId)),
    })),
  );
}

export function PromptEnhance({
  open,
  kind,
  prompt,
  onClose,
  onApply,
  toast,
}: PromptEnhanceProps) {
  const connections = useStudio((state) => state.connections);
  const modelsByConnection = useStudio((state) => state.modelsByConnection);
  const settings = useStudio((state) => state.settings);
  const [state, dispatch] = useReducer(enhanceReducer, createInitialEnhanceState());
  const models = useMemo(
    () =>
      chatModelOptions(
        connections,
        modelsByConnection,
        settings?.favoriteModels ?? [],
      ),
    [connections, modelsByConnection, settings?.favoriteModels],
  );

  useEffect(() => {
    if (open) {
      dispatch({ type: 'open', models });
    }
  }, [open, models]);

  const model = state.model ?? defaultEnhanceTarget(models, null);
  const selectedTarget = model && model.mode === 'pinned' ? model : null;

  const promptRef = useRef(prompt);
  promptRef.current = prompt;

  useEffect(() => {
    if (state.status !== 'loading' || !selectedTarget) {
      return;
    }
    let cancelled = false;
    void api<{ prompt: string; truncated: boolean; costActualUsd: number | null }>(
      '/api/enhance',
      {
        method: 'POST',
        body: {
          prompt: promptRef.current,
          kind,
          target:
            selectedTarget.mode === 'pinned'
              ? {
                  connectionId: selectedTarget.connectionId,
                  modelId: selectedTarget.modelId,
                }
              : selectedTarget,
        },
      },
    )
      .then((response) => {
        if (cancelled) {
          return;
        }
        dispatch({
          type: 'success',
          prompt: response.prompt,
          truncated: response.truncated ?? false,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        const message =
          error instanceof ApiClientError
            ? error.message
            : 'Prompt enhancement failed.';
        dispatch({ type: 'failure', message });
      });
    return () => {
      cancelled = true;
    };
  }, [state.status, kind, selectedTarget]);

  if (!open) {
    return null;
  }

  function applyResult(): void {
    const applied = applyEnhance(state);
    if (applied === null) {
      return;
    }
    onApply(applied);
    dispatch({ type: 'close' });
    toast('Prompt updated.', 'success');
  }

  return (
    <div className="panel prompt-enhance">
      <p className="panel__empty">
        Rewrites your prompt with a chat model. Nothing changes until you use it.
      </p>
      {models.length === 0 ? (
        <p className="field__hint">
          Connect a chat-capable model to enhance prompts.
        </p>
      ) : (
        <ModelPicker
          value={selectedTarget ?? { mode: 'auto' }}
          onChange={(target) => dispatch({ type: 'chooseModel', target })}
          connections={connections}
          modelsByConnection={modelsByConnection}
          chatOnly
          ariaLabel="Choose an enhancement model"
        />
      )}
      <div className="prompt-enhance__actions">
        <Button
          variant="primary"
          disabled={!selectedTarget || state.status === 'loading'}
          onClick={() => dispatch({ type: 'start' })}
        >
          Enhance
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      {state.status === 'loading' ? (
        <p className="field__hint" role="status">
          Enhancing with {selectedTarget ? selectedTarget.modelId : 'a model'}…
        </p>
      ) : null}
      {state.status === 'error' && state.error ? (
        <p className="inline-alert inline-alert--danger" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.status === 'ready' && state.result ? (
        <div className="prompt-enhance__result">
          <textarea
            className="input"
            rows={3}
            maxLength={8000}
            value={state.result}
            aria-label="Enhanced prompt"
            onChange={(event) =>
              dispatch({ type: 'editResult', text: event.target.value })
            }
          />
          {state.truncated ? (
            <p className="field__hint">The model truncated the prompt.</p>
          ) : null}
          <div className="prompt-enhance__result-actions">
            <Button variant="primary" size="sm" onClick={applyResult}>
              Use this prompt
            </Button>
            <Button variant="ghost" size="sm" onClick={() => dispatch({ type: 'reset' })}>
              Discard
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
