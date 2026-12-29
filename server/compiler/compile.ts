import { ApiError, errorStatus } from '../../shared/errors.ts';
import { validateIntent } from '../../shared/capabilities.ts';
import { estimateCost } from '../../shared/pricing.ts';
import type {
  AssetKind,
  CompileReport,
  GenerationIntent,
  InputRole,
  ModelDescriptor,
  RequestPreview,
} from '../../shared/types.ts';
import type { InputMeta } from '../adapters/types.ts';
import { composePrompt } from './prompts.ts';

export interface CompileInputEntry {
  assetId: string;
  role: InputRole;
  kind: AssetKind;
  mime?: string;
  ext?: string;
}

export interface CompileCharacterContext {
  id: string;
  name: string;
  description: string;
  mode: 'references' | 'prompt';
  referenceCount: number;
  totalReferences: number;
  capacity: number;
  promptReason: string | null;
}

export interface CompileGenerationInput {
  intent: GenerationIntent;
  descriptor: ModelDescriptor;
  target: CompileReport['target'];
  inputs: CompileInputEntry[];
  character?: CompileCharacterContext | null;
  characterInputs?: CompileInputEntry[];
  requestPreview: (
    partial: Omit<CompileReport, 'request'>,
    metas: InputMeta[],
  ) => RequestPreview;
  local: boolean;
  nowIso: string;
}

const UNKNOWN_COST_WARNING = 'Cost estimate is unknown for this model.';

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function buildNativeParams(
  normalized: GenerationIntent,
  nativeNegativePrompt: string | null,
): Record<string, unknown> {
  const output = normalized.output;
  if (normalized.kind === 'image') {
    return {
      n: output.n ?? 1,
      ...(output.aspectRatio !== undefined ? { aspectRatio: output.aspectRatio } : {}),
      ...(output.resolution !== undefined ? { resolution: output.resolution } : {}),
      ...(output.seed !== undefined ? { seed: output.seed } : {}),
      ...(output.quality !== undefined ? { quality: output.quality } : {}),
      ...(output.outputFormat !== undefined ? { outputFormat: output.outputFormat } : {}),
      ...(nativeNegativePrompt !== null ? { negativePrompt: nativeNegativePrompt } : {}),
    };
  }
  return {
    ...(output.aspectRatio !== undefined ? { aspectRatio: output.aspectRatio } : {}),
    ...(output.resolution !== undefined ? { resolution: output.resolution } : {}),
    ...(output.durationSec !== undefined ? { durationSec: output.durationSec } : {}),
    ...(output.generateAudio !== undefined ? { generateAudio: output.generateAudio } : {}),
    ...(output.seed !== undefined ? { seed: output.seed } : {}),
  };
}

/**
 * Validate an intent against a model descriptor, compose its prompt, map
 * native fields, estimate cost, and build the credential-free request preview.
 *
 * Pure: never mutates the intent, inputs, or target, and never touches the
 * network, database, or filesystem.
 */
export function compileGeneration(input: CompileGenerationInput): {
  report: CompileReport;
  normalized: GenerationIntent;
} {
  const validation = validateIntent(input.intent, input.descriptor);
  if (!validation.ok) {
    const error = validation.error;
    throw new ApiError(
      errorStatus(error.code),
      error.code,
      error.message,
      error.details,
    );
  }
  const baseNormalized = validation.normalized;
  const character = input.character ?? null;

  let normalized = baseNormalized;
  if (character?.mode === 'references') {
    const characterInputs = Array.isArray(input.characterInputs) ? input.characterInputs : [];
    const effectiveIntent: GenerationIntent = {
      ...baseNormalized,
      ...(characterInputs.length > 0
        ? {
            inputs: [
              ...(baseNormalized.inputs ?? []),
              ...characterInputs.map(({ assetId, role }) => ({ assetId, role })),
            ],
          }
        : {}),
    };
    const effective = validateIntent(effectiveIntent, input.descriptor);
    if (!effective.ok) {
      const error = effective.error;
      throw new ApiError(
        errorStatus(error.code),
        error.code,
        error.message,
        error.details,
      );
    }
    normalized = effective.normalized;
  }

  const expectedInputs = normalized.inputs ?? [];
  const providedInputs = Array.isArray(input.inputs) ? input.inputs : [];
  if (providedInputs.length !== expectedInputs.length) {
    throw invalid('Inputs must match the validated intent one-to-one.');
  }
  for (let index = 0; index < expectedInputs.length; index += 1) {
    const expected = expectedInputs[index]!;
    const provided = providedInputs[index]!;
    if (
      !provided ||
      provided.assetId !== expected.assetId ||
      provided.role !== expected.role
    ) {
      throw invalid('Inputs must match the validated intent in assetId, role, and order.');
    }
  }

  const supportsNativeNegative = normalized.kind === 'image' && input.descriptor.image?.negativePrompt === true;
  const composed = composePrompt(normalized, {
    displayName: input.descriptor.displayName,
    nativeNegativePrompt: supportsNativeNegative,
    ...(character !== null
      ? {
          character: {
            name: character.name,
            description: character.description,
            mode: character.mode,
            reason: character.promptReason,
          },
        }
      : {}),
  });

  const nativeParams = buildNativeParams(normalized, composed.nativeNegativePrompt);
  const estimate = estimateCost(normalized, input.descriptor, { local: input.local });
  const characterWarnings: string[] = [];
  if (
    character?.mode === 'references' &&
    character.referenceCount < character.totalReferences
  ) {
    characterWarnings.push(
      `Character "${character.name}" has ${character.totalReferences} reference image(s); ${input.descriptor.displayName} accepts ${character.capacity} with the current inputs — using ${character.referenceCount} of them.`,
    );
  }
  const warnings = [
    ...characterWarnings,
    ...composed.warnings,
    ...(estimate.basis === 'unknown' ? [UNKNOWN_COST_WARNING] : []),
  ];
  const reportInputs = providedInputs.map((entry) => ({
    assetId: entry.assetId,
    role: entry.role,
    kind: entry.kind,
  }));
  const metas: InputMeta[] = providedInputs.map((entry) => {
    const meta: InputMeta = {
      assetId: entry.assetId,
      role: entry.role,
      kind: entry.kind,
    };
    if (entry.mime !== undefined) {
      meta.mime = entry.mime;
    }
    if (entry.ext !== undefined) {
      meta.ext = entry.ext;
    }
    return meta;
  });

  const partial: Omit<CompileReport, 'request'> = {
    kind: normalized.kind,
    target: { ...input.target, mode: normalized.target.mode },
    prompt: normalized.prompt,
    finalPrompt: composed.finalPrompt,
    ...(normalized.negativePrompt !== undefined
      ? { negativePrompt: normalized.negativePrompt }
      : {}),
    nativeParams,
    promptGuided: composed.promptGuided,
    inputs: reportInputs,
    estimate,
    warnings,
    ...(character !== null
      ? {
          character: {
            id: character.id,
            name: character.name,
            mode: character.mode,
            referenceCount: character.referenceCount,
          },
        }
      : {}),
    compiledAt: input.nowIso,
  };

  const request = input.requestPreview(partial, metas);
  const report: CompileReport = { ...partial, request };
  return { report, normalized: baseNormalized };
}
