import { ApiError } from '../../shared/errors.ts';
import {
  CAMERA_MOVES_BY_ID,
  LOOKS_BY_ID,
  type CameraMove,
  type LookPreset,
} from '../../shared/presets.ts';
import type { GenerationIntent, PromptGuided } from '../../shared/types.ts';

export interface ComposeCharacterPrompt {
  name: string;
  description: string;
  mode: 'references' | 'prompt';
  reason?: string | null;
}

export interface ComposePromptOptions {
  /** Model display name used in prompt-guided warnings. */
  displayName?: string;
  /** Selected character applied as a labeled sentence after the base prompt. */
  character?: ComposeCharacterPrompt;
  /** True when the model accepts a native negative-prompt field. */
  nativeNegativePrompt?: boolean;
  /** Optional preset maps (defaults to the built-in looks and camera moves). */
  looks?: Record<string, LookPreset>;
  cameraMoves?: Record<string, CameraMove>;
}

export interface ComposedPrompt {
  finalPrompt: string;
  promptGuided: PromptGuided[];
  nativeNegativePrompt: string | null;
  guidedNegativePrompt: string | null;
  warnings: string[];
  lookName: string | null;
}

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function unsupported(message: string, details?: unknown): ApiError {
  return new ApiError(422, 'unsupported_value', message, details);
}

/**
 * Turn a free-form control phrase into a sentence: trim it, strip trailing
 * periods/exclamation marks, and append a single period.
 */
function ensureSentence(value: string): string {
  let text = value.trim();
  while (text.endsWith('.') || text.endsWith('!')) {
    text = text.slice(0, -1).trimEnd();
  }
  return `${text}.`;
}

function controlPhrase(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw invalid(`controls.${field} must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Compose the final prompt and prompt-guided warning list for a normalized
 * generation intent, before model capability mapping.
 *
 * Order is fixed: base prompt, character (when selected), style look, camera
 * moves (video only), lens, lighting, color palette, film stock, then the
 * guided negative-prompt Avoid clause. Every clause is separated by exactly
 * one space.
 */
export function composePrompt(
  intent: GenerationIntent,
  options: ComposePromptOptions = {},
): ComposedPrompt {
  const base = typeof intent.prompt === 'string' ? intent.prompt.trim() : '';
  if (base.length === 0) {
    throw invalid('Prompt must be a non-empty string.');
  }
  const displayName =
    typeof options.displayName === 'string' && options.displayName.trim().length > 0
      ? options.displayName.trim()
      : 'this model';
  const looks = options.looks ?? LOOKS_BY_ID;
  const cameraMoves = options.cameraMoves ?? CAMERA_MOVES_BY_ID;

  const parts: string[] = [base];
  const promptGuided: PromptGuided[] = [];
  const warnings: string[] = [];
  let lookName: string | null = null;

  const character = options.character;
  if (character !== undefined) {
    const sentence = ensureSentence(character.description);
    if (character.mode === 'references') {
      parts.push(`The subject matches the reference images of ${character.name}: ${sentence}`);
    } else {
      parts.push(`Keep the subject consistent with the character ${character.name}: ${sentence}`);
      promptGuided.push('character');
      const reason = typeof character.reason === 'string' ? character.reason.trim() : '';
      if (reason.length > 0) {
        warnings.push(
          `Character "${character.name}" is applied through prompt guidance for ${displayName}: ${ensureSentence(reason)}`,
        );
      }
    }
  }

  const controls = intent.controls ?? {};

  if (controls.lookId !== undefined) {
    const look = looks[controls.lookId];
    if (!look) {
      throw unsupported(`Unknown look "${controls.lookId}".`, { lookId: controls.lookId });
    }
    if (!look.kinds.includes(intent.kind)) {
      throw unsupported(
        `Look "${look.name}" is not available for ${intent.kind} generation.`,
        { lookId: controls.lookId, supported: look.kinds },
      );
    }
    lookName = look.name;
    parts.push(`Style: ${look.prompt}`);
    promptGuided.push('look');
    warnings.push(
      `Style "${look.name}" is applied through prompt guidance for ${displayName}.`,
    );
  }

  const moveIds = controls.cameraMoveIds ?? [];
  if (moveIds.length > 0) {
    if (intent.kind !== 'video') {
      throw unsupported('Camera moves are only supported for video generation.', {
        supported: ['video'],
      });
    }
    const seen = new Set<string>();
    for (const id of moveIds) {
      if (typeof id !== 'string' || id.trim().length === 0) {
        throw invalid('Camera move ids must be non-empty strings.');
      }
      if (seen.has(id)) {
        throw invalid(`Duplicate camera move "${id}".`);
      }
      seen.add(id);
    }
    const prompts = moveIds.map((id) => {
      const move = cameraMoves[id];
      if (!move) {
        throw unsupported(`Unknown camera move "${id}".`, { moveId: id });
      }
      return move.prompt;
    });
    parts.push(`Camera: ${prompts.join(' ')}`);
    promptGuided.push('camera');
    warnings.push(`Camera moves are applied through prompt guidance for ${displayName}.`);
  }

  const guidedControls = [
    ['lens', 'Lens', 'Lens'],
    ['lighting', 'Lighting', 'Lighting'],
    ['palette', 'Color palette', 'Color palette'],
    ['filmStock', 'Film stock', 'Film stock'],
  ] as const;
  for (const [field, promptLabel, warningLabel] of guidedControls) {
    const value = controlPhrase(controls[field], field);
    if (value === null) {
      continue;
    }
    parts.push(`${promptLabel}: ${ensureSentence(value)}`);
    promptGuided.push(field);
    warnings.push(`${warningLabel} is applied through prompt guidance for ${displayName}.`);
  }

  let nativeNegativePrompt: string | null = null;
  let guidedNegativePrompt: string | null = null;
  const negative =
    typeof intent.negativePrompt === 'string' ? intent.negativePrompt.trim() : '';
  if (negative.length > 0) {
    if (options.nativeNegativePrompt === true) {
      nativeNegativePrompt = negative;
    } else {
      guidedNegativePrompt = negative;
      parts.push(`Avoid: ${ensureSentence(negative)}`);
      promptGuided.push('negativePrompt');
      warnings.push(
        `Negative prompt is appended as an Avoid clause because ${displayName} has no native negative-prompt field.`,
      );
    }
  }

  return {
    finalPrompt: parts.join(' '),
    promptGuided,
    nativeNegativePrompt,
    guidedNegativePrompt,
    warnings,
    lookName,
  };
}
