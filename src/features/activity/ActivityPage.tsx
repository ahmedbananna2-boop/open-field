import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RotateCcw, XCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { AssetView, GenerationView } from '../../../shared/types.ts';
import type { UsageSummary } from '../../../shared/usage.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { ErrorState } from '../../components/ErrorState.tsx';
import { Skeleton } from '../../components/Skeleton.tsx';
import { StatusChip, type StatusTone } from '../../components/StatusChip.tsx';
import { costLabel, formatRelativeTime, formatUsd } from '../../lib/format.ts';
import { useStudio } from '../../store/studio.ts';
import { AssetThumb } from '../library/AssetThumb.tsx';
import {
  canCancel,
  canRetry,
  errorHint,
  resultCountLabel,
  statusLabel,
} from './activity-logic.ts';

type ActivityFilter = 'all' | 'active' | 'completed' | 'failed' | 'cancelled';

const PAGE_SIZE = 25;

const FILTER_TABS: Array<{ value: ActivityFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'completed', label: 'Completed' },
  { value: 'failed', label: 'Failed' },
  { value: 'cancelled', label: 'Cancelled' },
];

interface GenerationsResponse {
  generations: GenerationView[];
  total: number;
  nextOffset: number | null;
}

interface UsageResponse {
  summary: UsageSummary;
}

function feedPath(filter: ActivityFilter, limit: number, offset: number): string {
  const params = new URLSearchParams();
  if (filter === 'active') {
    params.set('active', '1');
  } else if (filter !== 'all') {
    params.set('status', filter);
  }
  params.set('limit', String(limit));
  if (offset > 0) {
    params.set('offset', String(offset));
  }
  return `/api/generations?${params.toString()}`;
}

function statusTone(status: GenerationView['status']): StatusTone {
  switch (status) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'cancelled':
      return 'neutral';
    case 'running':
      return 'info';
    case 'queued':
      return 'warning';
  }
}

function mergeUniqueGenerations(
  existing: GenerationView[],
  incoming: GenerationView[],
): GenerationView[] {
  const seen = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

function toAssetView(asset: GenerationView['assets'][number]): AssetView {
  return {
    ...asset,
    url: `/api/assets/${encodeURIComponent(asset.id)}/file`,
    generation: null,
  };
}

export default function ActivityPage() {
  const generationVersion = useStudio((state) => state.generationVersion);
  const resyncVersion = useStudio((state) => state.resyncVersion);
  const refreshActiveGenerations = useStudio((state) => state.refreshActiveGenerations);
  const toast = useStudio((state) => state.toast);

  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [usageError, setUsageError] = useState<ApiClientError | null>(null);
  const [generations, setGenerations] = useState<GenerationView[]>([]);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [retryTarget, setRetryTarget] = useState<GenerationView | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const reqIdRef = useRef(0);

  const refreshAll = useCallback(() => {
    setRefreshTick((tick) => tick + 1);
    void refreshActiveGenerations();
  }, [refreshActiveGenerations]);

  useEffect(() => {
    const controller = new AbortController();
    setUsageError(null);
    api<UsageResponse>('/api/generations/usage', { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) {
          setUsage(response.summary);
        }
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted || (caught instanceof Error && caught.name === 'AbortError')) {
          return;
        }
        setUsageError(
          caught instanceof ApiClientError
            ? caught
            : new ApiClientError(0, 'network_error', "Can't reach the Open Field server. Is it running?"),
        );
      });
    return () => controller.abort();
  }, [generationVersion, resyncVersion, refreshTick]);

  useEffect(() => {
    const controller = new AbortController();
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    api<GenerationsResponse>(feedPath(filter, PAGE_SIZE, 0), { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted || reqId !== reqIdRef.current) {
          return;
        }
        setGenerations(response.generations);
        setTotal(response.total);
        setNextOffset(response.nextOffset);
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted || reqId !== reqIdRef.current) {
          return;
        }
        if (caught instanceof Error && caught.name === 'AbortError') {
          return;
        }
        setError(
          caught instanceof ApiClientError
            ? caught
            : new ApiClientError(0, 'network_error', "Can't reach the Open Field server. Is it running?"),
        );
        setLoading(false);
      });
    return () => controller.abort();
  }, [filter, generationVersion, resyncVersion, refreshTick]);

  async function loadMore(): Promise<void> {
    if (loading || loadingMore || nextOffset === null) {
      return;
    }
    setLoadingMore(true);
    try {
      const response = await api<GenerationsResponse>(feedPath(filter, PAGE_SIZE, nextOffset));
      setGenerations((current) => mergeUniqueGenerations(current, response.generations));
      setTotal(response.total);
      setNextOffset(response.nextOffset);
    } catch (caught) {
      toast(
        caught instanceof ApiClientError ? caught.message : 'Could not load more activity.',
        'danger',
      );
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleCancel(generation: GenerationView): Promise<void> {
    if (busy[generation.id]) {
      return;
    }
    setBusy((current) => ({ ...current, [generation.id]: true }));
    try {
      await api(`/api/generations/${encodeURIComponent(generation.id)}/cancel`, {
        method: 'POST',
      });
      toast('Generation cancelled.', 'info');
      refreshAll();
    } catch (caught) {
      toast(
        caught instanceof ApiClientError ? caught.message : 'Could not cancel generation.',
        'danger',
      );
      refreshAll();
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[generation.id];
        return next;
      });
    }
  }

  async function handleConfirmRetry(): Promise<void> {
    if (!retryTarget) {
      return;
    }
    const target = retryTarget;
    setRetryTarget(null);
    setBusy((current) => ({ ...current, [target.id]: true }));
    try {
      await api(`/api/generations/${encodeURIComponent(target.id)}/retry`, {
        method: 'POST',
      });
      toast('Generation queued to retry.', 'info');
      refreshAll();
    } catch (caught) {
      toast(
        caught instanceof ApiClientError ? caught.message : 'Could not retry generation.',
        'danger',
      );
      refreshAll();
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[target.id];
        return next;
      });
    }
  }

  return (
    <div className="page activity-page">
      <header className="page-header">
        <div>
          <p className="eyebrow mono">ACTIVITY</p>
          <h1 className="page-title">Jobs &amp; usage</h1>
          <p className="page-subtitle">
            Track queued, running, completed, and failed generations across all connections.
          </p>
        </div>
      </header>

      <section className="usage-strip" aria-label="Usage summary">
        {usageError ? (
          <ErrorState
            compact
            title="Could not load usage summary"
            error={usageError}
            onRetry={refreshAll}
          />
        ) : (
          <div className="usage-grid">
            <div className="usage-stat">
              <span className="usage-stat__label">Actual</span>
              <strong className="usage-stat__value">
                {usage && usage.actualCount > 0 ? formatUsd(usage.actualUsd) : '$0.00'}
              </strong>
              <span className="usage-stat__meta">{usage?.actualCount ?? 0} charged</span>
            </div>
            <div className="usage-stat">
              <span className="usage-stat__label">Estimated</span>
              <strong className="usage-stat__value">
                {usage && usage.estimatedCount > 0 ? `~${formatUsd(usage.estimatedUsd)}` : '~$0.00'}
              </strong>
              <span className="usage-stat__meta">{usage?.estimatedCount ?? 0} estimated</span>
            </div>
            <div className="usage-stat">
              <span className="usage-stat__label">Unpriced</span>
              <strong className="usage-stat__value">{usage?.unpricedCount ?? 0}</strong>
              <span className="usage-stat__meta">completed without cost</span>
            </div>
            <div className="usage-stat">
              <span className="usage-stat__label">Local</span>
              <strong className="usage-stat__value">{usage?.localCount ?? 0}</strong>
              <span className="usage-stat__meta">local models</span>
            </div>
            <div className="usage-stat">
              <span className="usage-stat__label">Demo</span>
              <strong className="usage-stat__value">{usage?.demoCount ?? 0}</strong>
              <span className="usage-stat__meta">simulated runs</span>
            </div>
          </div>
        )}
      </section>

      <div className="tab-strip activity-tabs" role="tablist" aria-label="Filter activity">
        {FILTER_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={filter === tab.value}
            className={`tab-button${filter === tab.value ? ' tab-button--active' : ''}`}
            onClick={() => setFilter(tab.value)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error ? (
        <ErrorState
          title="Could not load activity"
          error={error}
          onRetry={refreshAll}
        />
      ) : loading ? (
        <div className="activity-list" role="status" aria-label="Loading activity">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="skeleton__card" />
          ))}
        </div>
      ) : generations.length === 0 ? (
        filter === 'all' ? (
          <EmptyState
            title="No activity yet."
            description="Generate an image or video to see job progress and cost summaries here."
          >
            <Link className="btn btn--primary" to="/image">
              Open Image
            </Link>
            <Link className="btn btn--secondary" to="/video">
              Open Video
            </Link>
          </EmptyState>
        ) : (
          <EmptyState
            title={`No ${filter} generations.`}
            description="Switch filters to see other jobs."
          >
            <Button variant="secondary" onClick={() => setFilter('all')}>
              Show all
            </Button>
          </EmptyState>
        )
      ) : (
        <>
          <p className="field__hint">{resultCountLabel(total)}</p>
          <ul className="activity-list">
            {generations.map((generation) => {
              const adapter = generation.compiled?.target?.adapter;
              const connectionName = generation.compiled?.target?.connectionName ?? 'Deleted connection';
              const modelId = generation.modelId || generation.compiled?.target?.modelId || 'Unknown';
              const missingOutputs =
                generation.outputAssetIds.length > generation.assets.length;
              const hint = errorHint(generation.error);
              const isBusy = Boolean(busy[generation.id]);
              return (
                <li key={generation.id} className="activity-card">
                  <div className="activity-card__header">
                    <div className="activity-card__badges">
                      <span className="asset-card__badge mono">
                        {generation.kind.toUpperCase()}
                      </span>
                      <StatusChip tone={statusTone(generation.status)} dot>
                        {statusLabel(generation)}
                      </StatusChip>
                    </div>
                    <div className="activity-card__meta">
                      <span className="activity-card__cost mono">
                        {costLabel(
                          generation.compiled?.estimate ?? generation.costEstimateUsd,
                          generation.costActualUsd,
                          adapter,
                        )}
                      </span>
                      <span className="activity-card__time">
                        {formatRelativeTime(generation.createdAt)}
                      </span>
                    </div>
                  </div>

                  <p className="activity-card__prompt">
                    {generation.prompt || 'Untitled generation'}
                  </p>
                  <p className="activity-card__target">
                    <span>{connectionName}</span>
                    <span aria-hidden="true"> · </span>
                    <span className="mono">{modelId}</span>
                  </p>

                  {generation.assets.length > 0 ? (
                    <div className="activity-card__outputs">
                      {generation.assets.map((asset) => (
                        <Link
                          key={asset.id}
                          to={`/library/${encodeURIComponent(asset.id)}`}
                          className="activity-card__thumb"
                          aria-label={`Open ${asset.name}`}
                        >
                          <AssetThumb asset={toAssetView(asset)} />
                        </Link>
                      ))}
                    </div>
                  ) : null}

                  {missingOutputs ? (
                    <p className="field__hint">Media deleted</p>
                  ) : null}

                  {generation.warnings.length > 0 ? (
                    <details className="details-block">
                      <summary>
                        {generation.warnings.length === 1
                          ? '1 warning'
                          : `${generation.warnings.length} warnings`}
                      </summary>
                      <ul className="details-block__list">
                        {generation.warnings.map((warning, index) => (
                          <li key={index}>{warning}</li>
                        ))}
                      </ul>
                    </details>
                  ) : null}

                  {generation.error ? (
                    <div className="inline-alert inline-alert--danger" role="alert">
                      <p>{generation.error.message}</p>
                      {hint ? <p className="activity-card__hint">{hint}</p> : null}
                      {generation.job?.providerJob?.providerJobId ? (
                        <p className="mono activity-card__job-id">
                          Provider job: {generation.job.providerJob.providerJobId}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="activity-card__actions">
                    {canCancel(generation) ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleCancel(generation)}
                      >
                        {isBusy ? (
                          <Loader2 size={14} className="spin" aria-hidden="true" />
                        ) : (
                          <XCircle size={14} aria-hidden="true" />
                        )}
                        Cancel
                      </Button>
                    ) : null}
                    {canRetry(generation) ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => setRetryTarget(generation)}
                      >
                        <RotateCcw size={14} aria-hidden="true" />
                        Retry
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>

          {nextOffset !== null ? (
            <div className="library-pagination">
              <Button
                variant="secondary"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          ) : null}
        </>
      )}

      <Dialog
        open={Boolean(retryTarget)}
        onClose={() => setRetryTarget(null)}
        title="Retry generation?"
        description="Retry this generation? This can submit a new billable request to the provider."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRetryTarget(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void handleConfirmRetry()}>
              Retry
            </Button>
          </>
        }
      />
    </div>
  );
}
