import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ASSETS_DIR = path.resolve(import.meta.dirname, '../../server/demo-assets');

interface DemoManifest {
  images: Array<{
    file: string;
    width: number;
    height: number;
    aspectRatio: string;
    name: string;
  }>;
  videos: Array<{ file: string; mime: string; sourceUrl: string; license: string }>;
}

function readManifest(): DemoManifest {
  return JSON.parse(readFileSync(path.join(ASSETS_DIR, 'manifest.json'), 'utf8')) as DemoManifest;
}

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  assert.deepEqual(
    [...bytes.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'expected PNG signature',
  );
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test('demo manifest lists three PNGs that exist with matching signatures and dimensions', () => {
  const manifest = readManifest();
  assert.equal(manifest.images.length, 3);
  const seenAspects = new Set<string>();
  let totalBytes = 0;
  for (const image of manifest.images) {
    seenAspects.add(image.aspectRatio);
    const filePath = path.join(ASSETS_DIR, image.file);
    const bytes = readFileSync(filePath);
    totalBytes += statSync(filePath).size;
    const dimensions = pngDimensions(bytes);
    assert.equal(dimensions.width, image.width, `${image.file} width`);
    assert.equal(dimensions.height, image.height, `${image.file} height`);
    assert.ok(image.name.trim().length > 0, `${image.file} name`);
    assert.ok(image.aspectRatio.trim().length > 0, `${image.file} aspect ratio`);
  }
  assert.deepEqual([...seenAspects].sort(), ['16:9', '1:1', '3:4']);
  assert.ok(totalBytes < 600 * 1024, `PNG total ${totalBytes} should be under 600 KB`);
});

test('demo manifest clips exist with MP4 and WebM magic bytes and stay under 3 MB each', () => {
  const manifest = readManifest();
  assert.equal(manifest.videos.length, 2);
  const mimes = new Set<string>();
  for (const clip of manifest.videos) {
    mimes.add(clip.mime);
    const filePath = path.join(ASSETS_DIR, clip.file);
    const bytes = readFileSync(filePath);
    assert.ok(bytes.length > 0);
    assert.ok(bytes.length < 3 * 1024 * 1024, `${clip.file} should be under 3 MB`);
    assert.equal(clip.license, 'CC0');
    assert.match(clip.sourceUrl, /^https:\/\//);
    if (clip.mime === 'video/mp4') {
      assert.equal(bytes.subarray(4, 8).toString('ascii'), 'ftyp', `${clip.file} ftyp box`);
    } else if (clip.mime === 'video/webm') {
      assert.deepEqual(
        [...bytes.subarray(0, 4)],
        [0x1a, 0x45, 0xdf, 0xa3],
        `${clip.file} EBML magic`,
      );
    } else {
      assert.fail(`unexpected video mime ${clip.mime}`);
    }
  }
  assert.deepEqual([...mimes].sort(), ['video/mp4', 'video/webm']);
});

test('demo SOURCES.md credits the source and CC0 license for each clip', () => {
  const manifest = readManifest();
  const sources = readFileSync(path.join(ASSETS_DIR, 'SOURCES.md'), 'utf8');
  assert.match(sources, /CC0/i);
  for (const clip of manifest.videos) {
    assert.ok(sources.includes(clip.sourceUrl), `SOURCES.md should include ${clip.sourceUrl}`);
  }
  assert.ok(
    /https:\/\/interactive-examples\.mdn\.mozilla\.net\/media\/cc0-videos\/flower\.mp4/.test(
      sources,
    ),
  );
  assert.ok(
    /https:\/\/interactive-examples\.mdn\.mozilla\.net\/media\/cc0-videos\/flower\.webm/.test(
      sources,
    ),
  );
});
