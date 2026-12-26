import { ApiError } from '../../shared/errors.ts';
import { sanitizeCapabilityOverrides } from '../../shared/capabilities.ts';
import type { CapabilityOverrides, ModelDescriptor, ModelRecord } from '../../shared/types.ts';
import { effectiveDescriptor } from '../capabilities/merge.ts';
import type { Db } from '../db.ts';

interface ModelRow {
  connection_id: string;
  model_id: string;
  descriptor_json: string;
  overrides_json: string | null;
  sort_order: number;
  updated_at: string;
}

function parseStoredOverrides(text: string | null): CapabilityOverrides | null {
  if (text === null || text === '') {
    return null;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as CapabilityOverrides;
  } catch {
    return null;
  }
}

function rowToRecord(row: ModelRow): ModelRecord {
  const base = JSON.parse(row.descriptor_json) as ModelDescriptor;
  const overrides = parseStoredOverrides(row.overrides_json);
  return {
    connectionId: row.connection_id,
    modelId: row.model_id,
    descriptor: effectiveDescriptor(base, overrides),
    overrides,
    discoveredSource: base.source === 'inferred' ? 'inferred' : 'discovered',
  };
}

export function listModelRecords(db: Db, connectionId: string): ModelRecord[] {
  return db
    .all<ModelRow>(
      `SELECT connection_id, model_id, descriptor_json, overrides_json, sort_order, updated_at
       FROM models WHERE connection_id = ? ORDER BY sort_order ASC, rowid ASC`,
      connectionId,
    )
    .map(rowToRecord);
}

export function getModelRecord(
  db: Db,
  connectionId: string,
  modelId: string,
): ModelRecord | null {
  const row = db.get<ModelRow>(
    `SELECT connection_id, model_id, descriptor_json, overrides_json, sort_order, updated_at
     FROM models WHERE connection_id = ? AND model_id = ?`,
    connectionId,
    modelId,
  );
  return row ? rowToRecord(row) : null;
}

/**
 * Replace a connection's model catalog with freshly discovered models in a
 * single transaction. Existing overrides are preserved for matching model IDs,
 * stale models are dropped, base descriptors are stored untouched, and
 * `sort_order` follows discovery order. A failure rolls the whole sync back.
 */
export function replaceDiscoveredModels(
  db: Db,
  connectionId: string,
  discovered: ModelDescriptor[],
  nowIso: string,
): ModelRecord[] {
  db.transaction(() => {
    const existing = db.all<{ model_id: string; overrides_json: string | null }>(
      'SELECT model_id, overrides_json FROM models WHERE connection_id = ?',
      connectionId,
    );
    const preservedOverrides = new Map<string, string | null>();
    for (const row of existing) {
      preservedOverrides.set(row.model_id, row.overrides_json);
    }

    db.run('DELETE FROM models WHERE connection_id = ?', connectionId);

    const seen = new Set<string>();
    let sortOrder = 0;
    for (const descriptor of discovered) {
      if (!descriptor || typeof descriptor.modelId !== 'string' || descriptor.modelId.length === 0) {
        continue;
      }
      if (seen.has(descriptor.modelId)) {
        continue;
      }
      seen.add(descriptor.modelId);
      const overridesJson = preservedOverrides.get(descriptor.modelId) ?? null;
      db.run(
        `INSERT INTO models
          (connection_id, model_id, descriptor_json, overrides_json, sort_order, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        connectionId,
        descriptor.modelId,
        JSON.stringify(descriptor),
        overridesJson,
        sortOrder,
        nowIso,
      );
      sortOrder += 1;
    }
  });
  return listModelRecords(db, connectionId);
}

/**
 * Persist sanitized manual overrides for one model. `null` (or an empty `{}`)
 * clears overrides and restores the discovered/inferred descriptor source.
 */
export function setModelOverrides(
  db: Db,
  connectionId: string,
  modelId: string,
  overrides: CapabilityOverrides | null,
): ModelRecord {
  const row = db.get<{ model_id: string }>(
    'SELECT model_id FROM models WHERE connection_id = ? AND model_id = ?',
    connectionId,
    modelId,
  );
  if (!row) {
    throw new ApiError(404, 'not_found', 'Model not found.');
  }
  const sanitized = sanitizeCapabilityOverrides(overrides);
  const overridesJson = sanitized === null ? null : JSON.stringify(sanitized);
  const now = new Date().toISOString();
  db.run(
    'UPDATE models SET overrides_json = ?, updated_at = ? WHERE connection_id = ? AND model_id = ?',
    overridesJson,
    now,
    connectionId,
    modelId,
  );
  return getModelRecord(db, connectionId, modelId)!;
}
