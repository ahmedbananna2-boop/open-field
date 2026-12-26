import type { AdapterKind, CostEstimate } from '../../shared/types.ts';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Format a USD amount as `$x.xx`; missing/non-finite values become "Unknown". */
export function formatUsd(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) {
    return 'Unknown';
  }
  const negative = value < 0;
  const rounded = Math.round((Math.abs(value) + Number.EPSILON) * 100) / 100;
  const sign = negative && rounded !== 0 ? '-' : '';
  return `${sign}$${rounded.toFixed(2)}`;
}

/**
 * Human cost label. Local and Demo work never shows a dollar amount; a numeric
 * actual cost wins over an estimate; estimates are prefixed with `~`.
 */
export function costLabel(
  estimate: number | CostEstimate | null | undefined,
  actual: number | null | undefined,
  adapter?: AdapterKind | string | null,
): string {
  if (adapter === 'demo') {
    return 'Demo';
  }
  const estimateObject = typeof estimate === 'object' && estimate !== null ? estimate : null;
  if (adapter === 'local' || estimateObject?.basis === 'local') {
    return 'Local';
  }
  if (isFiniteNumber(actual)) {
    return formatUsd(actual);
  }
  if (isFiniteNumber(estimate)) {
    return `~${formatUsd(estimate)}`;
  }
  if (estimateObject && estimateObject.basis === 'estimate' && isFiniteNumber(estimateObject.usd)) {
    return `~${formatUsd(estimateObject.usd)}`;
  }
  return 'Unknown';
}

/** Format a byte count using binary units (1024-based). */
export function formatBytes(bytes: number | null | undefined): string {
  if (!isFiniteNumber(bytes) || bytes < 0) {
    return 'Unknown';
  }
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) {
    return `${Math.round(value)} B`;
  }
  const rounded = Number(value.toFixed(1));
  return `${rounded} ${BYTE_UNITS[unit]}`;
}

/** Format a duration in seconds as `mm:ss` or `h:mm:ss`. */
export function formatDuration(seconds: number | null | undefined): string {
  if (!isFiniteNumber(seconds) || seconds < 0) {
    return 'Unknown';
  }
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(secs)}`;
  }
  return `${pad(minutes)}:${pad(secs)}`;
}

/** Format an ISO timestamp for display; invalid input becomes "Unknown". */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown';
  }
  try {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 16);
  }
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Format an ISO timestamp relative to `now` (defaults to the current time). */
export function formatRelativeTime(iso: string, now: number | Date = Date.now()): string {
  const then = Date.parse(iso);
  const nowMs = now instanceof Date ? now.getTime() : now;
  if (Number.isNaN(then) || !Number.isFinite(nowMs)) {
    return 'Unknown';
  }
  const diff = nowMs - then;
  if (diff < 0) {
    return diff > -MINUTE_MS ? 'just now' : formatDateTime(iso);
  }
  if (diff < MINUTE_MS) {
    return 'just now';
  }
  if (diff < HOUR_MS) {
    return `${Math.floor(diff / MINUTE_MS)}m ago`;
  }
  if (diff < DAY_MS) {
    return `${Math.floor(diff / HOUR_MS)}h ago`;
  }
  if (diff < 7 * DAY_MS) {
    return `${Math.floor(diff / DAY_MS)}d ago`;
  }
  return formatDateTime(iso);
}

/** Normalize aspect-ratio strings like `16:9` or `16x9`. */
export function formatAspect(value: string | null | undefined): string {
  if (typeof value !== 'string') {
    return 'Unknown';
  }
  const normalized = value.trim().replace(/[xX×]/g, ':');
  const match = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(normalized);
  if (!match) {
    return 'Unknown';
  }
  return `${match[1]}:${match[2]}`;
}

/** Group an integer count with locale separators. */
export function formatCount(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) {
    return '0';
  }
  try {
    return Math.trunc(value).toLocaleString('en-US');
  } catch {
    return String(Math.trunc(value));
  }
}
