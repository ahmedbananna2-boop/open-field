import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

type RGB = [number, number, number];

const ASSETS_DIR = path.resolve(import.meta.dirname, '../server/demo-assets');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const VIDEO_SOURCES = [
  {
    file: 'flower.mp4',
    mime: 'video/mp4',
    sourceUrl: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
    license: 'CC0',
  },
  {
    file: 'flower.webm',
    mime: 'video/webm',
    sourceUrl: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.webm',
    license: 'CC0',
  },
] as const;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function paethPredictor(left: number, up: number, upperLeft: number): number {
  const estimate = left + up - upperLeft;
  const distanceLeft = Math.abs(estimate - left);
  const distanceUp = Math.abs(estimate - up);
  const distanceUpperLeft = Math.abs(estimate - upperLeft);
  if (distanceLeft <= distanceUp && distanceLeft <= distanceUpperLeft) return left;
  if (distanceUp <= distanceUpperLeft) return up;
  return upperLeft;
}

function filterRow(
  type: number,
  row: Buffer,
  previous: Buffer | null,
  output: Buffer,
): void {
  const bpp = 3;
  for (let index = 0; index < row.length; index += 1) {
    const left = index >= bpp ? row[index - bpp]! : 0;
    const up = previous ? previous[index]! : 0;
    const upperLeft = previous && index >= bpp ? previous[index - bpp]! : 0;
    let predictor = 0;
    if (type === 1) predictor = left;
    else if (type === 2) predictor = up;
    else if (type === 3) predictor = Math.floor((left + up) / 2);
    else if (type === 4) predictor = paethPredictor(left, up, upperLeft);
    output[index] = (row[index]! - predictor) & 0xff;
  }
}

function encodePng(width: number, height: number, pixel: (x: number, y: number) => RGB): Buffer {
  const rowBytes = width * 3;
  const stride = rowBytes + 1;
  const raw = Buffer.alloc(stride * height);
  let previous: Buffer | null = null;
  const candidates: Buffer[] = [0, 1, 2, 3, 4].map(() => Buffer.alloc(rowBytes));
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(rowBytes);
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      const offset = x * 3;
      row[offset] = clampByte(Math.round(r / 6) * 6);
      row[offset + 1] = clampByte(Math.round(g / 6) * 6);
      row[offset + 2] = clampByte(Math.round(b / 6) * 6);
    }
    let bestType = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let type = 0; type <= 4; type += 1) {
      const candidate = candidates[type]!;
      filterRow(type, row, previous, candidate);
      let score = 0;
      for (let index = 0; index < rowBytes; index += 1) {
        const value = candidate[index]!;
        score += value < 128 ? value : 256 - value;
      }
      if (score < bestScore) {
        bestScore = score;
        bestType = type;
      }
    }
    const rowStart = y * stride;
    raw[rowStart] = bestType;
    candidates[bestType]!.copy(raw, rowStart + 1);
    previous = row;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clampByte(value: number): number {
  if (value < 0) return 0;
  if (value > 255) return 255;
  return Math.round(value);
}

function mixChannel(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixColor(a: RGB, b: RGB, t: number): RGB {
  return [mixChannel(a[0], b[0], t), mixChannel(a[1], b[1], t), mixChannel(a[2], b[2], t)];
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const GRAIN_TILE = 16;
const grainTile = (() => {
  const values = new Float64Array(GRAIN_TILE * GRAIN_TILE);
  let state = 0x9e3779b9;
  for (let index = 0; index < values.length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    values[index] = ((state >>> 8) & 0xff) / 127.5 - 1;
  }
  return values;
})();

function grain(x: number, y: number, shift: number): number {
  const gx = ((x >> 2) + shift * 3) % GRAIN_TILE;
  const gy = ((y >> 2) + shift * 5) % GRAIN_TILE;
  return grainTile[gy * GRAIN_TILE + gx]!;
}

function renderHorizonDawn(x: number, y: number, width: number, height: number): RGB {
  const horizon = height * 0.6;
  if (y < horizon) {
    const t = y / horizon;
    let sky = mixColor([22, 34, 72], [250, 150, 92], Math.pow(t, 1.6));
    const sunX = width * 0.63;
    const sunY = horizon - height * 0.055;
    const dx = x - sunX;
    const dy = y - sunY;
    const distance = Math.hypot(dx, dy);
    const glow = Math.exp(-(distance * distance) / (2 * Math.pow(height * 0.17, 2)));
    sky = mixColor(sky, [255, 196, 120], glow * 0.75);
    const sunRadius = height * 0.062;
    if (distance < sunRadius) {
      const edge = smoothstep(sunRadius, sunRadius - 3, distance);
      sky = mixColor(sky, [255, 239, 196], edge);
    }
    const band = Math.sin(x * 0.012 + y * 0.045) * Math.sin(y * 0.07);
    sky = mixColor(sky, [255, 180, 140], Math.max(0, band) * 0.1 * t);
    const noise = grain(x, y, 1) * 4;
    return [sky[0] + noise, sky[1] + noise, sky[2] + noise];
  }
  const t = (y - horizon) / (height - horizon);
  let field = mixColor([74, 92, 52], [17, 29, 22], Math.pow(t, 0.8));
  const grass =
    (Math.sin(y * 0.45 + Math.sin(x * 0.03) * 2) * 0.5 + 0.5) * (0.4 + t * 0.6);
  field = mixColor(field, [120, 140, 72], grass * 0.16 * (1 - t));
  const reflectX = (x - width * 0.63) / (width * 0.35);
  const reflect =
    Math.exp(-(reflectX * reflectX) * 2.2) * (0.25 + 0.35 * Math.sin(y * 0.08 + x * 0.01));
  field = mixColor(field, [224, 154, 92], Math.max(0, reflect) * 0.18 * (1 - t));
  const noise = grain(x, y, 2) * 5;
  return [field[0] + noise, field[1] + noise, field[2] + noise];
}

function renderFieldPortrait(x: number, y: number, width: number, height: number): RGB {
  const horizon = height * 0.44;
  if (y < horizon) {
    const t = y / horizon;
    let sky = mixColor([30, 72, 98], [247, 182, 120], Math.pow(t, 1.4));
    const sunX = width * 0.32;
    const sunY = height * 0.22;
    const dx = x - sunX;
    const dy = y - sunY;
    const distance = Math.hypot(dx, dy);
    const glow = Math.exp(-(distance * distance) / (2 * Math.pow(width * 0.26, 2)));
    sky = mixColor(sky, [255, 206, 140], glow * 0.6);
    const sunRadius = width * 0.085;
    if (distance < sunRadius) {
      sky = mixColor(sky, [255, 236, 190], smoothstep(sunRadius, sunRadius - 4, distance));
    }
    const cloud =
      Math.sin(x * 0.018 + y * 0.06) * Math.sin(y * 0.055 + x * 0.004) +
      0.4 * Math.sin(x * 0.007 - y * 0.09);
    sky = mixColor(sky, [255, 224, 202], Math.max(0, cloud) * 0.16 * t);
    const noise = grain(x, y, 3) * 4;
    return [sky[0] + noise, sky[1] + noise, sky[2] + noise];
  }
  const t = (y - horizon) / (height - horizon);
  let field = mixColor([64, 96, 50], [12, 28, 20], Math.pow(t, 0.75));
  const sway = Math.sin(y * 0.014) * 3.2;
  const blade = Math.sin(x * 0.21 + sway);
  field = mixColor(field, [132, 156, 78], Math.max(0, blade) * 0.2 * Math.pow(1 - t, 0.7));
  const flower = Math.sin(x * 0.37 + sway * 2) * Math.sin(x * 0.13 - 1.1);
  if (flower > 0.92 && t > 0.25) {
    field = mixColor(field, [240, 222, 150], (flower - 0.92) * 5 * (1 - t * 0.5));
  }
  const noise = grain(x, y, 4) * 5;
  return [field[0] + noise, field[1] + noise, field[2] + noise];
}

function renderSunSquare(x: number, y: number, width: number, height: number): RGB {
  const cx = width * 0.5;
  const cy = height * 0.5;
  const dx = x - cx;
  const dy = y - cy;
  const distance = Math.hypot(dx, dy);
  const normalized = distance / (width * 0.72);
  let color =
    normalized < 0.45
      ? mixColor([252, 196, 120], [214, 96, 58], normalized / 0.45)
      : mixColor([214, 96, 58], [20, 40, 54], (normalized - 0.45) / 0.55);
  color = mixColor(color, [20, 40, 54], Math.min(1, Math.pow(normalized, 2)) * 0.35);
  const haloRadius = width * 0.27;
  if (distance < haloRadius) {
    const t = distance / haloRadius;
    color = mixColor(color, [255, 238, 188], 0.55 * (1 - t * 0.5));
    if (distance < haloRadius * 0.72) {
      color = mixColor([255, 246, 214], [255, 214, 146], t / 0.72);
    }
  }
  const ring = Math.sin(distance * 0.055) * 0.5 + 0.5;
  color = mixColor(color, [255, 170, 110], ring * 0.08 * Math.exp(-normalized * 2));
  const noise = grain(x, y, 5) * 4;
  return [color[0] + noise, color[1] + noise, color[2] + noise];
}

function writePng(
  file: string,
  width: number,
  height: number,
  pixel: (x: number, y: number) => RGB,
): void {
  const buffer = encodePng(width, height, pixel);
  writeFileSync(path.join(ASSETS_DIR, file), buffer);
  console.log(`wrote ${file} (${width}x${height}, ${Math.round(buffer.length / 1024)} KB)`);
}

async function fetchVideos(): Promise<void> {
  for (const video of VIDEO_SOURCES) {
    const response = await fetch(video.sourceUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch ${video.sourceUrl}: HTTP ${response.status}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    writeFileSync(path.join(ASSETS_DIR, video.file), bytes);
    console.log(`fetched ${video.file} (${Math.round(bytes.length / 1024)} KB)`);
  }
}

export async function makeDemoMedia(options: { fetchVideos?: boolean } = {}): Promise<void> {
  mkdirSync(ASSETS_DIR, { recursive: true });
  const horizon = (x: number, y: number) => renderHorizonDawn(x, y, 1280, 720);
  const portrait = (x: number, y: number) => renderFieldPortrait(x, y, 768, 1024);
  const square = (x: number, y: number) => renderSunSquare(x, y, 1024, 1024);

  writePng('horizon-dawn.png', 1280, 720, horizon);
  writePng('field-portrait.png', 768, 1024, portrait);
  writePng('sun-square.png', 1024, 1024, square);

  const manifest = {
    images: [
      {
        file: 'horizon-dawn.png',
        width: 1280,
        height: 720,
        aspectRatio: '16:9',
        name: 'Horizon Dawn',
      },
      {
        file: 'field-portrait.png',
        width: 768,
        height: 1024,
        aspectRatio: '3:4',
        name: 'Field Portrait',
      },
      {
        file: 'sun-square.png',
        width: 1024,
        height: 1024,
        aspectRatio: '1:1',
        name: 'Sun Square',
      },
    ],
    videos: VIDEO_SOURCES.map((video) => ({ ...video })),
  };
  writeFileSync(
    path.join(ASSETS_DIR, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  console.log('wrote manifest.json');

  if (options.fetchVideos) {
    await fetchVideos();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await makeDemoMedia({ fetchVideos: process.argv.includes('--fetch-videos') });
}
