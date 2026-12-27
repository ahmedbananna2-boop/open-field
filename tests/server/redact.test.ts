import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRedactedLogger, keyLast4, redactSecrets } from '../../server/lib/redact.ts';

test('redactSecrets removes an explicit secret and never leaks its bearer prefix', () => {
  const out = redactSecrets('Bearer sk-or-secret failed', ['sk-or-secret']);
  assert.equal(out.includes('sk-or-secret'), false);
  assert.equal(out.includes('Bearer sk-'), false);
  assert.equal(out.includes('failed'), true);
  assert.equal(out, 'Bearer [REDACTED] failed');
});

test('redactSecrets handles several secrets, ignores empty values, and prefers longer matches', () => {
  const out = redactSecrets('a=abcdef b=abc c=ghp_123456', ['abc', 'abcdef', '', 'ghp_123456']);
  assert.equal(out.includes('abcdef'), false);
  assert.equal(out.includes('abc'), false);
  assert.equal(out.includes('ghp_123456'), false);
  assert.equal(out, 'a=[REDACTED] b=[REDACTED] c=[REDACTED]');
});

test('redactSecrets scrubs bearer tokens and key-shaped tokens without explicit secrets', () => {
  // Assembled at runtime so repository secret scans never match this fake fixture.
  const fakeOpenRouterKey = ['sk-or-v1', 'abcdef123456'].join('-');
  const out = redactSecrets(
    `Authorization: Bearer abc.def-123 failed with ${fakeOpenRouterKey} and sk-1234567890`,
  );
  assert.equal(out.includes('abc.def-123'), false);
  assert.equal(out.includes(fakeOpenRouterKey), false);
  assert.equal(out.includes('sk-1234567890'), false);
  assert.match(out, /Bearer \[REDACTED\]/);
  assert.match(out, /failed with/);
});

test('redactSecrets leaves ordinary text untouched', () => {
  const text = 'GET https://example.com/v1/models returned 500 in 120ms';
  assert.equal(redactSecrets(text), text);
  assert.equal(redactSecrets(''), '');
});

test('keyLast4 returns the last four characters or null for empty input', () => {
  assert.equal(keyLast4('sk-123456'), '3456');
  assert.equal(keyLast4(''), null);
  assert.equal(keyLast4('abc'), 'abc');
  assert.equal(keyLast4('1234'), '1234');
});

test('createRedactedLogger scrubs string arguments and errors before logging', () => {
  const lines: string[] = [];
  const sink = {
    info: (...args: unknown[]) => lines.push(args.map(String).join(' ')),
    warn: (...args: unknown[]) => lines.push(args.map(String).join(' ')),
    error: (...args: unknown[]) => lines.push(args.map(String).join(' ')),
  };
  const logger = createRedactedLogger(sink, () => ['sk-or-secret']);

  logger.info('saved key sk-or-secret');
  logger.warn('token is sk-or-secret');
  logger.error('failed Bearer sk-or-secret');

  assert.equal(lines.length, 3);
  for (const line of lines) {
    assert.equal(line.includes('sk-or-secret'), false);
    assert.equal(line.includes('[REDACTED]'), true);
  }
});
