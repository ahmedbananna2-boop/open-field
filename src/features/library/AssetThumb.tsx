import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Clapperboard, Film } from 'lucide-react';
import type { AssetView } from '../../../shared/types.ts';
import { useAssetMedia } from '../../lib/useAssetMedia.ts';

interface AssetThumbProps {
  asset: AssetView;
  className?: string;
}

interface LazyImageProps {
  asset: AssetView;
  className?: string;
}

/** Video and audio tiles never fetch the full file. */
function PlaceholderTile({ asset }: { asset: AssetView }): ReactElement {
  const Icon = asset.kind === 'video' ? Film : Clapperboard;
  return (
    <div className="asset-thumb" aria-hidden="true">
      <Icon size={28} strokeWidth={1.5} />
      <span className="asset-thumb__kind mono">
        {asset.kind.toUpperCase()}
      </span>
      {asset.name ? <span className="asset-thumb__label">{asset.name}</span> : null}
      {asset.durationMs ? (
        <span className="asset-thumb__label mono">
          {Math.round((asset.durationMs ?? 0) / 1000)}s
        </span>
      ) : null}
    </div>
  );
}

function RenderedImage({ asset }: { asset: AssetView }): ReactElement {
  const media = useAssetMedia(asset.id);
  if (media.loading) {
    return (
      <div className="asset-thumb asset-thumb--loading">
        <span className="skeleton skeleton__line" />
      </div>
    );
  }
  if (media.error || !media.src) {
    return (
      <div className="asset-thumb asset-thumb--missing" role="group" aria-label="Media unavailable">
        <span>Media unavailable</span>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            media.retry();
          }}
        >
          Retry
        </button>
      </div>
    );
  }
  return (
    <div className="asset-thumb">
      <img src={media.src} alt="" loading="lazy" decoding="async" />
    </div>
  );
}

/**
 * IntersectionObserver gate (200px root margin) before the image file is
 * fetched. Images only fetch once near the viewport.
 */
function LazyImage({ asset, className = '' }: LazyImageProps): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [nearViewport, setNearViewport] = useState(false);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  if (!nearViewport) {
    return (
      <div ref={containerRef} className={`asset-thumb asset-thumb--loading ${className}`.trim()}>
        <span className="skeleton skeleton__line" />
      </div>
    );
  }
  return <RenderedImage asset={asset} />;
}

export function AssetThumb({ asset, className = '' }: AssetThumbProps) {
  if (asset.kind !== 'image') {
    return <PlaceholderTile asset={asset} />;
  }
  return <LazyImage asset={asset} className={className} />;
}
