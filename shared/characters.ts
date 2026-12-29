import { LOOKS_BY_ID } from './presets.ts';
import type { Character, GenerationKind } from './types.ts';

export const CHARACTER_NAME_MAX = 80;
export const CHARACTER_DESCRIPTION_MAX = 2000;
export const CHARACTER_REFERENCE_MAX = 10;

export type CharacterFormValues = {
  name: string;
  description: string;
  referenceAssetIds: string[];
  defaultLookId: string | null;
};

function stripControl(value: string): string {
  let output = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code > 0x1f && code !== 0x7f) {
      output += char;
    }
  }
  return output;
}

/** Canonical character name: control characters stripped, then trimmed. */
export function normalizeCharacterName(value: string): string {
  return stripControl(value).trim();
}

/** Canonical description: every whitespace run collapses to one space, then trimmed. */
export function normalizeCharacterDescription(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** First failing character form rule, or null when the values are valid. */
export function characterFormError(values: CharacterFormValues): string | null {
  const name = normalizeCharacterName(values.name);
  const description = normalizeCharacterDescription(values.description);
  if (name.length === 0) {
    return 'Enter a character name.';
  }
  if ([...name].length > CHARACTER_NAME_MAX) {
    return `Character name must be at most ${CHARACTER_NAME_MAX} characters.`;
  }
  if (description.length === 0) {
    return 'Enter a description so the character still works with models that cannot use reference images.';
  }
  if ([...description].length > CHARACTER_DESCRIPTION_MAX) {
    return `Description must be at most ${CHARACTER_DESCRIPTION_MAX} characters.`;
  }
  if (values.referenceAssetIds.length < 1) {
    return 'Add at least one reference image.';
  }
  if (values.referenceAssetIds.length > CHARACTER_REFERENCE_MAX) {
    return `Add at most ${CHARACTER_REFERENCE_MAX} reference images.`;
  }
  if (new Set(values.referenceAssetIds).size !== values.referenceAssetIds.length) {
    return 'Reference images must be unique.';
  }
  if (values.defaultLookId !== null && !LOOKS_BY_ID[values.defaultLookId]) {
    return 'Choose a built-in default look or None.';
  }
  return null;
}

/** Add a reference image id, ignoring duplicates and capping the list at ten. */
export function addCharacterReference(
  ids: readonly string[],
  assetId: string,
): { ids: string[]; added: boolean; capped: boolean } {
  if (ids.includes(assetId)) {
    return { ids: [...ids], added: false, capped: false };
  }
  if (ids.length >= CHARACTER_REFERENCE_MAX) {
    return { ids: [...ids], added: false, capped: true };
  }
  return { ids: [...ids, assetId], added: true, capped: false };
}

/** Default look to apply when selecting a character in a composer of this kind. */
export function characterDefaultLook(
  character: Pick<Character, 'defaultLookId'> | null,
  kind: GenerationKind,
): string | null {
  if (!character || character.defaultLookId === null) {
    return null;
  }
  const look = LOOKS_BY_ID[character.defaultLookId];
  if (!look || !look.kinds.includes(kind)) {
    return null;
  }
  return character.defaultLookId;
}
