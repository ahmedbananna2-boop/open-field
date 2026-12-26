import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Clapperboard,
  Film,
  Image as ImageIcon,
  Images,
  Plug,
} from 'lucide-react';
import type { AssetView } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { EmptyState } from '../components/EmptyState.tsx';
import { ErrorState } from '../components/ErrorState.tsx';
import { Skeleton } from '../components/Skeleton.tsx';
import { StatusChip } from '../components/StatusChip.tsx';
import { formatRelativeTime } from '../lib/format.ts';
import { useAssetMedia } from '../lib/useAssetMedia.ts';
import { useResource } from '../lib/useResource.ts';
import { useStudio } from '../store/studio.ts';
import { Onboarding, type SetupNotice } from '../features/connections/Onboarding.tsx';

function ImageThumb({ assetId }: { assetId: string }) {
  const { src, loading, error, retry } = useAssetMedia(assetId);
  if (loading) {
    return (
      <div className="recent-card__thumb recent-card__thumb--loading">
        <Skeleton className="recent-card__thumb-skeleton" />
      </div>
    );
  }
  if (error || !src) {
    return (
      <div className="recent-card__thumb recent-card__thumb--missing" role="group" aria-label="Media unavailable">
        <span>Media unavailable</span>
        <button
          type="button"
          className="text-button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            retry();
          }}
        >
          Retry
        </button>
      </div>
    );
  }
  return (
    <div className="recent-card__thumb">
      <img src={src} alt="" loading="lazy" decoding="async" />
    </div>
  );
}

function RecentThumb({ asset }: { asset: AssetView }) {
  if (asset.kind === 'image') {
    return <ImageThumb assetId={asset.id} />;
  }
  const Icon = asset.kind === 'video' ? Film : Clapperboard;
  return (
    <div className={`recent-card__thumb recent-card__thumb--${asset.kind}`} aria-hidden="true">
      <Icon size={28} strokeWidth={1.5} />
      <span className="recent-card__thumb-label mono">
        {asset.kind === 'video' ? 'VIDEO' : 'AUDIO'}
      </span>
    </div>
  );
}

const QUICK_ACTIONS = [
  {
    to: '/image',
    label: 'Image',
    description: 'Still frames, references, and styles.',
    icon: ImageIcon,
    accent: 'quick-action--accent',
  },
  {
    to: '/video',
    label: 'Video',
    description: 'Short shots with camera language and motion.',
    icon: Clapperboard,
    accent: 'quick-action--sage',
  },
  {
    to: '/library',
    label: 'Library',
    description: 'Everything you have made and uploaded.',
    icon: Images,
    accent: 'quick-action--info',
  },
  {
    to: '/connections',
    label: 'Connections',
    description: 'Models, endpoints, and routing.',
    icon: Plug,
    accent: 'quick-action--neutral',
  },
] as const;

function greetingForNow(): string {
  const hour = new Date().getHours();
  if (hour < 12) {
    return 'Good morning';
  }
  if (hour < 18) {
    return 'Good afternoon';
  }
  return 'Good evening';
}

function HomeConnected({
  notice,
  onDismissNotice,
}: {
  notice: SetupNotice | null;
  onDismissNotice: () => void;
}) {
  const connections = useStudio((state) => state.connections);
  const resyncVersion = useStudio((state) => state.resyncVersion);
  const assetsVersion = useStudio((state) => state.assetsVersion);
  const generationVersion = useStudio((state) => state.generationVersion);
  const [greeting] = useState(greetingForNow);
  const enabledConnections = connections.filter((connection) => connection.enabled);

  const recent = useResource(
    (signal) => api<{ assets: AssetView[] }>('/api/assets?limit=4', { signal }),
    [resyncVersion, assetsVersion, generationVersion],
  );
  const assets = recent.data?.assets ?? [];

  return (
    <div className="home">
      <header className="page-header home__header">
        <div>
          <p className="eyebrow mono">HOME / FIELD NOTES</p>
          <h1 className="page-title">{greeting}.</h1>
          <p className="page-subtitle">Your studio is ready. Where would you like to begin?</p>
        </div>
        <div className="home__stamp mono" aria-hidden="true">
          <span>FIELD</span>
          <span>01</span>
        </div>
      </header>

      {notice ? (
        <div
          className={`home__notice home__notice--${notice.tone}`}
          role={notice.tone === 'danger' ? 'alert' : 'status'}
        >
          <p className="home__notice-copy">{notice.message}</p>
          <button type="button" className="text-button" onClick={onDismissNotice}>
            Dismiss
          </button>
        </div>
      ) : null}

      <section className="home__section" aria-labelledby="quick-actions-heading">
        <h2 className="section-title" id="quick-actions-heading">
          Start something
        </h2>
        <div className="quick-grid">
          {QUICK_ACTIONS.map((action) => {
            const Icon = action.icon;
            return (
              <Link key={action.to} to={action.to} className={`quick-action ${action.accent}`}>
                <span className="quick-action__icon" aria-hidden="true">
                  <Icon size={22} />
                </span>
                <span className="quick-action__copy">
                  <span className="quick-action__label">{action.label}</span>
                  <span className="quick-action__description">{action.description}</span>
                </span>
                <ArrowRight size={17} className="quick-action__arrow" aria-hidden="true" />
              </Link>
            );
          })}
        </div>
      </section>

      <section className="home__section" aria-labelledby="recent-heading">
        <div className="section-heading">
          <h2 className="section-title" id="recent-heading">
            Recent
          </h2>
          <Link to="/library" className="text-link">
            Open Library
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </div>
        {recent.loading && !recent.data ? (
          <div className="recent-grid" aria-label="Loading recent assets" role="status">
            {[0, 1, 2, 3].map((index) => (
              <div className="recent-card recent-card--skeleton" key={index}>
                <Skeleton className="recent-card__thumb-skeleton" />
                <div className="recent-card__body">
                  <Skeleton className="skeleton__line skeleton__line--short" />
                  <Skeleton className="skeleton__line" />
                </div>
              </div>
            ))}
          </div>
        ) : recent.error ? (
          <ErrorState
            compact
            title="Recent work could not be loaded"
            error={recent.error}
            onRetry={recent.reload}
          />
        ) : assets.length === 0 ? (
          <EmptyState
            className="empty-state--panel"
            icon={<ImageIcon size={22} />}
            title="Nothing here yet"
            description="Completed images and videos will land here. Try Demo mode, generate a frame, or upload media."
          >
            <Link to="/image" className="btn btn--secondary btn--sm">
              Open Image
            </Link>
            <Link to="/video" className="btn btn--ghost btn--sm">
              Open Video
            </Link>
          </EmptyState>
        ) : (
          <div className="recent-grid">
            {assets.slice(0, 4).map((asset) => (
              <Link
                key={asset.id}
                to={`/library/${encodeURIComponent(asset.id)}`}
                className="recent-card"
              >
                <RecentThumb asset={asset} />
                <div className="recent-card__body">
                  <span className="recent-card__kind mono">{asset.kind.toUpperCase()}</span>
                  <h3 className="recent-card__title">
                    {asset.generation?.prompt || asset.name || 'Untitled'}
                  </h3>
                  <p className="recent-card__meta">{formatRelativeTime(asset.createdAt)}</p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section className="home__section" aria-labelledby="connections-heading">
        <div className="panel connections-panel">
          <div className="section-heading">
            <div>
              <h2 className="section-title" id="connections-heading">
                Active connections
              </h2>
              <p className="panel__subtitle">
                {enabledConnections.length === 1
                  ? '1 enabled connection is ready for routing.'
                  : `${enabledConnections.length} enabled connections are ready for routing.`}
              </p>
            </div>
            <Link to="/connections" className="text-link">
              Manage connections
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </div>
          {enabledConnections.length === 0 ? (
            <p className="panel__empty">
              No enabled connections yet. Open Connections to enable one or add another model.
            </p>
          ) : (
            <ul className="connection-mini-list">
              {enabledConnections.map((connection) => (
                <li key={connection.id} className="connection-mini">
                  <span className={`adapter-badge adapter-badge--${connection.adapter}`}>
                    {connection.adapter}
                  </span>
                  <span className="connection-mini__copy">
                    <span className="connection-mini__name">{connection.name}</span>
                    <span className="connection-mini__url mono">{connection.baseUrl}</span>
                  </span>
                  <StatusChip tone="success" dot>
                    Enabled
                  </StatusChip>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

export default function HomePage() {
  const connections = useStudio((state) => state.connections);
  const [notice, setNotice] = useState<SetupNotice | null>(null);
  if (connections.length === 0) {
    return <Onboarding onReady={(next) => setNotice(next ?? null)} />;
  }
  return <HomeConnected notice={notice} onDismissNotice={() => setNotice(null)} />;
}
