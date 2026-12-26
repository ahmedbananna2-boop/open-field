import type { AssetKind } from '../../shared/types.ts';

export interface SniffedMime {
  mime: string;
  kind: AssetKind;
  ext: string;
}

function matchesAt(bytes: Uint8Array, offset: number, pattern: readonly number[]): boolean {
  if (offset < 0 || offset + pattern.length > bytes.length) {
    return false;
  }
  for (let index = 0; index < pattern.length; index += 1) {
    if (bytes[offset + index] !== pattern[index]) {
      return false;
    }
  }
  return true;
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) {
    return false;
  }
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) {
      return false;
    }
  }
  return true;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let index = 0; index < length; index += 1) {
    const code = bytes[offset + index];
    if (code === undefined) {
      return '';
    }
    out += String.fromCharCode(code);
  }
  return out;
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const WEBP_CHUNKS = ['VP8 ', 'VP8L', 'VP8X'] as const;
const MP4_BRANDS = [
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'M4P ',
  'dash',
  'msnv',
  'MSNV',
  'f4v ',
  '3gp4',
  '3gp5',
  '3gp6',
] as const;

/**
 * Sniff a media MIME type from magic bytes only. Content-Type headers and file
 * names are ignored. SVG, HTML, PDF, archives, truncated headers, and empty
 * input are all rejected (`null`).
 */
export function sniffMime(bytes: Uint8Array): SniffedMime | null {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return null;
  }
  const length = bytes.length;

  if (matchesAt(bytes, 0, PNG_SIGNATURE)) {
    return { mime: 'image/png', kind: 'image', ext: 'png' };
  }

  if (
    length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes[3] !== 0x00 &&
    bytes[3] !== 0xff
  ) {
    return { mime: 'image/jpeg', kind: 'image', ext: 'jpg' };
  }

  if (length >= 6 && (asciiAt(bytes, 0, 'GIF87a') || asciiAt(bytes, 0, 'GIF89a'))) {
    return { mime: 'image/gif', kind: 'image', ext: 'gif' };
  }

  if (
    length >= 20 &&
    asciiAt(bytes, 0, 'RIFF') &&
    asciiAt(bytes, 8, 'WEBP') &&
    WEBP_CHUNKS.some((chunk) => asciiAt(bytes, 12, chunk))
  ) {
    return { mime: 'image/webp', kind: 'image', ext: 'webp' };
  }

  if (length >= 12 && asciiAt(bytes, 4, 'ftyp') && u32be(bytes, 0) >= 12) {
    const brand = ascii(bytes, 8, 4);
    if (brand === 'qt  ') {
      return { mime: 'video/quicktime', kind: 'video', ext: 'mov' };
    }
    if (brand === 'M4A ') {
      return { mime: 'audio/mp4', kind: 'audio', ext: 'm4a' };
    }
    if ((MP4_BRANDS as readonly string[]).includes(brand)) {
      return { mime: 'video/mp4', kind: 'video', ext: 'mp4' };
    }
    return null;
  }

  if (length >= 8 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const scanLimit = Math.min(length, 64);
    for (let offset = 4; offset + 4 <= scanLimit; offset += 1) {
      if (asciiAt(bytes, offset, 'webm')) {
        return { mime: 'video/webm', kind: 'video', ext: 'webm' };
      }
    }
    return null;
  }

  if (length >= 10 && asciiAt(bytes, 0, 'ID3')) {
    const major = bytes[3] ?? 0xff;
    const revision = bytes[4] ?? 0xff;
    const sizeOk = [5, 6, 7, 8, 9].every((index) => ((bytes[index] ?? 0x80) & 0x80) === 0);
    if (major >= 2 && major <= 4 && revision < 0xff && sizeOk) {
      return { mime: 'audio/mpeg', kind: 'audio', ext: 'mp3' };
    }
    return null;
  }

  if (
    length >= 4 &&
    bytes[0] === 0xff &&
    (bytes[1]! & 0xe0) === 0xe0 &&
    (bytes[1]! & 0x18) !== 0x08 &&
    (bytes[1]! & 0x06) !== 0x00 &&
    (bytes[2]! & 0xf0) !== 0xf0 &&
    (bytes[2]! & 0x0c) !== 0x0c
  ) {
    return { mime: 'audio/mpeg', kind: 'audio', ext: 'mp3' };
  }

  if (length >= 12 && asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WAVE')) {
    return { mime: 'audio/wav', kind: 'audio', ext: 'wav' };
  }

  if (length >= 5 && asciiAt(bytes, 0, 'OggS') && bytes[4] === 0) {
    return { mime: 'audio/ogg', kind: 'audio', ext: 'ogg' };
  }

  if (length >= 8 && asciiAt(bytes, 0, 'fLaC')) {
    return { mime: 'audio/flac', kind: 'audio', ext: 'flac' };
  }

  return null;
}
