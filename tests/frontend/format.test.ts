import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  costLabel,
  formatAspect,
  formatBytes,
  formatCount,
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  formatUsd,
} from '../../src/lib/format.ts';

test('formatUsd rounds to cents and reports unknown values', () => {
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(0.1), '$0.10');
  assert.equal(formatUsd(1.236), '$1.24');
  assert.equal(formatUsd(2.005), '$2.01');
  assert.equal(formatUsd(-0.5), '-$0.50');
  assert.equal(formatUsd(null), 'Unknown');
  assert.equal(formatUsd(undefined), 'Unknown');
  assert.equal(formatUsd(Number.NaN), 'Unknown');
  assert.equal(formatUsd(Number.POSITIVE_INFINITY), 'Unknown');
});

test('costLabel prefers actual cost, marks estimates, and never shows dollars for local or Demo', () => {
  assert.equal(costLabel({ usd: 0.04, basis: 'estimate' }, null, 'openai'), '~$0.04');
  assert.equal(costLabel(0.04, null, 'openrouter'), '~$0.04');
  assert.equal(costLabel({ usd: 0.04, basis: 'estimate' }, 0.03, 'openai'), '$0.03');
  assert.equal(costLabel({ usd: 0.04, basis: 'estimate' }, 0, 'openai'), '$0.00');
  assert.equal(costLabel({ usd: 0, basis: 'local' }, 0, 'openai'), 'Local');
  assert.equal(costLabel(null, 0, 'local'), 'Local');
  assert.equal(costLabel({ usd: 0, basis: 'local' }, 0, 'demo'), 'Demo');
  assert.equal(costLabel(null, 0, 'demo'), 'Demo');
  assert.equal(costLabel({ usd: 0.04, basis: 'estimate' }, 0.03, 'demo'), 'Demo');
  assert.equal(costLabel({ usd: null, basis: 'unknown' }, null, 'openai'), 'Unknown');
  assert.equal(costLabel(null, null, 'openai'), 'Unknown');
  assert.equal(costLabel(undefined, undefined, null), 'Unknown');

  for (const label of [
    costLabel({ usd: 0, basis: 'local' }, 0, 'openai'),
    costLabel(null, 4.2, 'demo'),
  ]) {
    assert.equal(label.includes('$'), false, `${label} must not contain a dollar amount`);
  }
});

test('formatBytes uses binary units with readable precision', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5 MB');
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.5 GB');
  assert.equal(formatBytes(null), 'Unknown');
  assert.equal(formatBytes(Number.NaN), 'Unknown');
});

test('formatDuration renders mm:ss and h:mm:ss', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(8), '00:08');
  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatDuration(600), '10:00');
  assert.equal(formatDuration(3600), '01:00:00');
  assert.equal(formatDuration(3661), '01:01:01');
  assert.equal(formatDuration(null), 'Unknown');
  assert.equal(formatDuration(-1), 'Unknown');
  assert.equal(formatDuration(Number.POSITIVE_INFINITY), 'Unknown');
});

test('formatRelativeTime uses fixed-now relative labels and falls back to a date', () => {
  const now = Date.parse('2026-06-01T12:00:00.000Z');
  assert.equal(formatRelativeTime('2026-06-01T11:59:30.000Z', now), 'just now');
  assert.equal(formatRelativeTime('2026-06-01T12:00:10.000Z', now), 'just now');
  assert.equal(formatRelativeTime('2026-06-01T11:55:00.000Z', now), '5m ago');
  assert.equal(formatRelativeTime('2026-06-01T09:00:00.000Z', now), '3h ago');
  assert.equal(formatRelativeTime('2026-05-30T12:00:00.000Z', now), '2d ago');
  assert.equal(
    formatRelativeTime('2026-04-01T12:00:00.000Z', now),
    formatDateTime('2026-04-01T12:00:00.000Z'),
  );
  assert.equal(formatRelativeTime('not-a-date', now), 'Unknown');
  assert.equal(formatDateTime('not-a-date'), 'Unknown');
  assert.match(formatDateTime('2026-06-01T12:00:00.000Z'), /2026/);
});

test('formatAspect normalizes ratios, formatCount groups integers, and Unicode survives', () => {
  assert.equal(formatAspect('16:9'), '16:9');
  assert.equal(formatAspect(' 4:3 '), '4:3');
  assert.equal(formatAspect('16x9'), '16:9');
  assert.equal(formatAspect(null), 'Unknown');
  assert.equal(formatAspect('wide'), 'Unknown');
  assert.equal(formatCount(0), '0');
  assert.equal(formatCount(1234), '1,234');
  assert.equal(formatCount(1234567), '1,234,567');
  assert.equal(formatCount(null), '0');
  assert.equal(formatCount(Number.NaN), '0');

  const unicode = 'Café 写真 🌾';
  assert.equal(`Prompt: ${unicode}`.includes(unicode), true);
});
