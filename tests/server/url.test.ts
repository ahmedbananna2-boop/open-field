import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLoopbackHost, isPrivateHost, normalizeBaseUrl } from '../../server/lib/url.ts';

test('normalizeBaseUrl accepts http/https and trims trailing slashes', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:1234/v1/', 'openai'), 'http://127.0.0.1:1234/v1');
  assert.equal(normalizeBaseUrl('  https://api.example.com/v1///  ', 'openrouter'), 'https://api.example.com/v1');
  assert.equal(normalizeBaseUrl('http://LOCALHOST:8080/', 'openai'), 'http://localhost:8080');
  assert.equal(normalizeBaseUrl('https://api.example.com', 'openai'), 'https://api.example.com');
});

test('normalizeBaseUrl rejects non-http schemes, credentials, query, hash, and whitespace', () => {
  const bad = [
    'ftp://example.com/v1',
    'file:///etc/passwd',
    'http://user:pass@example.com/v1',
    'http://user@example.com/v1',
    'https://example.com/v1?x=1',
    'https://example.com/v1#frag',
    'https://example.com/v1 /more',
    'https://example.com/v1\u0000',
    'https://example.com/v1\r\nX-Injected: 1',
    '',
    '   ',
    'not a url',
  ];
  for (const raw of bad) {
    assert.throws(() => normalizeBaseUrl(raw, 'openai'), /Base URL|URL is required/, raw);
  }
});

test('normalizeBaseUrl accepts demo://local only for the demo adapter', () => {
  assert.equal(normalizeBaseUrl('demo://local', 'demo'), 'demo://local');
  assert.equal(normalizeBaseUrl('demo://local/', 'demo'), 'demo://local');
  assert.equal(normalizeBaseUrl('', 'demo'), 'demo://local');
  assert.equal(normalizeBaseUrl('  ', 'demo'), 'demo://local');
  assert.throws(() => normalizeBaseUrl('http://localhost:1234', 'demo'), /demo:\/\/local/);
  assert.throws(() => normalizeBaseUrl('demo://local', 'openai'), /http:\/\/ or https:\/\//);
  assert.throws(() => normalizeBaseUrl('demo://local', 'openrouter'), /http:\/\/ or https:\/\//);
});

test('isLoopbackHost recognizes exactly 127.0.0.1, localhost, and ::1', () => {
  for (const host of ['127.0.0.1', 'localhost', 'LOCALHOST', '[::1]', '::1', '127.0.0.1.', 'localhost.']) {
    assert.equal(isLoopbackHost(host), true, host);
  }
  for (const host of ['127.0.0.2', 'localhost.evil.example', '0.0.0.0', '[::]', '10.0.0.1', 'example.com', '']) {
    assert.equal(isLoopbackHost(host), false, host);
  }
});

test('isPrivateHost flags private, loopback, link-local, reserved, and local names', () => {
  const privateHosts = [
    '127.0.0.1',
    '127.5.6.7',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.10',
    '169.254.1.1',
    '0.0.0.0',
    '100.64.0.1',
    '224.0.0.1',
    '255.255.255.255',
    'localhost',
    'foo.localhost',
    'printer.local',
    '::1',
    '[::1]',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '[::ffff:192.168.1.1]',
    '::ffff:7f00:1',
  ];
  for (const host of privateHosts) {
    assert.equal(isPrivateHost(host), true, host);
  }
});

test('isPrivateHost allows public addresses and ordinary hostnames', () => {
  for (const host of [
    '8.8.8.8',
    '1.1.1.1',
    '172.32.0.1',
    '100.63.0.1',
    '11.0.0.1',
    '192.169.0.1',
    'example.com',
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8',
    'not-an-ip',
    '',
  ]) {
    assert.equal(isPrivateHost(host), false, host);
  }
});
