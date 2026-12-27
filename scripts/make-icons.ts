import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { encodePng } from './lib/png.ts';

type Rgb = [number, number, number];

const BG: Rgb = [11, 14, 11]; // #0B0E0B
const PAPER: Rgb = [242, 239, 228]; // #F2EFE4
const ACCENT: Rgb = [242, 193, 78]; // #F2C14E
const SAGE: Rgb = [154, 163, 145]; // #9AA391

function mix(base: Rgb, top: Rgb, alpha: number): Rgb {
  return [
    base[0] + (top[0] - base[0]) * alpha,
    base[1] + (top[1] - base[1]) * alpha,
    base[2] + (top[2] - base[2]) * alpha,
  ];
}

function onSegment(
  u: number,
  v: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  halfWidth: number,
): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSquared = dx * dx + dy * dy;
  const t = lenSquared === 0 ? 0 : Math.max(0, Math.min(1, ((u - x1) * dx + (v - y1) * dy) / lenSquared));
  const px = x1 + t * dx;
  const py = y1 + t * dy;
  const du = u - px;
  const dv = v - py;
  return du * du + dv * dv <= halfWidth * halfWidth;
}

// Artwork in a 48x48 design grid that mirrors the BrandMark: crop-mark
// corners, a rising sun-yellow disc over a paper horizon line, and a sage
// field band below it.
function shade(u: number, v: number): Rgb {
  let color = BG;

  if (u >= 11.5 && u <= 36.5 && v >= 33 && v <= 37.5) {
    color = mix(color, SAGE, 0.72);
  }

  const dx = u - 24;
  const dy = v - 30.5;
  if (dx * dx + dy * dy <= 8.5 * 8.5 && v <= 30.5) {
    color = ACCENT;
  }

  if (u >= 10.5 && u <= 37.5 && Math.abs(v - 30.5) <= 0.75) {
    color = mix(color, PAPER, 0.72);
  }

  const cropMarkHalfWidth = 0.9;
  const cropMarks: Array<[number, number, number, number]> = [
    [10, 12.5, 10, 9.5],
    [10, 9.5, 13, 9.5],
    [38, 12.5, 38, 9.5],
    [38, 9.5, 35, 9.5],
    [10, 35.5, 10, 38.5],
    [10, 38.5, 13, 38.5],
    [38, 35.5, 38, 38.5],
    [38, 38.5, 35, 38.5],
  ];
  if (cropMarks.some(([x1, y1, x2, y2]) => onSegment(u, v, x1, y1, x2, y2, cropMarkHalfWidth))) {
    color = ACCENT;
  }

  return color;
}

function drawIcon(size: number, maskable: boolean): Uint8Array {
  const pixels = new Uint8Array(size * size * 4);
  // Maskable icons keep the artwork in the central 80% safe zone.
  const scale = (size * (maskable ? 0.68 : 0.86)) / 48;
  const samples = 4;
  const sampleCount = samples * samples;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;
          const u = (px - size / 2) / scale + 24;
          const v = (py - size / 2) / scale + 24;
          const [cr, cg, cb] = shade(u, v);
          r += cr;
          g += cg;
          b += cb;
        }
      }
      const offset = (y * size + x) * 4;
      pixels[offset] = Math.round(r / sampleCount);
      pixels[offset + 1] = Math.round(g / sampleCount);
      pixels[offset + 2] = Math.round(b / sampleCount);
      pixels[offset + 3] = 255;
    }
  }
  return pixels;
}

const iconSet: Array<{ file: string; size: number; maskable: boolean }> = [
  { file: 'public/icons/icon-192.png', size: 192, maskable: false },
  { file: 'public/icons/icon-512.png', size: 512, maskable: false },
  { file: 'public/icons/icon-maskable-512.png', size: 512, maskable: true },
  { file: 'public/icons/apple-touch-icon.png', size: 180, maskable: false },
];

export function makeIcons(): void {
  mkdirSync(path.join(process.cwd(), 'public/icons'), { recursive: true });
  for (const { file, size, maskable } of iconSet) {
    writeFileSync(path.join(process.cwd(), file), encodePng(size, size, drawIcon(size, maskable)));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('make-icons.ts')) {
  makeIcons();
}
