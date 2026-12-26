import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  Pencil,
  Plug,
  RefreshCw,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { ConnectionTestResult } from '../../../server/adapters/types.ts';
import type { ModelRecord } from '../../../shared/types.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { Skeleton } from '../../components/Skeleton.tsx';
import { StatusChip } from '../../components/StatusChip.tsx';
import { formatRelativeTime } from '../../lib/format.ts';
import { useStudio } from '../../store/studio.ts';
import { ConnectionForm } from './ConnectionForm.tsx';
import { keyLabel, modelBadges, sourceLabel } from './connection-logic.ts';
import { ModelOverrides } from './ModelOverrides.tsx';

const DELETE_WARNING =
  'Deletes this connection, its saved key, and synced model data. Generated media stays in your Library.';

function clientErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

function testFailureHint(code: string | undefined): string {
  switch (code) {
    case 'provider_auth':
      return 'Authentication failed. Check the API key saved for this connection.';
    case 'connection_failed':
      return 'Could not reach the provider. Check that the server is running and that the URL includes /v1 where needed.';
    case 'provider_timeout':
      return 'The server did not answer in time. Check that it is running and reachable.';
    default:
      return 'Check the connection URL and credentials, then try again.';
  }
}

interface SyncResponse {
  models: ModelRecord[];
  warnings: string[];
  lastSyncAt: string;
}

export default function ConnectionDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isNew = searchParams.get('new') === '1';
  const connection = useStudio((state) =>
    state.connections.find((item) => item.id === id),
  );
  const models = useStudio((state) => state.modelsByConnection[id]);
  const modelsLoading = useStudio((state) => Boolean(state.modelsLoading[id]));
  const resyncVersion = useStudio((state) => state.resyncVersion);
  const loadModels = useStudio((state) => state.loadModels);
  const setModelsForConnection = useStudio((state) => state.setModelsForConnection);
  const refreshConnections = useStudio((state) => state.refreshConnections);
  const toast = useStudio((state) => state.toast);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [overrideRecord, setOverrideRecord] = useState<ModelRecord | null>(null);

  useEffect(() => {
    if (id) {
      void loadModels(id, true);
    }
  }, [id, loadModels, resyncVersion]);

  if (!connection) {
    return (
      <div className="connection-detail">
        <Link to="/connections" className="text-link connection-detail__back">
          <ArrowLeft size={16} aria-hidden="true" />
          Connections
        </Link>
        <EmptyState
          icon={<Plug size={22} />}
          title="Connection not found"
          description="This connection may have been deleted, or the link is no longer valid."
        >
          <Link to="/connections" className="btn btn--primary btn--sm">
            Back to Connections
          </Link>
        </EmptyState>
      </div>
    );
  }

  const modelList = models ?? [];

  async function testConnection(): Promise<void> {
    if (testing || !connection) {
      return;
    }
    setTesting(true);
    setTestError(null);
    try {
      const response = await api<{ result: ConnectionTestResult }>(
        `/api/connections/${encodeURIComponent(connection.id)}/test`,
        { method: 'POST' },
      );
      setTestResult(response.result);
      if (response.result.ok) {
        toast('Connection test passed.', 'success');
      }
    } catch (error) {
      setTestError(
        clientErrorMessage(error, 'Could not test this connection. Check the server and try again.'),
      );
    } finally {
      setTesting(false);
    }
  }

  async function syncModels(): Promise<void> {
    if (syncing || !connection) {
      return;
    }
    setSyncing(true);
    setSyncError(null);
    setSyncWarnings([]);
    try {
      const response = await api<SyncResponse>(
        `/api/connections/${encodeURIComponent(connection.id)}/sync`,
        { method: 'POST' },
      );
      setModelsForConnection(connection.id, response.models);
      setSyncWarnings(response.warnings);
      await refreshConnections();
      toast(
        response.models.length === 1
          ? 'Synced 1 model.'
          : `Synced ${response.models.length} models.`,
        'success',
      );
    } catch (error) {
      setSyncError(
        clientErrorMessage(error, 'Could not sync models. Check the connection and try again.'),
      );
    } finally {
      setSyncing(false);
    }
  }

  async function deleteConnection(): Promise<void> {
    if (deleting || !connection) {
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      await api<void>(`/api/connections/${encodeURIComponent(connection.id)}`, {
        method: 'DELETE',
      });
      setDeleteOpen(false);
      await refreshConnections();
      toast('Connection deleted.', 'success');
      navigate('/connections', { replace: true });
    } catch (error) {
      if (error instanceof ApiClientError && (error.status === 409 || error.code === 'connection_busy')) {
        setDeleteError('Cancel or finish its active jobs before deleting.');
      } else {
        setDeleteError(clientErrorMessage(error, 'Could not delete this connection.'));
      }
    } finally {
      setDeleting(false);
    }
  }

  function handleOverrideSaved(saved: ModelRecord): void {
    const current = useStudio.getState().modelsByConnection[id] ?? [];
    if (current.length > 0) {
      setModelsForConnection(
        id,
        current.map((record) =>
          record.modelId === saved.modelId ? saved : record,
        ),
      );
    }
    void loadModels(id, true);
  }

  const lastSync = connection.lastSyncAt
    ? formatRelativeTime(connection.lastSyncAt)
    : 'Never synced';

  return (
    <div className="connection-detail">
      <Link to="/connections" className="text-link connection-detail__back">
        <ArrowLeft size={16} aria-hidden="true" />
        Connections
      </Link>

      <header className="page-header connection-detail__header">
        <div className="connection-detail__copy">
          <p className="eyebrow mono">CONNECTIONS / {connection.adapter.toUpperCase()}</p>
          <div className="connection-detail__title-row">
            <h1 className="page-title">{connection.name}</h1>
            <span className={`adapter-badge adapter-badge--${connection.adapter}`}>
              {connection.adapter}
            </span>
            <StatusChip tone={connection.enabled ? 'success' : 'neutral'} dot>
              {connection.enabled ? 'Enabled' : 'Paused'}
            </StatusChip>
          </div>
          <p className="page-subtitle connection-detail__url mono">{connection.baseUrl}</p>
          <dl className="connection-detail__facts">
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
              <dt>Last sync</dt>
              <dd>{lastSync}</dd>
            </div>
          </dl>
        </div>
        <div className="connection-detail__actions">
          <Button
            variant="secondary"
            onClick={() => void testConnection()}
            disabled={testing || syncing}
            aria-busy={testing}
          >
            {testing ? (
              <Loader2 size={16} className="spin" aria-hidden="true" />
            ) : (
              <CheckCircle2 size={16} aria-hidden="true" />
            )}
            {testing ? 'Testing…' : 'Test'}
          </Button>
          <Button
            variant="secondary"
            onClick={() => void syncModels()}
            disabled={syncing || testing}
            aria-busy={syncing}
          >
            {syncing ? (
              <Loader2 size={16} className="spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={16} aria-hidden="true" />
            )}
            {syncing ? 'Syncing…' : 'Sync models'}
          </Button>
          <Button variant="secondary" onClick={() => setEditing(true)} disabled={syncing || deleting}>
            <Pencil size={16} aria-hidden="true" />
            Edit
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setDeleteError(null);
              setDeleteOpen(true);
            }}
            disabled={syncing || deleting}
          >
            <Trash2 size={16} aria-hidden="true" />
            Delete
          </Button>
        </div>
      </header>

      {isNew ? (
        <p className="connection-callout" role="status">
          <CheckCircle2 size={17} aria-hidden="true" />
          Connection saved. Test it, then sync models.
        </p>
      ) : null}

      {testError ? (
        <p className="inline-alert inline-alert--danger connection-detail__alert" role="alert">
          {testError}
        </p>
      ) : null}
      {testResult ? (
        testResult.ok ? (
          <div className="test-result test-result--success" role="status">
            <CheckCircle2 size={20} aria-hidden="true" />
            <div>
              <p className="test-result__title">
                Connected — {testResult.modelCount ?? 0}{' '}
                model{testResult.modelCount === 1 ? '' : 's'} available
              </p>
              <p className="test-result__copy">
                The endpoint answered. Sync models to update the capability catalog.
              </p>
            </div>
          </div>
        ) : (
          <div className="test-result test-result--danger" role="alert">
            <AlertTriangle size={20} aria-hidden="true" />
            <div>
              <p className="test-result__title">
                Connection test failed
                {testResult.code ? (
                  <>
                    {' '}
                    <span className="test-result__code mono">{testResult.code}</span>
                  </>
                ) : null}
              </p>
              <p className="test-result__copy">{testFailureHint(testResult.code)}</p>
              {testResult.message ? (
                <p className="test-result__detail">{testResult.message}</p>
              ) : null}
            </div>
          </div>
        )
      ) : null}

      {syncError ? (
        <p className="inline-alert inline-alert--danger connection-detail__alert" role="alert">
          {syncError}
        </p>
      ) : null}
      {syncWarnings.length > 0 ? (
        <div className="test-result test-result--warning" role="status">
          <AlertTriangle size={20} aria-hidden="true" />
          <div>
            <p className="test-result__title">Synced with warnings</p>
            <ul className="test-result__list">
              {syncWarnings.map((warning, index) => (
                <li key={`${index}-${warning}`}>{warning}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      <section className="panel connection-models" aria-labelledby="connection-models-heading">
        <div className="section-heading">
          <div>
            <h2 className="section-title" id="connection-models-heading">
              Models
            </h2>
            <p className="panel__subtitle">
              {modelsLoading && modelList.length === 0
                ? 'Loading models…'
                : modelList.length === 1
                  ? '1 model in the catalog. Overrides stay through sync.'
                  : `${modelList.length} models in the catalog. Overrides stay through sync.`}
            </p>
          </div>
          {modelList.length > 0 ? (
            <span className="mono connection-models__count">{modelList.length} listed</span>
          ) : null}
        </div>

        {modelsLoading && modelList.length === 0 ? (
          <div className="model-list" aria-label="Loading models" role="status">
            {[0, 1, 2].map((index) => (
              <div className="model-row model-row--skeleton" key={index}>
                <div className="model-row__main">
                  <Skeleton className="skeleton__line skeleton__line--short" />
                  <Skeleton className="skeleton__line" />
                </div>
                <Skeleton className="model-row__button-skeleton" />
              </div>
            ))}
          </div>
        ) : modelList.length === 0 ? (
          <EmptyState
            icon={<Wrench size={22} />}
            title="No models synced yet"
            description={
              connection.lastSyncAt
                ? 'The last sync returned no models. Test the connection, then sync again.'
                : 'Test the connection, then sync models to discover what this endpoint can run.'
            }
          >
            <Button variant="primary" onClick={() => void syncModels()} disabled={syncing}>
              {syncing ? (
                <>
                  <Loader2 size={16} className="spin" aria-hidden="true" />
                  Syncing…
                </>
              ) : (
                'Sync models'
              )}
            </Button>
          </EmptyState>
        ) : (
          <ul className="model-list">
            {modelList.map((record) => {
              const badges = modelBadges(record.descriptor);
              const source = sourceLabel(record);
              const manual = record.overrides !== null;
              return (
                <li className="model-row" key={record.modelId}>
                  <div className="model-row__main">
                    <div className="model-row__heading">
                      <h3 className="model-row__name">{record.descriptor.displayName}</h3>
                      <StatusChip
                        tone={manual ? 'accent' : record.discoveredSource === 'inferred' ? 'info' : 'neutral'}
                        className={manual ? 'model-source model-source--manual' : 'model-source'}
                      >
                        {source}
                      </StatusChip>
                    </div>
                    <p className="model-row__id mono">{record.modelId}</p>
                    {badges.length > 0 ? (
                      <ul className="badge-row" aria-label={`Capabilities for ${record.descriptor.displayName}`}>
                        {badges.map((badge) => (
                          <li className="cap-badge" key={badge}>
                            {badge}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="model-row__nobadge">No native capabilities listed.</p>
                    )}
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setOverrideRecord(record)}
                    aria-label={`Edit capabilities for ${record.descriptor.displayName}`}
                  >
                    <Pencil size={15} aria-hidden="true" />
                    Edit capabilities
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {editing ? (
        <Dialog
          open
          onClose={() => setEditing(false)}
          title={`Edit ${connection.name}`}
          description="Update the endpoint, saved key, headers, or routing behavior."
          size="lg"
          className="connection-form-dialog"
        >
          <ConnectionForm
            mode="update"
            connection={connection}
            onClose={() => setEditing(false)}
            onSaved={() => {
              setEditing(false);
            }}
          />
        </Dialog>
      ) : null}

      {overrideRecord ? (
        <ModelOverrides
          key={`${overrideRecord.connectionId}:${overrideRecord.modelId}`}
          record={overrideRecord}
          onClose={() => setOverrideRecord(null)}
          onSaved={handleOverrideSaved}
        />
      ) : null}

      <Dialog
        open={deleteOpen}
        onClose={() => {
          if (!deleting) {
            setDeleteOpen(false);
          }
        }}
        title={`Delete ${connection.name}?`}
        description={DELETE_WARNING}
        size="sm"
        className="delete-dialog"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)} disabled={deleting}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => void deleteConnection()}
              disabled={deleting}
              aria-busy={deleting}
            >
              {deleting ? (
                <>
                  <Loader2 size={16} className="spin" aria-hidden="true" />
                  Deleting…
                </>
              ) : (
                <>
                  <Trash2 size={16} aria-hidden="true" />
                  Delete connection
                </>
              )}
            </Button>
          </>
        }
      >
        {deleteError ? (
          <p className="inline-alert inline-alert--danger" role="alert">
            {deleteError}
          </p>
        ) : null}
        <p className="dialog__description">
          This action cannot be undone. Settings and generated media in the Library are kept.
        </p>
      </Dialog>
    </div>
  );
}
