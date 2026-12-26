import { AlertTriangle, RotateCcw } from 'lucide-react';
import { ApiClientError } from '../api/client.ts';
import { Button } from './Button.tsx';

export interface ErrorStateProps {
  title?: string;
  message?: string;
  error?: unknown;
  onRetry?: () => void;
  retryLabel?: string;
  compact?: boolean;
  className?: string;
}

function resolveMessage(message: string | undefined, error: unknown): string {
  if (message) {
    return message;
  }
  if (error instanceof ApiClientError) {
    return error.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Something went wrong. Please try again.';
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  error,
  onRetry,
  retryLabel = 'Try again',
  compact = false,
  className = '',
}: ErrorStateProps) {
  const classes = ['error-state', compact ? 'error-state--compact' : '', className]
    .filter(Boolean)
    .join(' ');
  const isNetwork =
    (error instanceof ApiClientError && error.status === 0) ||
    (message ?? '').includes("Can't reach the Open Field server");
  return (
    <div className={classes} role="alert">
      <div className="error-state__icon" aria-hidden="true">
        <AlertTriangle size={20} />
      </div>
      <div className="error-state__copy">
        <h3 className="error-state__title">{isNetwork ? 'Open Field server unreachable' : title}</h3>
        <p className="error-state__message">{resolveMessage(message, error)}</p>
      </div>
      {onRetry ? (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <RotateCcw size={15} aria-hidden="true" />
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
