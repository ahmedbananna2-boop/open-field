import type { GenerationError, GenerationView } from '../../../shared/types.ts';

export function statusLabel(view: GenerationView): string {
  if (view.status === 'queued' || view.job?.state === 'queued') {
    const position = view.queuePosition ?? 1;
    return `Queued · #${position}`;
  }
  if (view.job?.state === 'polling') {
    return 'Rendering at provider';
  }
  if (view.status === 'running' || view.job?.state === 'submitting') {
    return 'Running';
  }
  if (view.status === 'completed') {
    return 'Completed';
  }
  if (view.status === 'failed') {
    return 'Failed';
  }
  if (view.status === 'cancelled') {
    return 'Cancelled';
  }
  return 'Running';
}

export function canCancel(view: GenerationView): boolean {
  return view.status === 'queued' || view.status === 'running';
}

export function canRetry(view: GenerationView): boolean {
  return view.status === 'failed' || view.status === 'cancelled';
}

const ERROR_HINTS: Record<string, string> = {
  provider_auth: 'Check the API key in Connections.',
  rate_limited: 'Wait and retry.',
  payment_required: 'Check provider credits.',
  ambiguous_submission: 'Check the provider dashboard before retrying.',
  interrupted: 'Check the provider dashboard before retrying.',
  poll_failed: 'Check the provider dashboard before retrying.',
  missing_capability: 'Adjust the settings or model.',
  unsupported_value: 'Adjust the settings or model.',
  connection_failed: 'Check the server URL and network.',
  provider_timeout: 'Check the server URL and network.',
  invalid_provider_response: 'The provider returned unexpected data.',
};

export function errorHint(error: Pick<GenerationError, 'code'> | { code?: string } | null): string {
  if (!error || typeof error.code !== 'string') {
    return '';
  }
  return ERROR_HINTS[error.code] ?? '';
}

export function resultCountLabel(count: number): string {
  if (count === 1) {
    return '1 result';
  }
  return `${count} results`;
}
