import type { ReactNode } from 'react';

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent';

export interface StatusChipProps {
  children: ReactNode;
  tone?: StatusTone;
  dot?: boolean;
  className?: string;
  title?: string;
}

export function StatusChip({
  children,
  tone = 'neutral',
  dot = false,
  className = '',
  title,
}: StatusChipProps) {
  const classes = ['status-chip', `status-chip--${tone}`, className].filter(Boolean).join(' ');
  return (
    <span className={classes} title={title}>
      {dot ? <span className="status-chip__dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
