import { validateIntent } from '../../../shared/capabilities.ts';
import { characterDefaultLook } from '../../../shared/characters.ts';
import type { ErrorCode } from '../../../shared/errors.ts';
import {
  BUILT_IN_LOOKS,
  CAMERA_MOVES_BY_ID,
  LOOKS_BY_ID,
  type CameraMove,
  type LookPreset,
} from '../../../shared/presets.ts';
import { estimateCost } from '../../../shared/pricing.ts';
import { rankRouteCandidates, type RouteCandidate } from '../../../shared/routing.ts';
import type {
  AppSettings,
  Character,
  Connection,
  CostEstimate,
  GenerationIntent,
  GenerationKind,
  InputRole,
  ModelDescriptor,
  ModelRecord,
  Target,
} from '../../../shared/types.ts';

export interface ComposerInput {
  assetId: string;
  role: InputRole;
}

export interface ComposerState {
  target: Target;
  prompt: string;
  negativePrompt: string;
  inputs: ComposerInput[];
  characterId: string | null;
  lookId: string | null;
  cameraMoveIds: string[];
  output: GenerationIntent['output'];
}

export type FrameRole = 'first_frame' | 'last_frame';

export interface InputLimits {
  enabled: boolean;
  imageMode?: 'references';
  roles: InputRole[];
  min: number;
  max: number;
  frameInputs: FrameRole[];
  refsMax: number;
  allowsFrames: boolean;
  allowsReferences: boolean;
  note: string;
}

export type ComposerInputResult =
  | { ok: true; state: ComposerState }
  | { ok: false; message: string };

export type ComposerTargetResult =
  | { ok: true; candidate: RouteCandidate }
  | { ok: false; message: string };

export type ComposerEstimateResult =
  | { ok: true; intent: GenerationIntent; estimate: CostEstimate }
  | { ok: false; error: { code: ErrorCode; message: string; details?: unknown } };

export const MISSING_PINNED_MESSAGE = 'The selected model is no longer connected. Pick another model.';
export const NO_COMPOSER_TARGET_MESSAGE =
  'No connected model supports this yet. Add or enable one in Connections.';
export const MIXED_INPUTS_MESSAGE = 'Use either a first/last frame or reference images, not both.';

function cloneTarget(target: Target): Target {
  return target.mode === 'pinned'
    ? { mode: 'pinned', connectionId: target.connectionId, modelId: target.modelId }
    : { mode: 'auto' };
}

function targetsEqual(a: Target, b: Target): boolean {
  if (a.mode !== b.mode) {
    return false;
  }
  if (a.mode === 'pinned' && b.mode === 'pinned') {
    return a.connectionId === b.connectionId && a.modelId === b.modelId;
  }
  return true;
}

function isFrameRole(role: InputRole): role is FrameRole {
  return role === 'first_frame' || role === 'last_frame';
}

export function newComposer(kind: GenerationKind, settings: AppSettings): ComposerState {
  const stored = settings.workspaceTargets?.[kind];
  return {
    target: stored ? cloneTarget(stored) : { mode: 'auto' },
    prompt: '',
    negativePrompt: '',
    inputs: [],
    characterId: null,
    lookId: null,
    cameraMoveIds: [],
    output: kind === 'image' ? { n: 1 } : {},
  };
}

export function buildRouteCandidates(
  connections: Connection[],
  modelsByConnection: Record<string, ModelRecord[]>,
): RouteCandidate[] {
  const candidates: RouteCandidate[] = [];
  connections.forEach((connection, connectionIndex) => {
    const models = modelsByConnection[connection.id] ?? [];
    for (const model of models) {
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

export function resolveComposerTarget(
  state: ComposerState,
  kind: GenerationKind,
  candidates: RouteCandidate[],
  settings: AppSettings,
): ComposerTargetResult {
  if (state.target.mode === 'pinned') {
    const target = state.target;
    const found = candidates.find(
      (candidate) =>
        candidate.connection.enabled &&
        candidate.connection.id === target.connectionId &&
        candidate.model.modelId === target.modelId,
    );
    if (!found) {
      return { ok: false, message: MISSING_PINNED_MESSAGE };
    }
    return { ok: true, candidate: found };
  }

  const ranked = rankRouteCandidates(candidates, settings);
  const capable = ranked.find((candidate) =>
    kind === 'image'
      ? Boolean(candidate.model.descriptor.image)
      : Boolean(candidate.model.descriptor.video),
  );
  if (!capable) {
    return { ok: false, message: NO_COMPOSER_TARGET_MESSAGE };
  }
  return { ok: true, candidate: capable };
}

export function inputLimits(kind: GenerationKind, descriptor: ModelDescriptor): InputLimits {
  if (kind === 'image') {
    const edit = descriptor.image?.edit;
    if (edit && edit.references) {
      const min = edit.references.min ?? 0;
      const max = edit.references.max ?? 0;
      return {
        enabled: max > 0,
        imageMode: 'references',
        roles: ['reference'],
        min,
        max,
        frameInputs: [],
        refsMax: max,
        allowsFrames: false,
        allowsReferences: true,
        note:
          min === max
            ? `Uses ${min} reference image${min === 1 ? '' : 's'}.`
            : `Uses ${min}–${max} reference images.`,
      };
    }
    return {
      enabled: false,
      imageMode: 'references',
      roles: [],
      min: 0,
      max: 0,
      frameInputs: [],
      refsMax: 0,
      allowsFrames: false,
      allowsReferences: false,
      note: 'This model generates from text only.',
    };
  }

  const video = descriptor.video;
  const frameInputs: FrameRole[] = [];
  if (video && video.imageToVideo !== false) {
    for (const role of video.frameInputs ?? []) {
      if (isFrameRole(role) && !frameInputs.includes(role)) {
        frameInputs.push(role);
      }
    }
  }
  const allowsFrames = frameInputs.length > 0;
  const refsMax =
    video && video.referenceToVideo !== false && (video.maxReferenceImages ?? 0) > 0
      ? (video.maxReferenceImages ?? 0)
      : 0;
  const allowsReferences = refsMax > 0;
  const roles: InputRole[] = [
    ...frameInputs,
    ...(allowsReferences ? (['reference'] as InputRole[]) : []),
  ];
  const enabled = allowsFrames || allowsReferences;
  let note = 'This model generates from text only.';
  if (allowsFrames && allowsReferences) {
    note = `Add a first/last frame or up to ${refsMax} reference image${refsMax === 1 ? '' : 's'} — not both.`;
  } else if (allowsFrames) {
    note =
      frameInputs.length > 1
        ? 'Add a first and/or last frame image.'
        : 'Add a first-frame or last-frame image.';
  } else if (allowsReferences) {
    note = `Add up to ${refsMax} reference image${refsMax === 1 ? '' : 's'}.`;
  }
  return {
    enabled,
    roles,
    min: 0,
    max: Math.max(frameInputs.length, refsMax),
    frameInputs,
    refsMax,
    allowsFrames,
    allowsReferences,
    note,
  };
}

export function addComposerInput(
  state: ComposerState,
  kind: GenerationKind,
  descriptor: ModelDescriptor,
  assetId: string,
  role: InputRole,
): ComposerInputResult {
  if (!assetId) {
    return { ok: false, message: 'Pick an asset to add.' };
  }
  const limits = inputLimits(kind, descriptor);
  if (!limits.enabled) {
    return { ok: false, message: 'This model generates from text only.' };
  }
  if (!limits.roles.includes(role)) {
    if (kind === 'image') {
      return { ok: false, message: 'This model only accepts reference images.' };
    }
    if (isFrameRole(role) && !limits.allowsFrames) {
      return { ok: false, message: 'This model does not accept frame images.' };
    }
    return { ok: false, message: 'This model does not accept that input type.' };
  }
  if (state.inputs.some((input) => input.assetId === assetId)) {
    return { ok: false, message: 'That asset is already attached.' };
  }

  if (isFrameRole(role)) {
    if (state.inputs.some((input) => input.role === 'reference')) {
      return { ok: false, message: MIXED_INPUTS_MESSAGE };
    }
    // A frame slot holds a single image: adding another replaces it.
    const next = state.inputs
      .filter((input) => input.role !== role)
      .map((input) => ({ ...input }));
    next.push({ assetId, role });
    return { ok: true, state: { ...state, inputs: next } };
  }

  if (state.inputs.some((input) => isFrameRole(input.role))) {
    return { ok: false, message: MIXED_INPUTS_MESSAGE };
  }
  const referenceCount = state.inputs.filter((input) => input.role === 'reference').length;
  if (referenceCount >= limits.refsMax) {
    return {
      ok: false,
      message: `This model accepts at most ${limits.refsMax} reference image${limits.refsMax === 1 ? '' : 's'}.`,
    };
  }
  return {
    ok: true,
    state: {
      ...state,
      inputs: [...state.inputs.map((input) => ({ ...input })), { assetId, role }],
    },
  };
}

export function removeComposerInput(state: ComposerState, assetId: string): ComposerState {
  return {
    ...state,
    inputs: state.inputs
      .filter((input) => input.assetId !== assetId)
      .map((input) => ({ ...input })),
  };
}

export function changeComposerInputRole(
  state: ComposerState,
  kind: GenerationKind,
  descriptor: ModelDescriptor,
  assetId: string,
  role: InputRole,
): ComposerInputResult {
  const existing = state.inputs.find((input) => input.assetId === assetId);
  if (!existing) {
    return { ok: false, message: 'That input is no longer attached.' };
  }
  if (existing.role === role) {
    return { ok: true, state: { ...state, inputs: state.inputs.map((input) => ({ ...input })) } };
  }
  const without = removeComposerInput(state, assetId);
  return addComposerInput(without, kind, descriptor, assetId, role);
}

function pickStringOption(
  list: string[] | undefined,
  current: string | undefined,
): string | undefined {
  if (!list || list.length === 0) {
    return undefined;
  }
  if (typeof current === 'string' && list.includes(current)) {
    return current;
  }
  return list[0];
}

function pickDurationOption(
  list: number[] | undefined,
  current: number | undefined,
): number | undefined {
  if (!list || list.length === 0) {
    return undefined;
  }
  if (typeof current === 'number' && list.includes(current)) {
    return current;
  }
  return list[0];
}

function validLookId(lookId: string | null, kind: GenerationKind): string | null {
  if (!lookId) {
    return null;
  }
  const look = LOOKS_BY_ID[lookId];
  return look && look.kinds.includes(kind) ? lookId : null;
}

export function reconcileComposer(
  state: ComposerState,
  kind: GenerationKind,
  descriptor: ModelDescriptor,
): ComposerState {
  const prevOutput = state.output ?? {};
  const lookId = validLookId(state.lookId, kind);

  if (kind === 'image') {
    const img = descriptor.image;
    const output: GenerationIntent['output'] = {};
    let inputs: ComposerInput[] = [];

    if (img) {
      const maxN = Math.max(1, img.maxN ?? 1);
      const rawN = typeof prevOutput.n === 'number' && Number.isFinite(prevOutput.n)
        ? Math.trunc(prevOutput.n)
        : 1;
      output.n = Math.min(Math.max(1, rawN), maxN);

      const aspectRatio = pickStringOption(img.aspectRatios, prevOutput.aspectRatio);
      if (aspectRatio !== undefined) output.aspectRatio = aspectRatio;
      const resolution = pickStringOption(img.resolutions, prevOutput.resolution);
      if (resolution !== undefined) output.resolution = resolution;
      const quality = pickStringOption(img.quality, prevOutput.quality);
      if (quality !== undefined) output.quality = quality;
      const outputFormat = pickStringOption(img.outputFormats, prevOutput.outputFormat);
      if (outputFormat !== undefined) output.outputFormat = outputFormat;
      if (
        img.seed === true &&
        typeof prevOutput.seed === 'number' &&
        Number.isInteger(prevOutput.seed)
      ) {
        output.seed = prevOutput.seed;
      }

      const edit = img.edit;
      if (edit && edit.references) {
        const max = edit.references.max ?? 0;
        const seen = new Set<string>();
        for (const input of state.inputs) {
          if (input.role !== 'reference') continue;
          if (seen.has(input.assetId)) continue;
          if (inputs.length >= max) break;
          seen.add(input.assetId);
          inputs.push({ assetId: input.assetId, role: 'reference' });
        }
      }
    }

    return {
      target: cloneTarget(state.target),
      prompt: state.prompt,
      negativePrompt: state.negativePrompt,
      inputs,
      characterId: state.characterId,
      lookId,
      cameraMoveIds: [],
      output,
    };
  }

  const vid = descriptor.video;
  const output: GenerationIntent['output'] = {};
  let inputs: ComposerInput[] = [];

  if (vid) {
    const allowedFrames = new Set<FrameRole>(
      (vid.frameInputs ?? []).filter((role): role is FrameRole => isFrameRole(role)),
    );
    const refsMax =
      vid.referenceToVideo !== false && (vid.maxReferenceImages ?? 0) > 0
        ? (vid.maxReferenceImages ?? 0)
        : 0;
    const frames: ComposerInput[] = [];
    const refs: ComposerInput[] = [];
    const seenAssets = new Set<string>();
    const seenFrameRoles = new Set<FrameRole>();

    for (const input of state.inputs) {
      if (seenAssets.has(input.assetId)) continue;
      if (isFrameRole(input.role)) {
        if (!allowedFrames.has(input.role)) continue;
        if (seenFrameRoles.has(input.role)) continue;
        seenFrameRoles.add(input.role);
        seenAssets.add(input.assetId);
        frames.push({ assetId: input.assetId, role: input.role });
      } else if (input.role === 'reference') {
        if (refsMax <= 0 || refs.length >= refsMax) continue;
        seenAssets.add(input.assetId);
        refs.push({ assetId: input.assetId, role: 'reference' });
      }
    }
    inputs = frames.length > 0 ? frames : refs;

    const durationSec = pickDurationOption(vid.durationsSec, prevOutput.durationSec);
    if (durationSec !== undefined) output.durationSec = durationSec;
    const aspectRatio = pickStringOption(vid.aspectRatios, prevOutput.aspectRatio);
    if (aspectRatio !== undefined) output.aspectRatio = aspectRatio;
    const resolution = pickStringOption(vid.resolutions, prevOutput.resolution);
    if (resolution !== undefined) output.resolution = resolution;
    if (vid.generateAudio === true) {
      output.generateAudio = typeof prevOutput.generateAudio === 'boolean' ? prevOutput.generateAudio : false;
    }
    if (
      vid.seed === true &&
      typeof prevOutput.seed === 'number' &&
      Number.isInteger(prevOutput.seed)
    ) {
      output.seed = prevOutput.seed;
    }
  }

  return {
    target: cloneTarget(state.target),
    prompt: state.prompt,
    negativePrompt: state.negativePrompt,
    inputs,
    characterId: state.characterId,
    lookId,
    cameraMoveIds: cameraMovesById(state.cameraMoveIds).map((move) => move.id),
    output,
  };
}

export function buildIntent(
  state: ComposerState,
  kind: GenerationKind,
  descriptor: ModelDescriptor,
): GenerationIntent {
  const reconciled = reconcileComposer(state, kind, descriptor);
  const negative = state.negativePrompt.trim();
  const inputs = reconciled.inputs.map((input) => ({ assetId: input.assetId, role: input.role }));
  const controls: NonNullable<GenerationIntent['controls']> = {};
  if (reconciled.lookId) {
    controls.lookId = reconciled.lookId;
  }
  if (kind === 'video' && reconciled.cameraMoveIds.length > 0) {
    controls.cameraMoveIds = [...reconciled.cameraMoveIds];
  }

  const intent: GenerationIntent = {
    kind,
    prompt: state.prompt,
    output: { ...reconciled.output },
    target: cloneTarget(state.target),
  };
  if (negative.length > 0) {
    intent.negativePrompt = negative;
  }
  if (inputs.length > 0) {
    intent.inputs = inputs;
  }
  if (reconciled.characterId !== null) {
    intent.characterId = reconciled.characterId;
  }
  if (Object.keys(controls).length > 0) {
    intent.controls = controls;
  }
  return intent;
}

export function composerEstimate(
  state: ComposerState,
  kind: GenerationKind,
  descriptor: ModelDescriptor,
  local: boolean,
): ComposerEstimateResult {
  const intent = buildIntent(state, kind, descriptor);
  const validation = validateIntent(intent, descriptor);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }
  return {
    ok: true,
    intent: validation.normalized,
    estimate: estimateCost(validation.normalized, descriptor, { local }),
  };
}

export function composerStatesEqual(a: ComposerState, b: ComposerState): boolean {
  if (a.prompt !== b.prompt || a.negativePrompt !== b.negativePrompt) return false;
  if (a.characterId !== b.characterId) return false;
  if (a.lookId !== b.lookId) return false;
  if (!targetsEqual(a.target, b.target)) return false;
  if (a.inputs.length !== b.inputs.length) return false;
  for (let index = 0; index < a.inputs.length; index += 1) {
    const left = a.inputs[index]!;
    const right = b.inputs[index]!;
    if (left.assetId !== right.assetId || left.role !== right.role) return false;
  }
  if (a.cameraMoveIds.length !== b.cameraMoveIds.length) return false;
  for (let index = 0; index < a.cameraMoveIds.length; index += 1) {
    if (a.cameraMoveIds[index] !== b.cameraMoveIds[index]) return false;
  }
  const leftOutput = a.output as Record<string, unknown>;
  const rightOutput = b.output as Record<string, unknown>;
  const keys = new Set([...Object.keys(leftOutput), ...Object.keys(rightOutput)]);
  for (const key of keys) {
    if (leftOutput[key] !== rightOutput[key]) return false;
  }
  return true;
}

export function hydrateComposer(
  intent: GenerationIntent,
  kind: GenerationKind,
  _settings: AppSettings,
  descriptor: ModelDescriptor,
  availableCharacterIds?: readonly string[] | null,
): ComposerState | null {
  if (!intent || intent.kind !== kind) {
    return null;
  }
  const rawTarget = intent.target;
  const target: Target =
    rawTarget &&
    rawTarget.mode === 'pinned' &&
    typeof rawTarget.connectionId === 'string' &&
    typeof rawTarget.modelId === 'string'
      ? { mode: 'pinned', connectionId: rawTarget.connectionId, modelId: rawTarget.modelId }
      : { mode: 'auto' };
  const controls = intent.controls ?? {};
  let characterId =
    typeof intent.characterId === 'string' && intent.characterId.length > 0
      ? intent.characterId
      : null;
  if (characterId !== null && Array.isArray(availableCharacterIds) && !availableCharacterIds.includes(characterId)) {
    characterId = null;
  }
  const state: ComposerState = {
    target,
    prompt: typeof intent.prompt === 'string' ? intent.prompt : '',
    negativePrompt: typeof intent.negativePrompt === 'string' ? intent.negativePrompt : '',
    inputs: Array.isArray(intent.inputs)
      ? intent.inputs.map((input) => ({ assetId: input.assetId, role: input.role }))
      : [],
    characterId,
    lookId: typeof controls.lookId === 'string' && controls.lookId.length > 0 ? controls.lookId : null,
    cameraMoveIds: Array.isArray(controls.cameraMoveIds) ? [...controls.cameraMoveIds] : [],
    output: intent.output && typeof intent.output === 'object' ? { ...intent.output } : {},
  };
  return reconcileComposer(state, kind, descriptor);
}

export function selectComposerCharacter(
  state: ComposerState,
  character: Pick<Character, 'id' | 'defaultLookId'> | null,
  kind: GenerationKind,
): ComposerState {
  if (character === null) {
    return { ...state, characterId: null };
  }
  const defaultLook = characterDefaultLook(character, kind);
  return {
    ...state,
    characterId: character.id,
    lookId: defaultLook ?? state.lookId,
  };
}

export function defaultLookForKind(kind: GenerationKind): LookPreset[] {
  return BUILT_IN_LOOKS.filter((look) => look.kinds.includes(kind));
}

export function cameraMovesById(ids: string[]): CameraMove[] {
  const seen = new Set<string>();
  const moves: CameraMove[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const move = CAMERA_MOVES_BY_ID[id];
    if (!move) continue;
    seen.add(id);
    moves.push(move);
  }
  return moves;
}
