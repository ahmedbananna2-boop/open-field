import type {
  Character,
  GenerationIntent,
  ModelDescriptor,
} from '../../shared/types.ts';
import type { CompileCharacterContext, CompileInputEntry } from './compile.ts';

export const CHARACTER_REASONS = {
  noReferenceSupport: 'the model does not support reference image inputs',
  framesPresent: 'frame inputs cannot be combined with reference images',
  slotsInUse: 'the reference slots are already in use',
  noReferences: 'the character has no reference images left',
} as const;

export function minReferencesReason(min: number): string {
  return `the model needs at least ${min} reference images`;
}

interface ReferenceCapacity {
  supported: boolean;
  min: number;
  max: number;
}

function referenceCapacity(
  descriptor: ModelDescriptor,
  kind: GenerationIntent['kind'],
): ReferenceCapacity {
  if (kind === 'image') {
    const refs = descriptor.image?.edit?.references;
    const max = refs?.max ?? 0;
    if (!refs || max <= 0) {
      return { supported: false, min: 0, max: 0 };
    }
    return { supported: true, min: refs.min ?? 0, max };
  }
  const video = descriptor.video;
  const max = video?.maxReferenceImages ?? 0;
  if (video?.referenceToVideo !== true || max <= 0) {
    return { supported: false, min: 0, max: 0 };
  }
  return { supported: true, min: 0, max };
}

/**
 * Decide whether a selected character is applied through reference images or a
 * description-only prompt clause for the resolved model and caller inputs.
 */
export function applyCharacter(input: {
  character: Character;
  descriptor: ModelDescriptor;
  intent: GenerationIntent;
  explicitInputs: CompileInputEntry[];
  availableInputs: CompileInputEntry[];
}): { context: CompileCharacterContext; extraInputs: CompileInputEntry[] } {
  const { character, descriptor, intent, explicitInputs, availableInputs } = input;
  const capacity = referenceCapacity(descriptor, intent.kind);
  const explicitRefs = explicitInputs.filter((entry) => entry.role === 'reference');
  const explicitIds = new Set(explicitInputs.map((entry) => entry.assetId));
  const present = availableInputs.filter((entry) => explicitIds.has(entry.assetId));
  const remaining = availableInputs.filter((entry) => !explicitIds.has(entry.assetId));
  const freeSlots = Math.max(0, capacity.max - explicitRefs.length);
  const toAdd = remaining.slice(0, freeSlots);

  let promptReason: string | null = null;
  if (!capacity.supported) {
    promptReason = CHARACTER_REASONS.noReferenceSupport;
  } else if (
    intent.kind === 'video' &&
    explicitInputs.some((entry) => entry.role === 'first_frame' || entry.role === 'last_frame')
  ) {
    promptReason = CHARACTER_REASONS.framesPresent;
  } else if (availableInputs.length === 0) {
    promptReason = CHARACTER_REASONS.noReferences;
  } else if (present.length + toAdd.length === 0) {
    promptReason = CHARACTER_REASONS.slotsInUse;
  } else if (intent.kind === 'image' && explicitRefs.length + toAdd.length < capacity.min) {
    promptReason = minReferencesReason(capacity.min);
  }

  const base = {
    id: character.id,
    name: character.name,
    description: character.description,
    totalReferences: availableInputs.length,
    capacity: capacity.max,
  };

  if (promptReason !== null) {
    return {
      context: {
        ...base,
        mode: 'prompt',
        referenceCount: 0,
        promptReason,
      },
      extraInputs: [],
    };
  }

  return {
    context: {
      ...base,
      mode: 'references',
      referenceCount: present.length + toAdd.length,
      promptReason: null,
    },
    extraInputs: toAdd,
  };
}
