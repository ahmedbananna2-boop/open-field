import { ApiError } from '../../shared/errors.ts';
import type { AppSettings, GenerationKind, Target } from '../../shared/types.ts';
import type { Db } from '../db.ts';

const SETTINGS_KEY = 'settings';
const SETTINGS_FIELDS = ['preferLocal', 'favoriteModels', 'workspaceTargets'] as const;
const WORKSPACE_KINDS: readonly GenerationKind[] = ['image', 'video'];

export function defaultSettings(): AppSettings {
  return { preferLocal: true, favoriteModels: [], workspaceTargets: {} };
}

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(source: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, key);
}

function parseTarget(value: unknown, path: string): Target {
  if (!isPlainObject(value)) {
    throw invalid(`${path} must be a target object.`);
  }
  if (value.mode === 'auto') {
    for (const key of Object.keys(value)) {
      if (key !== 'mode') {
        throw invalid(`${path}.${key} is not allowed on an auto target.`);
      }
    }
    return { mode: 'auto' };
  }
  if (value.mode === 'pinned') {
    for (const key of Object.keys(value)) {
      if (key !== 'mode' && key !== 'connectionId' && key !== 'modelId') {
        throw invalid(`${path}.${key} is not allowed on a pinned target.`);
      }
    }
    if (typeof value.connectionId !== 'string' || value.connectionId.trim().length === 0) {
      throw invalid(`${path}.connectionId must be a non-empty string.`);
    }
    if (typeof value.modelId !== 'string' || value.modelId.trim().length === 0) {
      throw invalid(`${path}.modelId must be a non-empty string.`);
    }
    return {
      mode: 'pinned',
      connectionId: value.connectionId,
      modelId: value.modelId,
    };
  }
  throw invalid(`${path}.mode must be "auto" or "pinned".`);
}

function parseSettings(input: unknown): AppSettings {
  if (!isPlainObject(input)) {
    throw invalid('Settings must be a JSON object.');
  }
  for (const key of Object.keys(input)) {
    if (!(SETTINGS_FIELDS as readonly string[]).includes(key)) {
      throw invalid(`Unknown settings field "${key}".`);
    }
  }
  if (!hasOwn(input, 'preferLocal') || typeof input.preferLocal !== 'boolean') {
    throw invalid('preferLocal must be a boolean.');
  }
  if (!hasOwn(input, 'favoriteModels') || !Array.isArray(input.favoriteModels)) {
    throw invalid('favoriteModels must be an array of strings.');
  }
  const favoriteModels: string[] = [];
  const seenFavorites = new Set<string>();
  input.favoriteModels.forEach((entry, index) => {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw invalid(`favoriteModels[${index}] must be a non-empty string.`);
    }
    if (!seenFavorites.has(entry)) {
      seenFavorites.add(entry);
      favoriteModels.push(entry);
    }
  });

  if (!hasOwn(input, 'workspaceTargets') || !isPlainObject(input.workspaceTargets)) {
    throw invalid('workspaceTargets must be an object.');
  }
  const workspaceTargets: Partial<Record<GenerationKind, Target>> = {};
  for (const key of Object.keys(input.workspaceTargets)) {
    if (!WORKSPACE_KINDS.includes(key as GenerationKind)) {
      throw invalid(`workspaceTargets.${key} is not a supported workspace.`);
    }
    const value = input.workspaceTargets[key];
    if (value === undefined) {
      continue;
    }
    workspaceTargets[key as GenerationKind] = parseTarget(value, `workspaceTargets.${key}`);
  }

  return {
    preferLocal: input.preferLocal,
    favoriteModels,
    workspaceTargets,
  };
}

export function getSettings(db: Db): AppSettings {
  const row = db.get<{ value_json: string }>(
    'SELECT value_json FROM settings WHERE key = ?',
    SETTINGS_KEY,
  );
  if (!row) {
    return defaultSettings();
  }
  try {
    return parseSettings(JSON.parse(row.value_json) as unknown);
  } catch {
    return defaultSettings();
  }
}

export function putSettings(db: Db, input: unknown): AppSettings {
  const settings = parseSettings(input);
  const now = new Date().toISOString();
  db.transaction(() => {
    db.run(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      SETTINGS_KEY,
      JSON.stringify(settings),
      now,
    );
  });
  return settings;
}
