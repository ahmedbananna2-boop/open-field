import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import type { AppSettings, Target } from '../../../shared/types.ts';
import { getClientToken } from '../../api/client.ts';
import { Button } from '../../components/Button.tsx';
import { Field } from '../../components/Field.tsx';
import { DEFAULT_SETTINGS, useStudio } from '../../store/studio.ts';
import { ModelPicker } from '../create/ModelPicker.tsx';

function sameTarget(a: Target | undefined, b: Target | undefined): boolean {
  const left = a ?? { mode: 'auto' as const };
  const right = b ?? { mode: 'auto' as const };
  if (left.mode !== right.mode) {
    return false;
  }
  if (left.mode === 'auto' || right.mode === 'auto') {
    return true;
  }
  return left.connectionId === right.connectionId && left.modelId === right.modelId;
}

function sameSettings(a: AppSettings, b: AppSettings): boolean {
  if (a.preferLocal !== b.preferLocal) {
    return false;
  }
  if (a.favoriteModels.length !== b.favoriteModels.length) {
    return false;
  }
  for (let i = 0; i < a.favoriteModels.length; i += 1) {
    if (a.favoriteModels[i] !== b.favoriteModels[i]) {
      return false;
    }
  }
  return (
    sameTarget(a.workspaceTargets.image, b.workspaceTargets.image) &&
    sameTarget(a.workspaceTargets.video, b.workspaceTargets.video)
  );
}

function cloneSettings(settings: AppSettings): AppSettings {
  return {
    preferLocal: settings.preferLocal,
    favoriteModels: [...settings.favoriteModels],
    workspaceTargets: {
      ...(settings.workspaceTargets.image ? { image: settings.workspaceTargets.image } : {}),
      ...(settings.workspaceTargets.video ? { video: settings.workspaceTargets.video } : {}),
    },
  };
}

export default function SettingsPage() {
  const saved = useStudio((state) => state.settings) ?? DEFAULT_SETTINGS;
  const meta = useStudio((state) => state.meta);
  const connections = useStudio((state) => state.connections);
  const modelsByConnection = useStudio((state) => state.modelsByConnection);
  const loadModels = useStudio((state) => state.loadModels);
  const updateSettings = useStudio((state) => state.updateSettings);
  const forgetToken = useStudio((state) => state.forgetToken);
  const toast = useStudio((state) => state.toast);

  const [draft, setDraft] = useState<AppSettings>(() => cloneSettings(saved));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const savedFavoritesRef = useRef(JSON.stringify(saved.favoriteModels));

  const dirty = useMemo(() => !sameSettings(draft, saved), [draft, saved]);

  // Reset draft when saved settings change externally and form isn't dirty.
  useEffect(() => {
    if (!dirty) {
      setDraft(cloneSettings(saved));
    }
  }, [saved, dirty]);

  // Pins toggled from a ModelPicker save immediately; keep the draft's
  // favorite list in step even while other fields are dirty.
  useEffect(() => {
    const nextKey = JSON.stringify(saved.favoriteModels);
    if (savedFavoritesRef.current === nextKey) {
      return;
    }
    savedFavoritesRef.current = nextKey;
    setDraft((current) => ({ ...current, favoriteModels: [...saved.favoriteModels] }));
  }, [saved.favoriteModels]);

  // Load models for enabled connections so ModelPicker and favorites display names.
  useEffect(() => {
    for (const connection of connections) {
      if (connection.enabled) {
        void loadModels(connection.id);
      }
    }
  }, [connections, loadModels]);

  const favoriteLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const connection of connections) {
      const models = modelsByConnection[connection.id] ?? [];
      for (const model of models) {
        map.set(
          `${connection.id}::${model.modelId}`,
          `${connection.name} / ${model.descriptor.displayName}`,
        );
      }
    }
    return map;
  }, [connections, modelsByConnection]);

  const hasStoredToken = Boolean(getClientToken());

  async function handleSave(): Promise<void> {
    if (!dirty || saving) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    const ok = await updateSettings(draft);
    setSaving(false);
    if (ok) {
      toast('Settings saved.', 'success');
    } else {
      setSaveError('Could not save settings. Check the server connection and try again.');
    }
  }

  return (
    <div className="page settings-page">
      <header className="page-header">
        <div>
          <p className="eyebrow mono">SETTINGS</p>
          <h1 className="page-title">Studio preferences</h1>
          <p className="page-subtitle">
            Control auto-routing priority, default workspace models, and inspect this server.
          </p>
        </div>
        <div className="page-header__actions">
          <Button
            variant="primary"
            disabled={!dirty || saving}
            onClick={() => void handleSave()}
          >
            {saving ? 'Saving…' : 'Save settings'}
          </Button>
        </div>
      </header>

      {saveError ? (
        <p className="inline-alert inline-alert--danger" role="alert">
          {saveError}
        </p>
      ) : null}

      <div className="settings-stack">
        <section className="panel">
          <h2 className="section-title">Generation</h2>

          <div className="radio-card-group" role="radiogroup" aria-label="Auto-routing priority">
            <label
              className={`radio-card${draft.preferLocal ? ' radio-card--selected' : ''}`}
            >
              <input
                type="radio"
                name="preferLocal"
                checked={draft.preferLocal}
                onChange={() => setDraft((current) => ({ ...current, preferLocal: true }))}
              />
              <span className="radio-card__body">
                <strong>Local first</strong>
                <span>
                  Local and LAN server URLs are tried before cloud connections. Demo is never
                  selected automatically.
                </span>
              </span>
            </label>

            <label
              className={`radio-card${!draft.preferLocal ? ' radio-card--selected' : ''}`}
            >
              <input
                type="radio"
                name="preferLocal"
                checked={!draft.preferLocal}
                onChange={() => setDraft((current) => ({ ...current, preferLocal: false }))}
              />
              <span className="radio-card__body">
                <strong>Priority order only</strong>
                <span>
                  Pick enabled connections strictly by the priority set in Connections.
                </span>
              </span>
            </label>
          </div>

          <div className="settings-defaults">
            <Field label="Default Image model" htmlFor="settings-default-image">
              <ModelPicker
                value={draft.workspaceTargets.image ?? { mode: 'auto' }}
                onChange={(target) =>
                  setDraft((current) => ({
                    ...current,
                    workspaceTargets: { ...current.workspaceTargets, image: target },
                  }))
                }
                connections={connections}
                modelsByConnection={modelsByConnection}
                allowAuto
                kind="image"
                ariaLabel="Default Image model"
              />
            </Field>

            <Field label="Default Video model" htmlFor="settings-default-video">
              <ModelPicker
                value={draft.workspaceTargets.video ?? { mode: 'auto' }}
                onChange={(target) =>
                  setDraft((current) => ({
                    ...current,
                    workspaceTargets: { ...current.workspaceTargets, video: target },
                  }))
                }
                connections={connections}
                modelsByConnection={modelsByConnection}
                allowAuto
                kind="video"
                ariaLabel="Default Video model"
              />
            </Field>
          </div>

          <div className="settings-favorites">
            <h3 className="subsection-title">Favorite models</h3>
            {draft.favoriteModels.length === 0 ? (
              <p className="field__hint">
                No favorites pinned yet. Pin models using the star icon in any model picker.
              </p>
            ) : (
              <ul className="favorites-list">
                {draft.favoriteModels.map((key) => (
                  <li key={key} className="favorites-list__item">
                    <span>{favoriteLabels.get(key) ?? key}</span>
                    <button
                      type="button"
                      className="icon-button icon-button--sm"
                      aria-label={`Remove ${favoriteLabels.get(key) ?? key} from favorites`}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          favoriteModels: current.favoriteModels.filter((item) => item !== key),
                        }))
                      }
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="panel">
          <h2 className="section-title">Server &amp; data</h2>
          <dl className="meta-list">
            <div>
              <dt>Version</dt>
              <dd className="mono">{meta ? meta.version : 'Unknown'}</dd>
            </div>
            <div>
              <dt>Node</dt>
              <dd className="mono">{meta ? meta.node : 'Unknown'}</dd>
            </div>
            <div>
              <dt>Data directory</dt>
              <dd className="mono">{meta ? meta.dataDir : 'Unknown'}</dd>
            </div>
            <div>
              <dt>Bind address</dt>
              <dd className="mono">{meta ? `${meta.host}:${meta.port}` : 'Unknown'}</dd>
            </div>
            <div>
              <dt>Auth required</dt>
              <dd>{meta ? (meta.authRequired ? 'Yes' : 'No') : 'Unknown'}</dd>
            </div>
            <div>
              <dt>ffmpeg</dt>
              <dd>{meta ? (meta.ffmpeg ? 'Detected' : 'Unavailable') : 'Unknown'}</dd>
            </div>
          </dl>

          <div className="settings-footer-actions">
            <Link className="btn btn--secondary btn--sm" to="/settings/about">
              What&apos;s New &amp; About
            </Link>
            {hasStoredToken ? (
              <Button variant="danger" size="sm" onClick={() => void forgetToken()}>
                Forget access token
              </Button>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
