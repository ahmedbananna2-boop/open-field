import { ApiError, errorStatus } from '../../shared/errors.ts';
import { validateIntent } from '../../shared/capabilities.ts';
import { autoRoute, rankRouteCandidates, type RouteCandidate } from '../../shared/routing.ts';
import type {
  AppSettings,
  GenerationIntent,
  ModelDescriptor,
  ModelRecord,
} from '../../shared/types.ts';
import type { ConnectionSecret } from '../adapters/types.ts';
import type { Db } from '../db.ts';
import {
  getConnectionSecret,
  listConnections,
} from '../stores/connections.ts';
import { getModelRecord, listModelRecords } from '../stores/models.ts';

export interface ResolvedTarget {
  connection: ConnectionSecret;
  record: ModelRecord;
  descriptor: ModelDescriptor;
}

/**
 * All enabled connections in list order with their effective model records.
 * Demo connections are included here and filtered out by `rankRouteCandidates`.
 */
export function listRouteCandidates(db: Db): RouteCandidate[] {
  const connections = listConnections(db).filter((connection) => connection.enabled);
  const candidates: RouteCandidate[] = [];
  connections.forEach((connection, connectionIndex) => {
    for (const model of listModelRecords(db, connection.id)) {
      candidates.push({
        connection: {
          id: connection.id,
          name: connection.name,
          adapter: connection.adapter,
          baseUrl: connection.baseUrl,
          enabled: connection.enabled,
          routingPriority: connection.routingPriority,
        },
        model,
        connectionIndex,
      });
    }
  });
  return candidates;
}

function resolvePinnedTarget(
  db: Db,
  intent: GenerationIntent,
  connectionId: unknown,
  modelId: unknown,
): ResolvedTarget {
  if (typeof connectionId !== 'string' || typeof modelId !== 'string') {
    throw new ApiError(400, 'invalid_request', 'Pinned target requires connectionId and modelId.');
  }
  const connection = getConnectionSecret(db, connectionId);
  if (!connection || !connection.enabled) {
    throw new ApiError(404, 'not_found', 'The selected connection is missing or disabled.');
  }
  const record = getModelRecord(db, connection.id, modelId);
  if (!record) {
    throw new ApiError(404, 'not_found', 'The selected model was not found on that connection.');
  }
  const validation = validateIntent(intent, record.descriptor);
  if (!validation.ok) {
    throw new ApiError(
      errorStatus(validation.error.code),
      validation.error.code,
      validation.error.message,
      validation.error.details,
    );
  }
  return { connection, record, descriptor: record.descriptor };
}

/**
 * Resolve the target model for an intent.
 *
 * Auto targets rank enabled, non-Demo connections by the shared routing rules
 * and pick the first capable model. Pinned targets bypass ranking but must
 * exist, be enabled, and pass intent validation.
 */
export function resolveTarget(
  db: Db,
  intent: GenerationIntent,
  settings: AppSettings,
): ResolvedTarget {
  const rawTarget: unknown =
    typeof intent === 'object' && intent !== null
      ? (intent as { target?: unknown }).target
      : undefined;

  if (rawTarget !== undefined) {
    if (
      typeof rawTarget !== 'object' ||
      rawTarget === null ||
      Array.isArray(rawTarget)
    ) {
      throw new ApiError(400, 'invalid_request', 'Intent target must be {mode:"auto"} or a pinned target.');
    }
    const target = rawTarget as { mode?: unknown; connectionId?: unknown; modelId?: unknown };
    if (target.mode === 'pinned') {
      return resolvePinnedTarget(db, intent, target.connectionId, target.modelId);
    }
    if (target.mode !== 'auto') {
      throw new ApiError(400, 'invalid_request', 'Intent target must be {mode:"auto"} or a pinned target.');
    }
  }

  const ranked = rankRouteCandidates(listRouteCandidates(db), settings);
  const decision = autoRoute(intent, ranked, settings);
  if (!decision.ok) {
    throw new ApiError(
      errorStatus(decision.code),
      decision.code,
      decision.message,
      decision.details,
    );
  }
  const candidate = ranked.find(
    (entry) =>
      entry.connection.id === decision.connectionId &&
      entry.model.modelId === decision.modelId,
  );
  if (!candidate) {
    throw new ApiError(404, 'not_found', 'The selected model is no longer available.');
  }
  const connection = getConnectionSecret(db, candidate.connection.id);
  if (!connection) {
    throw new ApiError(404, 'not_found', 'The selected connection is missing or disabled.');
  }
  return { connection, record: candidate.model, descriptor: candidate.model.descriptor };
}
