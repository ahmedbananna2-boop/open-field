import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  KeyRound,
  Plus,
  Plug,
  Server,
  Sparkles,
} from 'lucide-react';
import { CONNECTION_TEMPLATES, type ConnectionTemplate } from '../../../shared/connection-templates.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { StatusChip } from '../../components/StatusChip.tsx';
import { useStudio } from '../../store/studio.ts';
import { ConnectionForm } from './ConnectionForm.tsx';
import { keyLabel } from './connection-logic.ts';

function TemplateCard({
  template,
  onChoose,
}: {
  template: ConnectionTemplate;
  onChoose: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className="template-card"
      onClick={() => onChoose(template.id)}
      aria-label={`Use ${template.name} template`}
    >
      <span className="template-card__top">
        <span className={`adapter-badge adapter-badge--${template.adapter}`}>
          {template.adapter}
        </span>
        <span className="template-card__key">
          {template.requiresKey ? (
            <>
              <KeyRound size={13} aria-hidden="true" />
              API key required
            </>
          ) : (
            'No key needed'
          )}
        </span>
      </span>
      <span className="template-card__name">{template.name}</span>
      <span className="template-card__url mono">{template.baseUrl || 'Your own base URL'}</span>
      <span className="template-card__hint">{template.hint}</span>
      <span className="template-card__cta">
        Choose template
        <ArrowRight size={15} aria-hidden="true" />
      </span>
    </button>
  );
}

export default function ConnectionsPage() {
  const connections = useStudio((state) => state.connections);
  const modelsByConnection = useStudio((state) => state.modelsByConnection);
  const modelsLoading = useStudio((state) => state.modelsLoading);
  const loadModels = useStudio((state) => state.loadModels);
  const refreshConnections = useStudio((state) => state.refreshConnections);
  const toast = useStudio((state) => state.toast);
  const navigate = useNavigate();
  const [chooserOpen, setChooserOpen] = useState(false);
  const [formTemplate, setFormTemplate] = useState<string | null>(null);
  const requestedModels = useRef(new Set<string>());

  useEffect(() => {
    for (const connection of connections) {
      if (
        connection.lastSyncAt &&
        !modelsByConnection[connection.id] &&
        !modelsLoading[connection.id] &&
        !requestedModels.current.has(connection.id)
      ) {
        requestedModels.current.add(connection.id);
        void loadModels(connection.id);
      }
    }
  }, [connections, modelsByConnection, modelsLoading, loadModels]);

  const selectedTemplate = formTemplate
    ? CONNECTION_TEMPLATES.find((template) => template.id === formTemplate) ?? null
    : null;

  function openChooser(): void {
    setChooserOpen(true);
  }

  function chooseTemplate(templateId: string): void {
    setChooserOpen(false);
    setFormTemplate(templateId);
  }

  return (
    <div className="connections-page">
      <header className="page-header">
        <div>
          <p className="eyebrow mono">STUDIO / CONNECTIONS</p>
          <h1 className="page-title">Connections</h1>
          <p className="page-subtitle">
            Bring your own models. Connect a local OpenAI-compatible server, OpenRouter, or Demo
            mode, then test and sync the models you want to use.
          </p>
        </div>
        <Button variant="primary" onClick={openChooser}>
          <Plus size={17} aria-hidden="true" />
          Add connection
        </Button>
      </header>

      {connections.length === 0 ? (
        <div className="connections-empty">
          <EmptyState
            icon={<Plug size={22} />}
            title="No connections yet"
            description="Add an OpenAI-compatible local server, paste an OpenRouter key, or try Demo mode with bundled samples. Everything stays on this machine."
          >
            <Button variant="primary" onClick={openChooser}>
              <Plus size={17} aria-hidden="true" />
              Add connection
            </Button>
            <Link to="/" className="btn btn--ghost btn--sm">
              Open Home
            </Link>
          </EmptyState>
          <div className="setup-routes" aria-label="Ways to set up a connection">
            <article className="setup-route">
              <span className="setup-route__icon" aria-hidden="true">
                <Server size={19} />
              </span>
              <h2 className="setup-route__title">Local server</h2>
              <p className="setup-route__copy">
                Point at LM Studio, llama.cpp, stable-diffusion.cpp, Ollama, or any OpenAI-compatible
                endpoint on your network. Usually no API key is needed.
              </p>
            </article>
            <article className="setup-route">
              <span className="setup-route__icon" aria-hidden="true">
                <KeyRound size={19} />
              </span>
              <h2 className="setup-route__title">OpenRouter</h2>
              <p className="setup-route__copy">
                Paste an OpenRouter API key to discover hosted chat, image, and video models with
                capabilities and pricing.
              </p>
            </article>
            <article className="setup-route">
              <span className="setup-route__icon" aria-hidden="true">
                <Sparkles size={19} />
              </span>
              <h2 className="setup-route__title">Demo mode</h2>
              <p className="setup-route__copy">
                Try the studio with bundled sample media. No key and no network needed; requests are
                simulated locally.
              </p>
            </article>
          </div>
        </div>
      ) : (
        <section aria-labelledby="saved-connections-heading">
          <div className="section-heading connections-page__heading">
            <h2 className="section-title" id="saved-connections-heading">
              Saved connections
            </h2>
            <span className="connections-page__count mono">
              {connections.length} saved ·{' '}
              {connections.filter((connection) => connection.enabled).length} enabled
            </span>
          </div>
          <ul className="connection-list">
            {connections.map((connection) => {
              const models = modelsByConnection[connection.id];
              const modelsLabel =
                models !== undefined
                  ? `${models.length} model${models.length === 1 ? '' : 's'}`
                  : modelsLoading[connection.id]
                    ? 'Loading models…'
                    : 'Models not synced';
              return (
                <li key={connection.id}>
                  <Link
                    to={`/connections/${encodeURIComponent(connection.id)}`}
                    className="connection-card"
                  >
                    <div className="connection-card__top">
                      <span className={`adapter-badge adapter-badge--${connection.adapter}`}>
                        {connection.adapter}
                      </span>
                      <StatusChip tone={connection.enabled ? 'success' : 'neutral'} dot>
                        {connection.enabled ? 'Enabled' : 'Paused'}
                      </StatusChip>
                    </div>
                    <div className="connection-card__body">
                      <h3 className="connection-card__name">{connection.name}</h3>
                      <p className="connection-card__url mono">{connection.baseUrl}</p>
                    </div>
                    <dl className="connection-card__meta">
                      <div>
                        <dt>Key</dt>
                        <dd>{keyLabel(connection.hasKey, connection.keyLast4)}</dd>
                      </div>
                      <div>
                        <dt>Priority</dt>
                        <dd className="mono">{connection.routingPriority}</dd>
                      </div>
                      <div>
                        <dt>Concurrency</dt>
                        <dd className="mono">{connection.concurrency}</dd>
                      </div>
                      <div>
                        <dt>Models</dt>
                        <dd>{modelsLabel}</dd>
                      </div>
                    </dl>
                    <span className="connection-card__arrow" aria-hidden="true">
                      <ArrowRight size={18} />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <Dialog
        open={chooserOpen}
        onClose={() => setChooserOpen(false)}
        title="Add connection"
        description="Choose a starting point. You can adjust the adapter, URL, key, headers, and routing after choosing."
        size="lg"
        className="template-dialog"
      >
        <div className="template-grid">
          {CONNECTION_TEMPLATES.map((template) => (
            <TemplateCard key={template.id} template={template} onChoose={chooseTemplate} />
          ))}
        </div>
      </Dialog>

      {formTemplate ? (
        <Dialog
          open
          onClose={() => setFormTemplate(null)}
          title={selectedTemplate ? `Connect ${selectedTemplate.name}` : 'Add connection'}
          description={selectedTemplate?.hint ?? 'Enter the connection details below.'}
          size="lg"
          className="connection-form-dialog"
        >
          <ConnectionForm
            key={formTemplate}
            mode="create"
            initialTemplateId={formTemplate}
            onClose={() => setFormTemplate(null)}
            onSaved={async (saved) => {
              await refreshConnections();
              toast('Connection created.', 'success');
              navigate(`/connections/${encodeURIComponent(saved.id)}?new=1`);
            }}
          />
        </Dialog>
      ) : null}
    </div>
  );
}
