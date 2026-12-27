import { FolderInput, Star } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { AssetView } from '../../../shared/types.ts';
import { formatRelativeTime } from '../../lib/format.ts';
import { AssetThumb } from './AssetThumb.tsx';

export interface AssetCardProps {
  asset: AssetView;
  viewMode: 'grid' | 'list';
  busyFavorite?: boolean;
  onToggleFavorite: (asset: AssetView) => void;
  onRequestMove: (asset: AssetView) => void;
}

export function AssetCard({
  asset,
  viewMode,
  busyFavorite = false,
  onToggleFavorite,
  onRequestMove,
}: AssetCardProps) {
  const snippet = asset.generation?.prompt?.trim() ?? '';
  const sourceLabel = asset.source === 'upload' ? 'Upload' : 'Generated';
  const kindLabel = asset.kind.toUpperCase();

  return (
    <article className={`asset-card asset-card--${viewMode}`}>
      <Link
        to={`/library/${encodeURIComponent(asset.id)}`}
        className="asset-card__link"
        aria-label={`Open ${asset.name}`}
      >
        <div className="asset-card__media">
          <AssetThumb asset={asset} />
        </div>
        <div className="asset-card__body">
          <h3 className="asset-card__title">{asset.name}</h3>
          {snippet ? (
            <p className="asset-card__prompt">{snippet}</p>
          ) : null}
          <div className="asset-card__meta">
            <span className="asset-card__badge mono">{kindLabel}</span>
            <span className="asset-card__badge">{sourceLabel}</span>
            <span className="asset-card__time">{formatRelativeTime(asset.createdAt)}</span>
          </div>
        </div>
      </Link>

      <div className="asset-card__actions">
        <button
          type="button"
          className={`icon-button icon-button--sm asset-card__star${asset.favorite ? ' asset-card__star--active' : ''}`}
          aria-label={asset.favorite ? `Remove ${asset.name} from favorites` : `Favorite ${asset.name}`}
          aria-pressed={asset.favorite}
          disabled={busyFavorite}
          onClick={() => onToggleFavorite(asset)}
        >
          <Star size={16} aria-hidden="true" fill={asset.favorite ? 'currentColor' : 'none'} />
        </button>
        <button
          type="button"
          className="icon-button icon-button--sm"
          aria-label={`Move ${asset.name} to folder`}
          title="Move to…"
          onClick={() => onRequestMove(asset)}
        >
          <FolderInput size={16} aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}
