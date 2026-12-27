import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { encodePng } from './lib/png.ts';

const sizes: Array<{ file: string; size: number }> = [
  { file: 'public/icons/icon-192.png', size: 192 },
  { file: 'public/icons/icon-512.png', size: 512 },
  { file: 'public/icons/icon-maskable-512.png', size: 512 },
  { file: 'public/icons/apple-touch-icon.png', size: 180 },
];

export function makeIcons(): void {
  mkdirSync(path.join(process.cwd(), 'public/icons'), { recursive: true });
  for (const { file, size } of sizes) {
    writeFileSync(path.join(process.cwd(), file), encodePng(size, size));
  }
}
