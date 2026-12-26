import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Clapperboard, Film, Image as ImageIcon, Loader2, X } from 'lucide-react';
import type { GenerationView } from '../../shared/types.ts';
import { ApiClientError, api } from '../api/client.ts';
import { useStudio } from '../store/studio.ts';

function statusText(generation: GenerationView): string {
  if (generation.status === 'queued' || generation.job.state === 'queued') {
    return generation.queuePosition !== null && generation.queuePosition !== undefined
      ? `Queued · #${generation.queuePosition}`
      : 'Queued';
  }
  if (generation.job.state === 'polling') {
    return 'Rendering at provider';
  }
  return 'Running';
}

function isStillActive(generation: GenerationView): boolean {
  return generation.status === 'queued' || generation.status === 'running';
}

export function JobTray() {
  const activeGenerations = useStudio((state) => state.activeGenerations);
  const refreshActiveGenerations = useStudio((state) => state.refreshActiveGenerations);
  const toast = useStudio((state) => state.toast);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const toggleRef = useRef<HTMLButtonElement>(null);

  const activeCount = activeGenerations.length;

  useEffect(() => {
    if (activeCount === 0) {
      setExpanded(false);
    }
  }, [activeCount]);

  useEffect(() => {
    if (!expanded) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setExpanded(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [expanded]);

  if (activeCount === 0) {
    return null;
  }

  async function cancelGeneration(id: string): Promise<void> {
    if (busy[id]) {
      return;
    }
    setBusy((current) => ({ ...current, [id]: true }));
    try {
      const response = await api<{ generation: GenerationView }>(
        `/api/generations/${encodeURIComponent(id)}/cancel`,
        { method: 'POST' },
      );
      const generation = response.generation;
      useStudio.setState((state) => ({
        activeGenerations: isStillActive(generation)
          ? state.activeGenerations.map((item) => (item.id === id ? generation : item))
          : state.activeGenerations.filter((item) => item.id !== id),
      }));
      if (!isStillActive(generation)) {
        toast('Generation cancelled.', 'info');
      }
      void refreshActiveGenerations();
    } catch (error) {
      const message =
        error instanceof ApiClientError ? error.message : 'Could not cancel the job. Try again.';
      toast(message, 'danger');
      void refreshActiveGenerations();
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
  }

  return (
    <div className="job-tray">
      {expanded ? (
        <section
          id="job-tray-panel"
          className="job-tray__panel"
          aria-label="Active generations"
        >
          <header className="job-tray__panel-header">
            <div>
              <p className="eyebrow mono">JOB TRAY</p>
              <h2 className="job-tray__panel-title">
                {activeCount === 1 ? '1 generation in progress' : `${activeCount} generations in progress`}
              </h2>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="Collapse job tray"
              onClick={() => {
                setExpanded(false);
                toggleRef.current?.focus();
              }}
            >
              <X size={17} aria-hidden="true" />
            </button>
          </header>
          <ul className="job-tray__list">
            {activeGenerations.map((generation) => {
              const Icon = generation.kind === 'video' ? Film : ImageIcon;
              const cancelling = Boolean(busy[generation.id]);
              return (
                <li key={generation.id} className="job-row">
                  <span className={`job-row__icon job-row__icon--${generation.kind}`} aria-hidden="true">
                    <Icon size={17} />
                  </span>
                  <div className="job-row__copy">
                    <span className="job-row__kind mono">{generation.kind.toUpperCase()}</span>
                    <p className="job-row__prompt" title={generation.prompt}>
                      {generation.prompt || 'Untitled generation'}
                    </p>
                    <p className="job-row__status" aria-live="polite">
                      <span className="spinner spinner--small" aria-hidden="true" />
                      {statusText(generation)}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm job-row__cancel"
                    onClick={() => void cancelGeneration(generation.id)}
                    disabled={cancelling}
                    aria-label={`Cancel ${generation.kind} generation`}
                  >
                    {cancelling ? (
                      <Loader2 size={15} className="spin" aria-hidden="true" />
                    ) : (
                      <Clapperboard size={15} aria-hidden="true" />
                    )}
                    Cancel
                  </button>
                </li>
              );
            })}
          </ul>
          <Link to="/activity" className="text-link job-tray__link">
            View activity
          </Link>
        </section>
      ) : null}

      <button
        ref={toggleRef}
        type="button"
        className="job-tray__toggle"
        aria-expanded={expanded}
        aria-controls="job-tray-panel"
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="spinner" aria-hidden="true" />
        <span className="job-tray__count">{activeCount}</span>
        <span className="job-tray__toggle-label">
          {activeCount === 1 ? 'active job' : 'active jobs'}
        </span>
      </button>
    </div>
  );
}
