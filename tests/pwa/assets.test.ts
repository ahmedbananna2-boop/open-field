import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();

function read(rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8');
}

test('public/manifest.webmanifest matches the spec object', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  assert.deepEqual(manifest, {
    name: 'Open Field',
    short_name: 'Open Field',
    description: 'A local-first studio for images and video with your own models.',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#0B0E0B',
    theme_color: '#0B0E0B',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  });
});

test('public/offline.html has the exact heading, body, and Retry button', () => {
  const html = read('public/offline.html');
  assert.ok(html.includes("Open Field server isn't running"));
  assert.ok(html.includes("Start the Open Field server on this device, or reconnect to it, then try again. Your Library lives on the server, so it isn't available offline."));
  assert.ok(html.includes('<button onclick="location.reload()">Retry</button>'));
});

test('public/favicon.svg is valid SVG', () => {
  const svg = read('public/favicon.svg');
  assert.ok(svg.startsWith('<?xml'));
  assert.ok(svg.includes('<svg'));
});

test('icons have PNG signature and correct dimensions', () => {
  const expected: Record<string, [number, number]> = {
    'public/icons/icon-192.png': [192, 192],
    'public/icons/icon-512.png': [512, 512],
    'public/icons/icon-maskable-512.png': [512, 512],
    'public/icons/apple-touch-icon.png': [180, 180],
  };
  for (const rel of Object.keys(expected)) {
    const buf = readFileSync(path.join(root, rel));
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${rel} is not a PNG`);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    assert.deepEqual([width, height], expected[rel], `${rel} dimensions`);
  }
});

test('scripts/lib/png.ts exports an encodePng helper', async () => {
  const png = await import('../../scripts/lib/png.ts');
  assert.equal(typeof (png as Record<string, unknown>).encodePng, 'function');
});
