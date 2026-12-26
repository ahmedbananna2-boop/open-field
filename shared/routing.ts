import { isLocalBaseUrl, validateIntent } from './capabilities.ts';
import {
  favoriteKey,
  type AdapterKind,
  type AppSettings,
  type GenerationIntent,
  type ModelRecord,
} from './types.ts';

export interface RouteCandidate {
  connection: {
    id: string;
    name: string;
    adapter: AdapterKind;
    baseUrl: string;
    enabled: boolean;
    routingPriority: number;
  };
  model: ModelRecord;
  connectionIndex: number;
}

export type AutoRouteDecision =
  | { ok: true; connectionId: string; modelId: string }
  | {
      ok: false;
      code: 'missing_capability';
      message: string;
      details: { kind: GenerationIntent['kind'] };
    };

export const NO_ROUTE_MESSAGE =
  'No connected model supports this request. Add a suitable model or adjust the settings.';

/**
 * Rank route candidates for Auto target selection.
 *
 * Demo and disabled connections are never auto-routed. The remaining
 * candidates are stably ordered by local preference (when enabled), connection
 * routing priority, favorite rank, and connection order; ties keep the
 * connection's model order.
 */
export function rankRouteCandidates(
  candidates: RouteCandidate[],
  settings: AppSettings,
): RouteCandidate[] {
  const favoriteRanks = new Map<string, number>();
  settings.favoriteModels.forEach((key, index) => {
    if (!favoriteRanks.has(key)) {
      favoriteRanks.set(key, index);
    }
  });

  return candidates
    .map((candidate, originalIndex) => ({ candidate, originalIndex }))
    .filter(
      ({ candidate }) =>
        candidate.connection.enabled &&
        candidate.connection.adapter !== 'demo' &&
        candidate.connection.baseUrl !== 'demo://local',
    )
    .sort((a, b) => {
      const left = a.candidate;
      const right = b.candidate;

      if (settings.preferLocal) {
        const leftLocal = isLocalBaseUrl(left.connection.baseUrl) ? 0 : 1;
        const rightLocal = isLocalBaseUrl(right.connection.baseUrl) ? 0 : 1;
        if (leftLocal !== rightLocal) {
          return leftLocal - rightLocal;
        }
      }

      if (left.connection.routingPriority !== right.connection.routingPriority) {
        return left.connection.routingPriority - right.connection.routingPriority;
      }

      const leftFavorite =
        favoriteRanks.get(favoriteKey(left.connection.id, left.model.modelId)) ??
        Number.POSITIVE_INFINITY;
      const rightFavorite =
        favoriteRanks.get(favoriteKey(right.connection.id, right.model.modelId)) ??
        Number.POSITIVE_INFINITY;
      if (leftFavorite !== rightFavorite) {
        return leftFavorite < rightFavorite ? -1 : 1;
      }

      if (left.connectionIndex !== right.connectionIndex) {
        return left.connectionIndex - right.connectionIndex;
      }

      return a.originalIndex - b.originalIndex;
    })
    .map(({ candidate }) => candidate);
}

/** Return the first ranked candidate whose capabilities satisfy the intent. */
export function autoRoute(
  intent: GenerationIntent,
  candidates: RouteCandidate[],
  settings: AppSettings,
): AutoRouteDecision {
  for (const candidate of rankRouteCandidates(candidates, settings)) {
    if (validateIntent(intent, candidate.model.descriptor).ok) {
      return {
        ok: true,
        connectionId: candidate.connection.id,
        modelId: candidate.model.modelId,
      };
    }
  }
  const kind =
    typeof intent === 'object' && intent !== null
      ? (intent as { kind?: GenerationIntent['kind'] }).kind
      : undefined;
  return {
    ok: false,
    code: 'missing_capability',
    message: NO_ROUTE_MESSAGE,
    details: { kind: kind as GenerationIntent['kind'] },
  };
}
