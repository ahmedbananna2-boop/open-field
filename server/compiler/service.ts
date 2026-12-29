import { statSync } from 'node:fs';
import { ApiError, errorStatus } from '../../shared/errors.ts';
import { assertIntentShape, isLocalBaseUrl, validateIntent } from '../../shared/capabilities.ts';
import type { CompileReport, GenerationIntent } from '../../shared/types.ts';
import type { AdapterRegistry } from '../adapters/registry.ts';
import type { InputMeta } from '../adapters/types.ts';
import type { Db } from '../db.ts';
import { resolveMediaPath } from '../lib/files.ts';
import { toPublicConnection } from '../stores/connections.ts';
import { getAssetRow, type AssetRow } from '../stores/assets.ts';
import { getCharacter } from '../stores/characters.ts';
import { getSettings } from '../stores/settings.ts';
import { resolveTarget } from '../capabilities/resolve.ts';
import { applyCharacter } from './characters.ts';
import { compileGeneration, type CompileInputEntry } from './compile.ts';

export interface PreparedGeneration {
  report: CompileReport;
  normalized: GenerationIntent;
  connection: ReturnType<typeof toPublicConnection> & {
    apiKey: string | null;
  };
  inputRows: AssetRow[];
}

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function unsupportedInput(message: string, details?: unknown): ApiError {
  return new ApiError(errorStatus('unsupported_value'), 'unsupported_value', message, details);
}

/**
 * Resolve the target model, verify input assets and their files, and compile a
 * preview without persisting rows, writing files, or calling the provider.
 */
export function prepareGeneration(
  dataDir: string,
  db: Db,
  registry: AdapterRegistry,
  rawIntent: unknown,
  nowIso: string = new Date().toISOString(),
): PreparedGeneration {
  assertIntentShape(rawIntent);
  const intent = rawIntent;
  const settings = getSettings(db);
  const resolved = resolveTarget(db, intent, settings);

  const validation = validateIntent(intent, resolved.descriptor);
  if (!validation.ok) {
    const error = validation.error;
    throw new ApiError(
      errorStatus(error.code),
      error.code,
      error.message,
      error.details,
    );
  }
  const normalized = validation.normalized;

  const inputRows: AssetRow[] = [];
  const compileInputs: CompileInputEntry[] = [];
  for (const inputSpec of normalized.inputs ?? []) {
    const row = getAssetRow(db, inputSpec.assetId);
    if (!row) {
      throw invalid('An input asset was not found.');
    }
    if (row.kind !== 'image') {
      throw unsupportedInput('Only image inputs are supported for generation.', {
        assetId: row.id,
        kind: row.kind,
      });
    }
    let filePath: string;
    try {
      filePath = resolveMediaPath(dataDir, row.path);
    } catch {
      throw invalid('An input asset file is missing.');
    }
    let exists = false;
    try {
      exists = statSync(filePath).isFile();
    } catch {
      exists = false;
    }
    if (!exists) {
      throw invalid('An input asset file is missing.');
    }
    inputRows.push(row);
    compileInputs.push({
      assetId: row.id,
      role: inputSpec.role,
      kind: row.kind,
      mime: row.mime,
      ext: row.ext,
    });
  }

  let characterInputs: CompileInputEntry[] = [];
  let characterContext: ReturnType<typeof applyCharacter>['context'] | null = null;
  if (normalized.characterId !== undefined) {
    const character = getCharacter(db, normalized.characterId);
    if (!character) {
      throw new ApiError(404, 'not_found', 'Character not found.');
    }
    const availableInputs: CompileInputEntry[] = [];
    for (const refAssetId of character.referenceAssetIds) {
      const row = getAssetRow(db, refAssetId);
      if (!row || row.kind !== 'image') {
        continue;
      }
      let filePath: string;
      try {
        filePath = resolveMediaPath(dataDir, row.path);
      } catch {
        continue;
      }
      let exists = false;
      try {
        exists = statSync(filePath).isFile();
      } catch {
        exists = false;
      }
      if (!exists) {
        continue;
      }
      availableInputs.push({
        assetId: row.id,
        role: 'reference',
        kind: row.kind,
        mime: row.mime,
        ext: row.ext,
      });
    }
    const application = applyCharacter({
      character,
      descriptor: resolved.descriptor,
      intent: normalized,
      explicitInputs: compileInputs,
      availableInputs,
    });
    characterContext = application.context;
    characterInputs = application.extraInputs;
    for (const extra of characterInputs) {
      const row = getAssetRow(db, extra.assetId);
      if (row) {
        inputRows.push(row);
      }
    }
  }

  const connection = resolved.connection;
  const adapter = registry.get(connection.adapter);
  const publicConnection = toPublicConnection(connection);
  const local =
    connection.adapter === 'demo' || isLocalBaseUrl(connection.baseUrl);

  const target: CompileReport['target'] = {
    mode: normalized.target.mode,
    connectionId: connection.id,
    connectionName: connection.name,
    adapter: connection.adapter,
    modelId: resolved.descriptor.modelId,
    displayName: resolved.descriptor.displayName,
  };

  const { report, normalized: compiledNormalized } = compileGeneration({
    intent: normalized,
    descriptor: resolved.descriptor,
    target,
    inputs: [...compileInputs, ...characterInputs],
    character: characterContext,
    characterInputs,
    requestPreview: (partial, metas): CompileReport['request'] =>
      adapter.previewRequest(publicConnection, partial, metas as InputMeta[]),
    local,
    nowIso,
  });

  return {
    report,
    normalized: compiledNormalized,
    connection,
    inputRows,
  };
}
