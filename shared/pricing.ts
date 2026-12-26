import type { CostEstimate, GenerationIntent, ModelDescriptor } from './types.ts';

export function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Estimate the cost of a normalized generation intent for a model.
 *
 * - Local models always report `{ usd: 0, basis: 'local' }`.
 * - Images use `byResolutionUsd[resolution]` when present, otherwise `perImageUsd`.
 * - Videos choose a pricing entry matching the audio flag and resolution, else
 *   an entry with no resolution restriction.
 * - Anything unknown returns `{ usd: null, basis: 'unknown', note }`.
 */
export function estimateCost(
  intent: GenerationIntent,
  descriptor: ModelDescriptor,
  opts: { local: boolean },
): CostEstimate {
  if (opts.local) {
    return { usd: 0, basis: 'local' };
  }

  const pricing = descriptor.pricing;

  if (intent.kind === 'image') {
    const image = pricing?.image;
    if (!image) {
      return { usd: null, basis: 'unknown', note: 'No image pricing configured for this model.' };
    }
    const n = intent.output?.n ?? 1;
    const resolution = intent.output?.resolution;

    if (image.perImageUsd === undefined && image.byResolutionUsd === undefined) {
      if (image.perMegapixelUsd !== undefined) {
        return {
          usd: null,
          basis: 'unknown',
          note: 'Per-megapixel pricing cannot be estimated in advance.',
        };
      }
      return { usd: null, basis: 'unknown', note: 'No image pricing configured for this model.' };
    }

    let unit: number | undefined;
    if (resolution !== undefined && image.byResolutionUsd && image.byResolutionUsd[resolution] !== undefined) {
      unit = image.byResolutionUsd[resolution];
    } else if (image.perImageUsd !== undefined) {
      unit = image.perImageUsd;
    } else if (image.byResolutionUsd !== undefined) {
      // byResolutionUsd exists but none matched and there is no base price.
      return { usd: null, basis: 'unknown', note: 'No image price matches the selected resolution.' };
    }

    if (unit === undefined) {
      return { usd: null, basis: 'unknown', note: 'No image pricing configured for this model.' };
    }
    return { usd: roundUsd(unit * n), basis: 'estimate' };
  }

  if (intent.kind === 'video') {
    const entries = pricing?.video?.perSecond;
    if (!entries || entries.length === 0) {
      return { usd: null, basis: 'unknown', note: 'No video pricing configured for this model.' };
    }
    const durationSec = intent.output?.durationSec;
    if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
      return { usd: null, basis: 'unknown', note: 'Video duration is required to estimate cost.' };
    }
    const wantsAudio = intent.output?.generateAudio === true;
    const resolution = intent.output?.resolution;

    const byAudio = entries.filter((entry) => Boolean(entry.audio) === wantsAudio);
    let chosen = resolution
      ? byAudio.find((entry) => Array.isArray(entry.resolutions) && entry.resolutions.includes(resolution))
      : undefined;
    if (!chosen) {
      chosen = byAudio.find((entry) => !entry.resolutions || entry.resolutions.length === 0);
    }
    if (!chosen) {
      return {
        usd: null,
        basis: 'unknown',
        note: 'No video price matches the selected duration, resolution, and audio settings.',
      };
    }
    return { usd: roundUsd(chosen.usdPerSecond * durationSec), basis: 'estimate' };
  }

  return { usd: null, basis: 'unknown', note: 'Cost estimate is not available for this kind.' };
}
