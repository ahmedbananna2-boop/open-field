import { useAssetMedia } from '../../lib/useAssetMedia.ts';

interface CharacterReferenceThumbProps {
  assetId: string;
  alt?: string;
  className?: string;
}

export function CharacterReferenceThumb({
  assetId,
  alt = '',
  className = '',
}: CharacterReferenceThumbProps) {
  const media = useAssetMedia(assetId);
  const classes = ['characters__thumb', className].filter(Boolean).join(' ');
  if (media.loading) {
    return (
      <div className={`${classes} characters__thumb--loading`} role="status" aria-label="Loading image">
        <span className="skeleton skeleton__line" />
      </div>
    );
  }
  if (media.error || !media.src) {
    return (
      <div className={`${classes} characters__thumb--missing`} role="group" aria-label="Media unavailable">
        <span>Media unavailable</span>
      </div>
    );
  }
  return (
    <div className={classes}>
      <img src={media.src} alt={alt} loading="lazy" decoding="async" />
    </div>
  );
}
