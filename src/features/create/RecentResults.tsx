import { Link } from 'react-router-dom';
import { Clapperboard, Film } from 'lucide-react';
import type { ReactElement } from 'react';
import type { AssetView, GenerationKind } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { formatRelativeTime } from '../../lib/format.ts';
import { useResource } from '../../lib/useResource.ts';
import { useStudio } from '../../store/studio.ts';
import { AssetThumb } from '../library/AssetThumb.tsx';

interface RecentResultsProps {
  kind: GenerationKind;
}

function AssetTile({ asset }: { asset: AssetView }): ReactElement {
  if (asset.kind === 'image') {
    return <AssetThumb asset={asset} />;
  }
  const Icon = asset.kind === 'video' ? Film : Clapperboard;
  return (
    <div
      className={`recent-card__thumb recent-card__thumb--${asset.kind}`}
      aria-hidden="true"
    >
      <Icon size={28} strokeWidth={1.5} />
      <span className="recent-card__thumb-label mono">
        {asset.kind.toUpperCase()}
      </span>
    </div>
  );
}

export function RecentResults({ kind }: RecentResultsProps) {
  const assetsVersion = useStudio((state) => state.assetsVersion);
  const resyncVersion = useStudio((state) => state.resyncVersion);
  const resource = useResource(
    (signal) =>
      api<{ assets: AssetView[]; total: number; nextOffset: number | null }>(
        `/api/assets?kind=${kind}&limit=12`,
        { signal },
      ),
    [assetsVersion, resyncVersion],
  );
  const assets = resource.data?.assets ?? [];

  return (
    <section className="panel" aria-labelledby="recent-heading">
      <div className="section-heading">
        <div>
          <h2 className="section-title" id="recent-heading">
            Recent {kind}
          </h2>
          <p className="panel__subtitle">
            Completed and queued media for {kind}. Follow jobs in the tray.
          </p>
        </div>
      </div>
      {resource.loading && assets.length === 0 ? (
        <div className="recent-grid" aria-label="Loading recent assets" role="status">
          {[0, 1, 2].map((index) => (
            <div key={index} className="recent-card recent-card--skeleton">
              <div className="recent-card__thumb recent-card__thumb--loading">
                <span className="skeleton skeleton__line" />
              </div>
              <div className="recent-card__body">
                <span className="skeleton skeleton__line skeleton__line--short" />
              </div>
            </div>
          ))}
        </div>
      ) : resource.error ? (
        <p className="inline-alert" role="alert">
          Recent {kind} could not be loaded.
        </p>
      ) : assets.length === 0 ? (
        <p className="panel__empty">Nothing here yet for {kind}. Generate or upload {kind} media.</p>
      ) : (
        <div className="recent-grid">
          {assets.map((asset) => (
            <Link
              key={asset.id}
              to={`/library/${encodeURIComponent(asset.id)}`}
              className="recent-card"
            >
              <div className="recent-card__thumb">
                <AssetTile asset={asset} />
              </div>
              <div className="recent-card__body">
                <span className="recent-card__kind mono">{asset.kind.toUpperCase()}</span>
                <h3 className="recent-card__title">{asset.name}</h3>
                <p className="recent-card__meta">{formatRelativeTime(asset.createdAt)}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
