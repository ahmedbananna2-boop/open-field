import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sniffMime } from '../../server/lib/mime.ts';

function bytes(...parts: Array<string | number[] | Uint8Array>): Uint8Array {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    if (typeof part === 'string') {
      chunks.push(Buffer.from(part, 'latin1'));
    } else {
      chunks.push(Buffer.from(part));
    }
  }
  return Buffer.concat(chunks);
}

function ascii(text: string): Uint8Array {
  return Buffer.from(text, 'latin1');
}

const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], ascii('IHDR'));
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], ascii('JFIF\0\0\x01\x01\0\0\x01\0\x01\0\0'));
const GIF87 = bytes(ascii('GIF87a'), [0x10, 0x00, 0x10, 0x00]);
const GIF89 = bytes(ascii('GIF89a'), [0x10, 0x00, 0x10, 0x00]);

function webp(chunk: string): Uint8Array {
  return bytes(ascii('RIFF'), [0x10, 0x00, 0x00, 0x00], ascii('WEBP'), ascii(chunk), [0, 0, 0, 0]);
}

function ftyp(brand: string): Uint8Array {
  return bytes([0x00, 0x00, 0x00, 0x18], ascii('ftyp'), ascii(brand), [0, 0, 0, 0], ascii('isommp42'));
}

const MP4 = ftyp('isom');
const MP4_AVC = ftyp('mp42');
const MOV = ftyp('qt  ');
const M4A = ftyp('M4A ');
const WEBM = bytes([0x1a, 0x45, 0xdf, 0xa3], [0x93, 0x42, 0x82, 0x84], ascii('webm'), [0x42, 0x87, 0x81, 0x02]);
const EBML_ONLY = bytes([0x1a, 0x45, 0xdf, 0xa3], new Array(40).fill(0));
const MP3_ID3 = bytes(ascii('ID3'), [0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], [0xff, 0xfb, 0x90, 0x64]);
const MP3_FRAME = bytes([0xff, 0xfb, 0x90, 0x64], new Array(32).fill(0));
const WAV = bytes(ascii('RIFF'), [0x24, 0x00, 0x00, 0x00], ascii('WAVE'), ascii('fmt '));
const OGG = bytes(ascii('OggS'), [0x00, 0x02], new Array(20).fill(0));
const FLAC = bytes(ascii('fLaC'), [0x00, 0x00, 0x00, 0x22], new Array(16).fill(0));

test('valid headers map to exact mime, kind, and extension', () => {
  const cases: Array<[Uint8Array, string, string, string]> = [
    [PNG, 'image/png', 'image', 'png'],
    [JPEG, 'image/jpeg', 'image', 'jpg'],
    [GIF87, 'image/gif', 'image', 'gif'],
    [GIF89, 'image/gif', 'image', 'gif'],
    [webp('VP8 '), 'image/webp', 'image', 'webp'],
    [webp('VP8L'), 'image/webp', 'image', 'webp'],
    [webp('VP8X'), 'image/webp', 'image', 'webp'],
    [MP4, 'video/mp4', 'video', 'mp4'],
    [MP4_AVC, 'video/mp4', 'video', 'mp4'],
    [MOV, 'video/quicktime', 'video', 'mov'],
    [WEBM, 'video/webm', 'video', 'webm'],
    [M4A, 'audio/mp4', 'audio', 'm4a'],
    [MP3_ID3, 'audio/mpeg', 'audio', 'mp3'],
    [MP3_FRAME, 'audio/mpeg', 'audio', 'mp3'],
    [WAV, 'audio/wav', 'audio', 'wav'],
    [OGG, 'audio/ogg', 'audio', 'ogg'],
    [FLAC, 'audio/flac', 'audio', 'flac'],
  ];
  for (const [input, mime, kind, ext] of cases) {
    assert.deepEqual(sniffMime(input), { mime, kind, ext }, `${mime}`);
  }
});

test('ftyp brands distinguish MP4, QuickTime, and M4A', () => {
  assert.strictEqual(sniffMime(MP4)?.mime, 'video/mp4');
  assert.strictEqual(sniffMime(MOV)?.mime, 'video/quicktime');
  assert.strictEqual(sniffMime(MOV)?.ext, 'mov');
  assert.strictEqual(sniffMime(M4A)?.mime, 'audio/mp4');
  assert.strictEqual(sniffMime(M4A)?.ext, 'm4a');
  // An unknown major brand is not a recognized media type.
  assert.equal(sniffMime(ftyp('zzzz')), null);
  // ftyp must be the first box.
  const trailing = bytes([0, 0, 0, 0], ascii('free'), ascii('ftypisom'));
  assert.equal(sniffMime(trailing), null);
});

test('WebM requires the EBML header plus a webm identifier in the first 64 bytes', () => {
  assert.equal(sniffMime(WEBM)?.mime, 'video/webm');
  assert.equal(sniffMime(EBML_ONLY), null);
  // A "webm" string far past the first 64 bytes does not count.
  const late = bytes([0x1a, 0x45, 0xdf, 0xa3], new Array(70).fill(0), ascii('webm'));
  assert.equal(sniffMime(late), null);
  // Random EBML with a non-EBML magic is rejected too.
  assert.equal(sniffMime(bytes(ascii('EBML'), ascii('webm'))), null);
});

test('SVG, HTML, PDF, archives, truncated, and empty input are rejected', () => {
  const rejected: Array<[string, Uint8Array]> = [
    ['svg', bytes(ascii('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))],
    ['svg leading whitespace', bytes(ascii('  \n<svg viewBox="0 0 1 1"></svg>'))],
    ['html', bytes(ascii('<!doctype html><html><body>hi</body></html>'))],
    ['html uppercase', bytes(ascii('<HTML><SCRIPT>alert(1)</SCRIPT></HTML>'))],
    ['pdf', bytes(ascii('%PDF-1.7\n%...'))],
    ['zip', bytes([0x50, 0x4b, 0x03, 0x04], [0x14, 0x00, 0x00, 0x00])],
    ['gzip', bytes([0x1f, 0x8b, 0x08, 0x00], [1, 2, 3, 4])],
    ['empty', new Uint8Array(0)],
    ['truncated png signature', bytes([0x89, 0x50, 0x4e, 0x47])],
    ['truncated jpeg', bytes([0xff, 0xd8, 0xff])],
    ['truncated gif', bytes(ascii('GIF89'))],
    ['truncated webp', bytes(ascii('RIFF'), [0, 0, 0, 0], ascii('WEB'))],
    ['webp bad chunk', bytes(ascii('RIFF'), [0, 0, 0, 0], ascii('WEBP'), ascii('NOPE'), [0, 0, 0, 0])],
    ['truncated mp4', bytes([0, 0, 0, 8], ascii('ftyp'))],
    ['truncated mp3', bytes(ascii('ID3'), [0x04, 0x00])],
    ['truncated wav', bytes(ascii('RIFF'), [0, 0, 0, 0], ascii('WAV'))],
    ['truncated ogg', bytes(ascii('Ogg'))],
    ['truncated flac', bytes(ascii('fLa'))],
  ];
  for (const [label, input] of rejected) {
    assert.equal(sniffMime(input), null, label);
  }
});
