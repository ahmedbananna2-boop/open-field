import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readImageSize } from '../../server/lib/image-size.ts';

const DEMO = path.resolve(import.meta.dirname, '../../server/demo-assets');

function bytes(...parts: Array<string | number[] | Uint8Array>): Uint8Array {
  return Buffer.concat(
    parts.map((part) => {
      if (typeof part === 'string') {
        return Buffer.from(part, 'latin1');
      }
      return Buffer.from(part);
    }),
  );
}

function u16le(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function u24le(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff];
}

function minimalJpeg(width: number, height: number): Uint8Array {
  const sof0 = [
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    (height >>> 8) & 0xff,
    height & 0xff,
    (width >>> 8) & 0xff,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
  ];
  // SOI, APP0 (length 0x00010, JFIF), SOF0, SOS, EOI.
  const app0 = [
    0xff,
    0xe0,
    0x00,
    0x10,
    ...Array.from(Buffer.from('JFIF\0', 'latin1')),
    0x01,
    0x01,
    0x00,
    0x00,
    0x01,
    0x00,
    0x01,
    0x00,
    0x00,
  ];
  const sos = [0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00];
  const scan = [0x12, 0x34, 0xff, 0x00, 0x56];
  const eoi = [0xff, 0xd9];
  return bytes([0xff, 0xd8], app0, sof0, sos, scan, eoi);
}

function minimalGif(width: number, height: number): Uint8Array {
  return bytes('GIF89a', u16le(width), u16le(height), [0x00, 0x00, 0x00, 0x3b]);
}

function vp8x(width: number, height: number): Uint8Array {
  return bytes(
    'RIFF',
    [0x00, 0x00, 0x00, 0x00],
    'WEBP',
    'VP8X',
    [0x0a, 0x00, 0x00, 0x00],
    [0x00, 0x00, 0x00, 0x00],
    u24le(width - 1),
    u24le(height - 1),
  );
}

function vp8Lossy(width: number, height: number): Uint8Array {
  return bytes(
    'RIFF',
    [0x00, 0x00, 0x00, 0x00],
    'WEBP',
    'VP8 ',
    [0x00, 0x00, 0x00, 0x00],
    [0x00, 0x00, 0x00],
    [0x9d, 0x01, 0x2a],
    u16le(width & 0x3fff),
    u16le(height & 0x3fff),
  );
}

test('demo PNGs report their exact dimensions', () => {
  const expected: Array<[string, number, number]> = [
    ['horizon-dawn.png', 1280, 720],
    ['field-portrait.png', 768, 1024],
    ['sun-square.png', 1024, 1024],
  ];
  for (const [file, width, height] of expected) {
    assert.deepEqual(readImageSize(readFileSync(path.join(DEMO, file)), 'image/png'), { width, height }, file);
  }
});

test('hand-built JPEG SOF0, GIF, and WebP headers parse', () => {
  assert.deepEqual(readImageSize(minimalJpeg(640, 480), 'image/jpeg'), { width: 640, height: 480 });
  assert.deepEqual(readImageSize(minimalJpeg(1920, 1080), 'image/jpeg'), { width: 1920, height: 1080 });
  assert.deepEqual(readImageSize(minimalGif(32, 24), 'image/gif'), { width: 32, height: 24 });
  assert.deepEqual(readImageSize(vp8x(300, 200), 'image/webp'), { width: 300, height: 200 });
  assert.deepEqual(readImageSize(vp8Lossy(320, 240), 'image/webp'), { width: 320, height: 240 });
});

test('garbage, truncated, and mismatched inputs return null without throwing', () => {
  const png = readFileSync(path.join(DEMO, 'horizon-dawn.png'));
  const truncatedPng = png.subarray(0, 20);
  const jpeg = minimalJpeg(640, 480);
  const cases: Array<[string, Uint8Array, string]> = [
    ['empty', new Uint8Array(0), 'image/png'],
    ['garbage', Buffer.from('not an image at all'), 'image/png'],
    ['truncated png', truncatedPng, 'image/png'],
    ['truncated jpeg', jpeg.subarray(0, 12), 'image/jpeg'],
    ['truncated gif', minimalGif(32, 24).subarray(0, 8), 'image/gif'],
    ['truncated webp', vp8x(300, 200).subarray(0, 24), 'image/webp'],
    ['wrong mime', png, 'image/jpeg'],
    ['video mime', Buffer.from('whatever'), 'video/mp4'],
  ];
  for (const [label, input, mime] of cases) {
    assert.equal(readImageSize(input, mime), null, label);
  }
});
