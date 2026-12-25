import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const PRIVATE_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

/**
 * Filesystem helpers for Open Field's data directory.
 *
 * Task 2 owns directory creation and path helpers here. Task 10 extends this
 * module additively with media read/write/delete helpers (writeMediaFile,
 * resolveMediaPath, deleteMediaFile) built on the same conventions.
 */

export function resolveDataDir(dataDir: string): string {
  return path.resolve(dataDir);
}

export function getMediaDir(dataDir: string): string {
  return path.join(resolveDataDir(dataDir), 'media');
}

/** Ensure the data directory exists and is private (0700). */
export function ensureDataDir(dataDir: string): string {
  const resolved = resolveDataDir(dataDir);
  mkdirSync(resolved, { recursive: true, mode: PRIVATE_DIR_MODE });
  chmodSync(resolved, PRIVATE_DIR_MODE);
  return resolved;
}

/** Ensure `<dataDir>` and `<dataDir>/media` exist and are private (0700). */
export function ensureDataDirs(dataDir: string): { dataDir: string; mediaDir: string } {
  const resolved = ensureDataDir(dataDir);
  const mediaDir = path.join(resolved, 'media');
  mkdirSync(mediaDir, { recursive: true, mode: PRIVATE_DIR_MODE });
  chmodSync(mediaDir, PRIVATE_DIR_MODE);
  return { dataDir: resolved, mediaDir };
}

/**
 * Ensure the parent directory of a file exists. Only a directory that this
 * call creates is chmod'd to 0700, so arbitrary pre-existing parents (such as
 * the OS temp directory) are never re-permissioned.
 */
export function ensureParentDir(filePath: string): string {
  const dir = path.dirname(path.resolve(filePath));
  const existed = existsSync(dir);
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  if (!existed) {
    chmodSync(dir, PRIVATE_DIR_MODE);
  }
  return dir;
}
