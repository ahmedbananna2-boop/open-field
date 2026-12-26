import type { CSSProperties } from 'react';

export interface SkeletonProps {
  className?: string;
  style?: CSSProperties;
}

export function Skeleton({ className = '', style }: SkeletonProps) {
  return <span className={['skeleton', className].filter(Boolean).join(' ')} style={style} aria-hidden="true" />;
}

export function PageSkeleton() {
  return (
    <div className="page-skeleton" role="status" aria-label="Loading page">
      <Skeleton className="skeleton__eyebrow" />
      <Skeleton className="skeleton__title" />
      <Skeleton className="skeleton__line" />
      <div className="page-skeleton__grid">
        <Skeleton className="skeleton__card" />
        <Skeleton className="skeleton__card" />
        <Skeleton className="skeleton__card" />
      </div>
    </div>
  );
}
