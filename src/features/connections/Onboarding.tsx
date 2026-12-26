import { useState } from 'react';
import { Loader2, Plug, Sparkles } from 'lucide-react';
import { CONNECTION_TEMPLATES } from '../../../shared/connection-templates.ts';
import type { AppSettings, Connection, ModelRecord } from '../../../shared/types.ts';
import type { ConnectionTestResult } from '../../../server/adapters/types.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { BrandMark } from '../../app/BrandMark.tsx';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { useStudio } from '../../store/studio.ts';
import { ConnectionForm } from './ConnectionForm.tsx';

export interface SetupNotice {
  tone: 'warning' | 'danger';
  message: string;
}

export interface OnboardingProps {
  onReady: (notice?: SetupNotice) => void;
}

function setupError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function Onboarding({ onReady }: OnboardingProps) {
  const refreshConnections = useStudio((state) => state.refreshConnections);
  const setModelsForConnection = useStudio((state) => state.setModelsForConnection);
  const toast = useStudio((state) => state.toast);
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null);
  const [demoWorking, setDemoWorking] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const [demoStatus, setDemoStatus] = useState('');

  const activeTemplate = selectedTemplate
    ? CONNECTION_TEMPLATES.find((template) => template.id === selectedTemplate) ?? null
    : null;

  async function tryDemo(): Promise<void> {
    if (demoWorking) {
      return;
    }
    setDemoWorking(true);
    setDemoError(null);
    setDemoStatus('Creating Demo mode…');
    try {
      const created = await api<{ connection: Connection }>('/api/connections', {
        method: 'POST',
        body: { adapter: 'demo', name: 'Demo' },
      });
      const connection = created.connection;
      setDemoStatus('Syncing sample models…');
      let syncFailed = false;
      try {
        const synced = await api<{
          models: ModelRecord[];
          warnings: string[];
          lastSyncAt: string;
        }>(`/api/connections/${encodeURIComponent(connection.id)}/sync`, { method: 'POST' });
        setModelsForConnection(connection.id, synced.models);
      } catch {
        syncFailed = true;
      }
      try {
        const settingsResponse = await api<{ settings: AppSettings }>('/api/settings');
        useStudio.setState({ settings: settingsResponse.settings });
      } catch {
        // Settings were already loaded during bootstrap; a refresh failure is non-fatal.
      }
      await refreshConnections();
      if (syncFailed) {
        toast('Demo was connected, but its sample models could not be synced yet.', 'warning');
        onReady({
          tone: 'warning',
          message: 'Demo was connected, but its sample models could not be synced yet.',
        });
      } else {
        toast('Demo mode is ready.', 'success');
        onReady();
      }
    } catch (error) {
      setDemoError(
        setupError(
          error,
          'Could not start Demo mode. Check that the Open Field server is running and try again.',
        ),
      );
    } finally {
      setDemoWorking(false);
      setDemoStatus('');
    }
  }

  async function finishProviderSetup(connection: Connection): Promise<void> {
    const encodedId = encodeURIComponent(connection.id);
    let testFailure: string | null = null;
    try {
      const tested = await api<{ result: ConnectionTestResult }>(
        `/api/connections/${encodedId}/test`,
        { method: 'POST' },
      );
      if (!tested.result.ok) {
        testFailure =
          tested.result.message ?? `${tested.result.code ?? 'connection test failed'}`;
      }
    } catch (error) {
      testFailure = setupError(error, 'The connection test could not be completed.');
    }

    try {
      const synced = await api<{
        models: ModelRecord[];
        warnings: string[];
        lastSyncAt: string;
      }>(`/api/connections/${encodedId}/sync`, { method: 'POST' });
      setModelsForConnection(connection.id, synced.models);
      await refreshConnections();
      const warningText = synced.warnings.join(' ');
      if (synced.warnings.length > 0) {
        toast('Connection saved with sync warnings.', 'warning');
        onReady({
          tone: 'warning',
          message: `Connection saved, but model sync reported: ${warningText}`,
        });
      } else if (testFailure) {
        toast(`Connection saved and models synced. Test reported: ${testFailure}`, 'warning');
        onReady();
      } else {
        toast('Connection saved and models synced.', 'success');
        onReady();
      }
    } catch (error) {
      const reason = setupError(error, 'The sync request failed.');
      await refreshConnections();
      toast('Connection saved, but syncing models failed.', 'warning');
      onReady({
        tone: 'danger',
        message: `Connection saved, but model sync failed: ${reason} Open the connection to test and sync again.`,
      });
    }
  }

  return (
    <div className="home-welcome onboarding">
      <div className="home-welcome__copy onboarding__copy">
        <BrandMark size={58} className="home-welcome__mark" />
        <p className="eyebrow mono">OPEN FIELD / LOCAL STUDIO</p>
        <h1 className="home-welcome__title onboarding__title">
          Make something only you would make.
        </h1>
        <p className="home-welcome__pitch onboarding__pitch">
          Your models. Your machine. Your field.
        </p>

        <div className="onboarding-steps">
          <section className="onboarding-card" aria-labelledby="onboarding-connect-heading">
            <header className="onboarding-card__header">
              <span className="onboarding-card__step mono">01</span>
              <div>
                <h2 className="onboarding-card__title" id="onboarding-connect-heading">
                  Connect a model
                </h2>
                <p className="onboarding-card__copy">
                  Choose a starting point, then point at your server or paste a key.
                </p>
              </div>
            </header>
            <div className="onboarding-templates">
              {CONNECTION_TEMPLATES.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  className="onboarding-template"
                  onClick={() => setSelectedTemplate(template.id)}
                  disabled={demoWorking}
                  aria-label={`Connect ${template.name}`}
                >
                  <span className="onboarding-template__top">
                    <span className="onboarding-template__name">{template.name}</span>
                    <span className={`adapter-badge adapter-badge--${template.adapter}`}>
                      {template.adapter}
                    </span>
                  </span>
                  <span className="onboarding-template__meta mono">
                    {template.requiresKey ? 'API key needed' : 'No key needed'}
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="onboarding-card onboarding-card--demo" aria-labelledby="onboarding-demo-heading">
            <header className="onboarding-card__header">
              <span className="onboarding-card__step onboarding-card__step--accent mono">02</span>
              <div>
                <h2 className="onboarding-card__title" id="onboarding-demo-heading">
                  Try Demo mode
                </h2>
                <p className="onboarding-card__copy">
                  Sample images, video, and chat bundled locally. No key, no network.
                </p>
              </div>
            </header>
            <div className="demo-samples" aria-hidden="true">
              <span className="demo-sample demo-sample--image" />
              <span className="demo-sample demo-sample--video" />
              <span className="demo-sample demo-sample--chat">
                <Sparkles size={16} />
              </span>
            </div>
            <Button
              variant="primary"
              block
              onClick={() => void tryDemo()}
              disabled={demoWorking}
              aria-busy={demoWorking}
            >
              {demoWorking ? (
                <>
                  <Loader2 size={17} className="spin" aria-hidden="true" />
                  Starting Demo…
                </>
              ) : (
                <>
                  <Sparkles size={17} aria-hidden="true" />
                  Try Demo mode
                </>
              )}
            </Button>
            <p className="onboarding-card__hint">
              Demo runs locally with bundled sample media. No key, no network needed.
            </p>
            {demoError ? (
              <p className="inline-alert inline-alert--danger" role="alert">
                {demoError}
              </p>
            ) : null}
          </section>
        </div>

        <p className="onboarding__status" role="status" aria-live="polite">
          {demoWorking ? demoStatus : ''}
        </p>
        <p className="home-welcome__hint onboarding__privacy">
          <Plug size={14} aria-hidden="true" />
          Connections and generated media stay on this machine.
        </p>
      </div>

      <div className="horizon-art onboarding__art" aria-hidden="true">
        <span className="horizon-art__crop horizon-art__crop--tl" />
        <span className="horizon-art__crop horizon-art__crop--tr" />
        <span className="horizon-art__crop horizon-art__crop--bl" />
        <span className="horizon-art__crop horizon-art__crop--br" />
        <span className="horizon-art__sun" />
        <span className="horizon-art__halo" />
        <span className="horizon-art__line" />
        <span className="horizon-art__ridge horizon-art__ridge--back" />
        <span className="horizon-art__ridge horizon-art__ridge--front" />
        <span className="horizon-art__caption mono">FRAME 02 · DEMO · SAMPLE LIGHT</span>
      </div>

      {selectedTemplate && activeTemplate ? (
        <Dialog
          open
          onClose={() => setSelectedTemplate(null)}
          title={`Connect ${activeTemplate.name}`}
          description={activeTemplate.hint}
          size="lg"
          className="connection-form-dialog"
        >
          <ConnectionForm
            key={selectedTemplate}
            mode="create"
            initialTemplateId={selectedTemplate}
            onClose={() => setSelectedTemplate(null)}
            onSaved={finishProviderSetup}
          />
        </Dialog>
      ) : null}
    </div>
  );
}
