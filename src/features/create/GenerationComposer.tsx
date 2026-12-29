import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import type {
  GenerationIntent,
  GenerationKind,
  GenerationView,
  InputRole,
  ModelDescriptor,
  Target,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { DEFAULT_SETTINGS, useStudio } from '../../store/studio.ts';
import {
  addComposerInput,
  buildRouteCandidates,
  cameraMovesById,
  composerEstimate,
  composerStatesEqual,
  defaultLookForKind,
  newComposer,
  reconcileComposer,
  resolveComposerTarget,
  type ComposerState,
} from './composer-logic.ts';
import { BUILT_IN_CAMERA_MOVES } from '../../../shared/presets.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { InputPicker } from './InputPicker.tsx';
import { CharacterPicker } from './CharacterPicker.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';
import { PromptEnhance } from './PromptEnhance.tsx';
import { CompilePreview } from './CompilePreview.tsx';
import { Button } from '../../components/Button.tsx';
import { costLabel } from '../../lib/format.ts';
import { isLocalBaseUrl } from '../../../shared/capabilities.ts';

interface GenerationComposerProps {
  kind: 'image' | 'video';
  handoffInput?: { assetId: string; role: InputRole } | null;
  onHandoffInputConsumed?: () => void;
  handoffState?: ComposerState | null;
  onHandoffStateConsumed?: () => void;
}

function cameraMoveOptions(): string[] {
  return cameraMovesById(BUILT_IN_CAMERA_MOVES.map((move) => move.id)).map((move) => move.id);
}

function LookPicker({
  value,
  onChange,
  looks,
}: {
  value: string | null;
  onChange: (lookId: string | null) => void;
  looks: { id: string; name: string }[];
}) {
  return (
    <div className="control-group">
      <span className="setting-label">Look</span>
      <div className="chip-row">
        <button
          type="button"
          className={`chip ${value === null ? 'chip--active' : ''}`}
          aria-pressed={value === null}
          onClick={() => onChange(null)}
        >
          No look
        </button>
        {looks.map((look) => (
          <button
            key={look.id}
            type="button"
            className={`chip ${value === look.id ? 'chip--active' : ''}`}
            aria-pressed={value === look.id}
            onClick={() => onChange(value === look.id ? null : look.id)}
          >
            {look.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function CameraMoves({
  value,
  onChange,
  moves,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  moves: string[];
}) {
  function toggle(id: string): void {
    onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);
  }
  return (
    <div className="control-group">
      <span className="setting-label">Camera moves</span>
      <div className="chip-row">
        {moves.map((id) => (
          <button
            key={id}
            type="button"
            className={`chip ${value.includes(id) ? 'chip--active' : ''}`}
            aria-pressed={value.includes(id)}
            onClick={() => toggle(id)}
          >
            {id.replace(/-/g, ' ')}
          </button>
        ))}
      </div>
    </div>
  );
}

interface PromptCardProps {
  kind: 'image' | 'video';
  state: ComposerState;
  descriptor: ModelDescriptor | null;
  enhanceOpen: boolean;
  onToggleEnhance: () => void;
  onPromptChange: (prompt: string) => void;
  onNegativePromptChange: (text: string) => void;
}

function PromptCard({
  kind,
  state,
  descriptor,
  enhanceOpen,
  onToggleEnhance,
  onPromptChange,
  onNegativePromptChange,
}: PromptCardProps) {
  const negativeNative = kind === 'image' && descriptor?.image?.negativePrompt === true;
  return (
    <section className="panel" aria-labelledby="prompt-heading">
      <div className="section-heading">
        <div>
          <h2 className="section-title" id="prompt-heading">
            Prompt
          </h2>
          <p className="panel__subtitle">The prompt is sent exactly as typed.</p>
        </div>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={onToggleEnhance}
          aria-expanded={enhanceOpen}
        >
          Enhance prompt
        </button>
      </div>
      <textarea
        className="input"
        rows={4}
        maxLength={8000}
        value={state.prompt}
        aria-label="Prompt"
        onChange={(event) => onPromptChange(event.target.value)}
      />
      <p className="field__hint">
        {state.prompt.length} / 8000 characters
      </p>
      <details className="negative-prompt">
        <summary>Negative prompt</summary>
        <span
          className={`cap-badge ${negativeNative ? 'cap-badge--native' : 'cap-badge--prompt'}`}
        >
          {negativeNative ? 'Native' : 'Prompt-guided'}
        </span>
        <input
          className="input"
          value={state.negativePrompt}
          placeholder="Avoid …"
          onChange={(event) => onNegativePromptChange(event.target.value)}
        />
      </details>
    </section>
  );
}

interface ModelSectionProps {
  state: ComposerState;
  kind: GenerationKind;
  targetResult: ReturnType<typeof resolveComposerTarget>;
  connections: ReturnType<typeof useStudio.getState>['connections'];
  modelsByConnection: ReturnType<typeof useStudio.getState>['modelsByConnection'];
  onTargetChange: (target: Target) => void;
}

function ModelSection({
  state,
  kind,
  targetResult,
  connections,
  modelsByConnection,
  onTargetChange,
}: ModelSectionProps) {
  const targetLabel = useMemo(() => {
    if (state.target.mode === 'auto') {
      if (targetResult.ok && targetResult.candidate) {
        const connection = connections.find(
          (item) => item.id === targetResult.candidate!.connection.id,
        );
        return `Auto will use ${connection?.name ?? 'a connection'} / ${targetResult.candidate.model.modelId}`;
      }
      return 'Auto will route to the best enabled model';
    }
    const target = state.target;
    const connection = connections.find((item) => item.id === target.connectionId);
    return `${connection?.name ?? target.connectionId} / ${target.modelId}`;
  }, [state.target, targetResult, connections]);

  return (
    <section className="panel" aria-labelledby="composer-model-heading">
      <div className="section-heading">
        <div>
          <h2 className="section-title" id="composer-model-heading">
            Model
          </h2>
          <p className="panel__subtitle">{targetLabel}</p>
        </div>
      </div>
      <ModelPicker
        value={state.target}
        onChange={onTargetChange}
        connections={connections}
        modelsByConnection={modelsByConnection}
        allowAuto
        kind={kind}
        autoHint={targetLabel}
        ariaLabel="Choose a model"
      />
      {targetResult.ok && targetResult.candidate ? (
        <p className="field__hint">
          {targetResult.candidate.connection.name} / {targetResult.candidate.model.modelId}
        </p>
      ) : (
        !targetResult.ok ? (
          <p className="inline-alert" role="alert">
            {targetResult.message}
          </p>
        ) : null
      )}
      {state.target.mode === 'pinned' && state.target.connectionId ? (
        <Link
          to={`/connections/${encodeURIComponent(state.target.connectionId)}`}
          className="text-link"
        >
          Manage models
        </Link>
      ) : null}
    </section>
  );
}

export function GenerationComposer({
  kind,
  handoffInput = null,
  onHandoffInputConsumed,
  handoffState = null,
  onHandoffStateConsumed,
}: GenerationComposerProps) {
  const connections = useStudio((state) => state.connections);
  const modelsByConnection = useStudio((state) => state.modelsByConnection);
  const settings = useStudio((state) => state.settings);
  const toast = useStudio((state) => state.toast);
  const [state, setState] = useState<ComposerState>(() =>
    newComposer(kind, settings ?? DEFAULT_SETTINGS),
  );
  const [enhanceOpen, setEnhanceOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const settingsValue = settings ?? DEFAULT_SETTINGS;

  const candidates = useMemo(
    () => buildRouteCandidates(connections, modelsByConnection),
    [connections, modelsByConnection],
  );

  const targetResult = useMemo(
    () => resolveComposerTarget(state, kind, candidates, settingsValue),
    [state, kind, candidates, settingsValue],
  );

  const descriptor: ModelDescriptor | null = targetResult.ok
    ? targetResult.candidate.model.descriptor
    : null;

  useEffect(() => {
    if (!descriptor) {
      return;
    }
    const next = reconcileComposer(state, kind, descriptor);
    setState((current) => (composerStatesEqual(current, next) ? current : next));
  }, [state, kind, descriptor]);

  const handoffHandledRef = useRef(false);
  useEffect(() => {
    if (handoffHandledRef.current || !handoffInput || !descriptor) {
      return;
    }
    handoffHandledRef.current = true;
    const result = addComposerInput(state, kind, descriptor, handoffInput.assetId, handoffInput.role);
    if (result.ok) {
      setState(result.state);
    } else {
      toast(result.message, 'danger');
    }
    onHandoffInputConsumed?.();
  }, [handoffInput, descriptor, state, kind, toast, onHandoffInputConsumed]);

  useEffect(() => {
    if (!handoffState) {
      return;
    }
    setState(handoffState);
    onHandoffStateConsumed?.();
  }, [handoffState, onHandoffStateConsumed]);

  const local = Boolean(
    targetResult.ok &&
      (targetResult.candidate.connection.adapter === 'demo' ||
        isLocalBaseUrl(targetResult.candidate.connection.baseUrl)),
  );

  const estimateResult = useMemo(() => {
    if (!descriptor) {
      return null;
    }
    return composerEstimate(state, kind, descriptor, local);
  }, [state, kind, descriptor, local]);

  const intent: GenerationIntent | null =
    estimateResult && estimateResult.ok ? estimateResult.intent : null;
  const validationError =
    estimateResult && !estimateResult.ok ? estimateResult.error.message : null;

  function changeTarget(next: Target): void {
    setState({ ...state, target: next });
  }

  function updatePrompt(prompt: string): void {
    setState({ ...state, prompt });
  }

  function updateNegativePrompt(text: string): void {
    setState({ ...state, negativePrompt: text });
  }

  function applyPrompt(prompt: string): void {
    setState({ ...state, prompt });
    setEnhanceOpen(false);
  }

  async function generate(): Promise<void> {
    if (!estimateResult || !estimateResult.ok || submitting) {
      return;
    }
    setSubmitting(true);
    try {
      await api<{ generation: GenerationView }>(
        '/api/generations',
        { method: 'POST', body: { intent: estimateResult.intent } },
      );
      toast('Queued — follow progress in the tray.', 'info');
      void useStudio.getState().refreshActiveGenerations();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Generation submission failed.';
      toast(message, 'danger');
    } finally {
      setSubmitting(false);
    }
  }

  const looks = defaultLookForKind(kind);
  const moves = cameraMoveOptions();

  return (
    <div className="composer">
      <div className="composer__columns">
        <PromptCard
          kind={kind}
          state={state}
          descriptor={descriptor}
          enhanceOpen={enhanceOpen}
          onToggleEnhance={() => setEnhanceOpen((open) => !open)}
          onPromptChange={updatePrompt}
          onNegativePromptChange={updateNegativePrompt}
        />
        <ModelSection
          state={state}
          kind={kind}
          targetResult={targetResult}
          connections={connections}
          modelsByConnection={modelsByConnection}
          onTargetChange={changeTarget}
        />
        {descriptor ? (
          <InputPicker
            kind={kind}
            state={state}
            descriptor={descriptor}
            onStateChange={setState}
            toast={toast}
          />
        ) : null}
        <CharacterPicker kind={kind} state={state} onStateChange={setState} />
        <section className="panel" aria-labelledby="composer-controls-heading">
          <div className="section-heading">
            <div>
              <h2 className="section-title" id="composer-controls-heading">
                Controls
              </h2>
            </div>
          </div>
          <LookPicker
            value={state.lookId}
            onChange={(lookId) => setState({ ...state, lookId })}
            looks={looks}
          />
          {kind === 'video' ? (
            <CameraMoves
              value={state.cameraMoveIds}
              onChange={(cameraMoveIds) => setState({ ...state, cameraMoveIds })}
              moves={moves}
            />
          ) : null}
          {descriptor ? (
            <SettingsPanel
              kind={kind}
              state={state}
              descriptor={descriptor}
              onStateChange={setState}
            />
          ) : null}
        </section>
      </div>
      <div className="action-bar">
        <CompilePreview intent={intent} />
        <Button
          variant="primary"
          disabled={!estimateResult || !estimateResult.ok || submitting}
          onClick={() => void generate()}
        >
          {submitting ? (
            <>
              <Loader2 size={15} className="spin" aria-hidden="true" />
              Submitting
            </>
          ) : (
            <>
              Generate
              {estimateResult && estimateResult.ok && targetResult.ok
                ? ` · ${costLabel(estimateResult.estimate, null, targetResult.candidate.connection.adapter)}`
                : ''}
            </>
          )}
        </Button>
      </div>
      {validationError ? (
        <p className="inline-alert inline-alert--danger" role="alert">
          {validationError}
        </p>
      ) : null}
      {enhanceOpen ? (
        <PromptEnhance
          open
          kind={kind}
          prompt={state.prompt}
          onClose={() => setEnhanceOpen(false)}
          onApply={applyPrompt}
          toast={toast}
        />
      ) : null}
    </div>
  );
}
