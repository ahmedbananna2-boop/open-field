import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from '../../shared/errors.ts';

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

// ---------------------------------------------------------------------------
// Media files (Task 10)
// ---------------------------------------------------------------------------

export interface WrittenMediaFile {
  relPath: string;
  sha256: string;
}

/**
 * Write bytes to `<dataDir>/media/<id>.<ext>` atomically (private temp file in
 * the same directory followed by rename) and return the relative path and
 * SHA-256 hex digest.
 */
export async function writeMediaFile(
  dataDir: string,
  id: string,
  ext: string,
  bytes: Uint8Array,
): Promise<WrittenMediaFile> {
  const { mediaDir } = ensureDataDirs(dataDir);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  const relPath = `${id}.${safeExt}`;
  const destination = path.join(mediaDir, relPath);
  const tempPath = path.join(
    mediaDir,
    `.${id}.${randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    await writeFile(tempPath, bytes, { mode: PRIVATE_FILE_MODE });
    chmodSync(tempPath, PRIVATE_FILE_MODE);
    await rename(tempPath, destination);
  } catch (error) {
    try {
      await rm(tempPath, { force: true });
    } catch {
      // Ignore cleanup failures and surface the original error.
    }
    throw error;
  }
  return { relPath, sha256 };
}

/**
 * Resolve a stored relative media path inside `<dataDir>/media`. Rejects
 * empty paths, NUL bytes, absolute paths, and anything that escapes the media
 * directory (for example `../` or encoded traversal).
 */
export function resolveMediaPath(dataDir: string, relPath: string): string {
  const notFound = (): ApiError => new ApiError(404, 'not_found', 'Asset file not found.');
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.includes('\0')) {
    throw notFound();
  }
  if (path.isAbsolute(relPath)) {
    throw notFound();
  }
  const mediaDir = path.resolve(getMediaDir(dataDir));
  const resolved = path.resolve(mediaDir, relPath);
  if (resolved === mediaDir || !resolved.startsWith(mediaDir + path.sep)) {
    throw notFound();
  }
  return resolved;
}

/** Remove a stored media file. Best effort: missing/invalid paths are ignored. */
export async function deleteMediaFile(dataDir: string, relPath: string): Promise<void> {
  try {
    const filePath = resolveMediaPath(dataDir, relPath);
    await rm(filePath, { force: true });
  } catch {
    // Best-effort cleanup; callers never surface filesystem errors.
  }
}
