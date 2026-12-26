import { applyOverrides } from '../../shared/capabilities.ts';
import type { CapabilityOverrides, ModelDescriptor } from '../../shared/types.ts';

/** Effective descriptor = discovered/inferred base plus manual overrides. */
export function effectiveDescriptor(
  base: ModelDescriptor,
  overrides?: CapabilityOverrides | null,
): ModelDescriptor {
  return applyOverrides(base, overrides);
}

const OVERRIDE_SECTIONS = ['chat', 'image', 'video', 'audio', 'pricing'] as const;

/** True when at least one capability section has a manual override. */
export function isOverridden(overrides?: CapabilityOverrides | null): boolean {
  if (overrides === null || overrides === undefined) {
    return false;
  }
  return OVERRIDE_SECTIONS.some((section) => {
    const value = overrides[section];
    return value !== undefined && value !== null;
  });
}
