# Characters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user save a character once (traits + Library reference images + optional default look), pick it in the Image and Video composers, and have the server apply it consistently as reference inputs or a labeled description-only prompt clause.

**Architecture:** A `characters` table stores reference asset IDs; `prepareGeneration` loads the character after resolving the target model, chooses references or prompt fallback, and passes an explicit character context plus extra reference inputs to `compileGeneration`. Injected references live only in the compiled report/request; the job runner loads them from `compiled.inputs`. The UI adds a Characters screen/dialog and a composer picker, with pure logic in shared/composer modules.

**Tech Stack:** Node 24+ (`node:http`, `node:sqlite`), TypeScript, React 19, React Router, Zustand, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-29-characters-design.md`

## Global Constraints

- Local-first, BYO-model: no telemetry, runtime CDNs, cloud accounts, or new dependencies.
- Tests stay offline, use fake providers/adapters, and run with `node --test`; no DOM test harness.
- Do not mutate the user's typed prompt; the character clause exists only in the compiled `finalPrompt`.
- Do not silently ignore a selected character: every compiled result reports `references` or `prompt` mode and warns on fallback/capping.
- Intents without `characterId` keep identical compile output, report shape (no `character` key), stored intent shape, and behavior.
- Character reference inputs belong in `compiled.inputs` and the request preview, never written into the stored `intent.inputs`.
- Reference images are Library image assets by ID; no files are copied. Editing requires 1–10 references; a character left with zero after asset deletion still reads and generates description-only.
- Character description whitespace (including newlines/tabs) collapses to single spaces; one canonical line is stored and composed.
- Character CRUD is SSE-free: pages reload after mutations; the picker loads `GET /api/characters` on mount.
- Release is `0.2.0` including the unreleased Prompt Enhance 2048-token fix.
- Checks: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`.

## Review Focus

- **Retry/reopen after later edits or deletion:** a generation already queued/completed or retried after its character is edited/deleted must keep its stored compiled inputs; reopening it in a composer restores other fields and silently drops a missing character. Pinned in Tasks 3 and 4.
- **Minimum reference count:** an image model with `min > 1`, zero caller refs, and a character with fewer usable refs must fall to prompt mode (or fail validation as before), never send too few refs or lose the character. Pinned in Tasks 2 and 3.
- **Shared/occupied reference slots:** caller refs already at capacity, or already containing one of the character's refs, must not duplicate inputs or emit a false “slots in use” warning; cap counts must be accurate. Pinned in Tasks 2 and 3.
- **Asset deletion during queued work:** deleting a Library image prunes character refs; a character with all refs removed falls to prompt mode, while a queued generation still loads its own compiled inputs and fails only if its stored file is gone. Pinned in Tasks 1 and 3.
- **Description canonicalization:** newlines/tabs/Unicode and trailing `!`/`.` collapse to one line and exactly one period in both storage and the prompt clause. Pinned in Tasks 1 and 2.

---

### Task 1: Character data model, shared rules, store, and API

**Files:**
- Create: `shared/characters.ts`
- Create: `server/stores/characters.ts`
- Create: `server/routes/characters.ts`
- Create: `tests/server/characters.test.ts`
- Create: `tests/frontend/character-logic.test.ts`
- Modify: `shared/types.ts`
- Modify: `shared/capabilities.ts`
- Modify: `server/db.ts`
- Modify: `server/stores/assets.ts`
- Modify: `server/app.ts`
- Modify: `tests/server/db.test.ts`
- Modify: `tests/shared/capabilities.test.ts`

**Interfaces:**
- Consumes: `Db`, `newId('char')`, `ApiError(400,'invalid_request',msg)`, `LOOKS_BY_ID`, `bootTestApp`, `createAsset`, `deleteAsset`.
- Produces:
  - `shared/characters.ts` (imports `LOOKS_BY_ID` from `shared/presets.ts`): `CHARACTER_NAME_MAX = 80`, `CHARACTER_DESCRIPTION_MAX = 2000`, `CHARACTER_REFERENCE_MAX = 10`; `CharacterFormValues = { name: string; description: string; referenceAssetIds: string[]; defaultLookId: string | null }`; `normalizeCharacterName(value: string): string` (strips control characters like folders `stripControl`, then trims); `normalizeCharacterDescription(value: string): string` (replaces every run of whitespace, including newlines/tabs, with one space, then trims); `characterFormError(values: CharacterFormValues): string | null` (normalizes first, counts code points with `[...text].length`); `addCharacterReference(ids: readonly string[], assetId: string): { ids: string[]; added: boolean; capped: boolean }` (duplicate → unchanged/`added:false, capped:false`; at 10 → unchanged/`added:false, capped:true`; else appended/`added:true, capped:false`); `characterDefaultLook(character: Pick<Character,'defaultLookId'> | null, kind: GenerationKind): string | null`.
  - `server/stores/characters.ts`: `listCharacters(db): Character[]`; `getCharacter(db, id): Character | null`; `createCharacter(db, input: { name: unknown; description: unknown; referenceAssetIds: unknown; defaultLookId?: unknown }): Character`; `updateCharacter(db, id, patch: { name?: unknown; description?: unknown; referenceAssetIds?: unknown; defaultLookId?: unknown }): Character`; `deleteCharacter(db, id): void`; `pruneCharacterReferences(db, assetId): void`.
  - `registerCharactersRoutes(router: Router, db: Db): void` mounted in `server/app.ts`.
  - `shared/types.ts`: `CharacterReference`, `Character`, `CompiledCharacter`, `GenerationIntent.characterId?: string`, `PromptGuided` includes `'character'`, `CompileReport.character?: CompiledCharacter`.

- [ ] **Step 1: Write failing helper tests in `tests/frontend/character-logic.test.ts`**

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addCharacterReference,
  characterDefaultLook,
  characterFormError,
  normalizeCharacterDescription,
  normalizeCharacterName,
} from '../../shared/characters.ts';

test('character name strips control characters and description collapses all whitespace', () => {
  assert.equal(normalizeCharacterName('  Mira\nVale  '), 'MiraVale'); // control chars are stripped, not spaced
  assert.equal(
    normalizeCharacterDescription('  29,\ttall\n\nwith  dark   hair  '),
    '29, tall with dark hair',
  );
  assert.equal(characterFormError({
    name: 'Mira', description: 'Tall', referenceAssetIds: ['a'], defaultLookId: null,
  }), null);
  assert.match(
    characterFormError({ name: 'Mira', description: 'Tall', referenceAssetIds: [], defaultLookId: null }) ?? '',
    /reference image/i,
  );
  assert.match(characterFormError({
    name: '', description: 'Tall', referenceAssetIds: ['a'], defaultLookId: null,
  }) ?? '', /name/i);
});

test('addCharacterReference ignores duplicates and stops at ten', () => {
  const first = addCharacterReference(['a'], 'a');
  assert.deepEqual(first, { ids: ['a'], added: false, capped: false });
  const ten = Array.from({ length: 10 }, (_, i) => `a${i}`);
  assert.deepEqual(addCharacterReference(ten, 'new'), { ids: ten, added: false, capped: true });
});

test('characterDefaultLook only returns a look valid for the kind', () => {
  assert.equal(characterDefaultLook({ defaultLookId: 'film-noir' }, 'image'), 'film-noir');
  assert.equal(characterDefaultLook({ defaultLookId: 'missing' }, 'image'), null);
  assert.equal(characterDefaultLook(null, 'image'), null);
});
```

- [ ] **Step 2: Write failing API tests in `tests/server/characters.test.ts`**

Use `bootTestApp()` and `createAsset(db, config.dataDir, { bytes, source: 'upload', name })` with a tiny PNG. Cover:
- `POST /api/characters` with `{ name:' Mira ', description:'29,\n tall  and calm!', referenceAssetIds:[imgA,imgB], defaultLookId:'film-noir' }` → `201`; response `character` has `/^char_/` id, normalized `name:'Mira'`, `description:'29, tall and calm!'`, `referenceAssetIds`, `references` = `[{ assetId, name, url:'/api/assets/<id>/file' }, ...]` in order, `defaultLookId:'film-noir'`, ISO `createdAt`/`updatedAt`.
- `GET /api/characters` returns creation order (two characters, created with distinct times), `GET /api/characters/:id` returns one, missing ids return `404 not_found`.
- `PATCH` changes only supplied fields, normalizes them, and keeps `createdAt`; `DELETE` returns `204`, then GET/PATCH/DELETE return `404 not_found`.
- Validation (all `400 invalid_request`): non-object body, unknown field, non-string/empty/>80 name, non-string/empty/>2000 description, non-array/empty/>10/duplicate/non-string refs, missing asset id, non-image asset id, unknown `defaultLookId`, and `PATCH { referenceAssetIds: [] }`.
- After `DELETE /api/assets/:id` for each reference, `GET /api/characters/:id` is still `200` with `referenceAssetIds: []`, `references: []`; `PATCH` with omitted `referenceAssetIds` succeeds, while sending `referenceAssetIds: []` fails.

- [ ] **Step 3: Write failing schema/capability tests**

In `tests/server/db.test.ts`, assert `user_version` is `2`, the table list includes `characters`, and `columns(db,'characters')` equals `['id','name','description','reference_asset_ids_json','default_look_id','created_at','updated_at']`. In `tests/shared/capabilities.test.ts`, assert `validateIntent` trims `characterId`, omits a blank one, rejects non-strings with `invalid_request`, and `assertIntentShape` rejects a non-string `characterId`.

- [ ] **Step 4: Run the new tests and confirm they fail**

Run: `node --test tests/frontend/character-logic.test.ts tests/server/characters.test.ts tests/server/db.test.ts tests/shared/capabilities.test.ts`
Expected: FAIL because the module/table/routes/types do not exist.

- [ ] **Step 5: Implement shared types, helpers, and intent normalization**

Add the shared types exactly as in the spec (`PromptGuided` union in `shared/types.ts` gains `'character'`; optional `characterId` on `GenerationIntent`; optional `character` on `CompileReport`; `CompiledCharacter` type). `validateIntent` normalizes `characterId` as described and includes it in `normalized` only when non-empty; `assertIntentShape` rejects a defined non-string `characterId` with `'Intent characterId must be a string.'`. Implement the `shared/characters.ts` functions above. `characterFormError` normalizes name/description first, then checks in this order (first failing check wins): normalized name empty, name length > 80, normalized description empty, description length > 2000, `referenceAssetIds.length < 1`, `referenceAssetIds.length > 10`, duplicate IDs (`new Set(ids).size !== ids.length`), `defaultLookId !== null && !LOOKS_BY_ID[defaultLookId]`. Messages: `'Enter a character name.'`, `'Character name must be at most 80 characters.'`, `'Enter a description so the character still works with models that cannot use reference images.'`, `'Description must be at most 2000 characters.'`, `'Add at least one reference image.'`, `'Add at most 10 reference images.'`, `'Reference images must be unique.'`, `'Choose a built-in default look or None.'`. Count characters with `[...text].length`.

- [ ] **Step 6: Implement migration, store, pruning, routes**

- `server/db.ts`: append `MIGRATION_V2` with the exact `CREATE TABLE characters (...)` from the spec to `MIGRATIONS`.
- `server/stores/characters.ts`: sanitize with the shared helpers; repository-specific messages may use the spec's validation rules (e.g. `'name must be a string.'`, `'name must not be empty.'`, `'name must be at most 80 characters.'`, `'referenceAssetIds must contain between 1 and 10 asset ids.'`, `'referenceAssetIds must refer to existing image assets.'`, `'defaultLookId must be null or a built-in look id.'`). Query `assets` directly for IDs/names/kinds (do not import the assets store, to avoid a cycle). `rowToCharacter` returns `referenceAssetIds` as the stored array and `references` as `{ assetId, name, url: '/api/assets/<id>/file' }` for those stored IDs that still exist as `image` assets, in stored order (normally pruning keeps the lists equal; dangling/non-image IDs are omitted from `references` only). List orders `created_at ASC, rowid ASC`; create generates `newId('char')` and one ISO timestamp for `created_at`/`updated_at`; update sets `updated_at` to a new ISO time and preserves `created_at`; delete throws `404 'Character not found.'`. `pruneCharacterReferences` rewrites every character containing the asset ID without it and updates `updated_at`, doing nothing when no row matches; it must not call `newId` or touch other rows.
- `server/stores/assets.ts`: wrap the row delete and `pruneCharacterReferences(db, id)` in `db.transaction(...)` before deleting the media file.
- `server/routes/characters.ts`: strict allowed-field checks (`name`, `description`, `referenceAssetIds`, `defaultLookId`), 200/201/204 responses, `GET /:id` 404, `registerCharactersRoutes` in `server/app.ts`. Do not publish SSE events.

- [ ] **Step 7: Run the tests and then the focused lint/typecheck**

Run: `node --test tests/frontend/character-logic.test.ts tests/server/characters.test.ts tests/server/db.test.ts tests/shared/capabilities.test.ts`
Expected: PASS. Then run `pnpm lint && pnpm typecheck` (only the new intentionally-unused imports/types from later tasks may be pending; otherwise clean).

- [ ] **Step 8: Commit**

```bash
git add shared/types.ts shared/characters.ts shared/capabilities.ts server/db.ts server/stores/characters.ts server/stores/assets.ts server/routes/characters.ts server/app.ts tests/server/characters.test.ts tests/frontend/character-logic.test.ts tests/server/db.test.ts tests/shared/capabilities.test.ts
git commit -m "feat: add characters model, store, and API"
```

---

### Task 2: Compiler character application, clause, and report

**Files:**
- Create: `server/compiler/characters.ts`
- Create: `tests/compiler/characters.test.ts`
- Modify: `server/compiler/prompts.ts`
- Modify: `server/compiler/compile.ts`
- Modify: `tests/compiler/compile.test.ts`

**Interfaces:**
- Consumes: `Character`, `CompileReport`, `GenerationIntent`, `ModelDescriptor`, `CompileInputEntry`, existing `composePrompt`/`compileGeneration`.
- Produces:
  - `server/compiler/characters.ts`:
    - `CHARACTER_REASONS = { noReferenceSupport: 'the model does not support reference image inputs', framesPresent: 'frame inputs cannot be combined with reference images', slotsInUse: 'the reference slots are already in use', noReferences: 'the character has no reference images left' }`.
    - `minReferencesReason(min: number): string` → `` `the model needs at least ${min} reference images` ``.
    - `applyCharacter(input: { character: Character; descriptor: ModelDescriptor; intent: GenerationIntent; explicitInputs: CompileInputEntry[]; availableInputs: CompileInputEntry[] }): { context: CompileCharacterContext; extraInputs: CompileInputEntry[] }`.
  - `server/compiler/compile.ts`: `CompileCharacterContext { id; name; description; mode: 'references' | 'prompt'; referenceCount; totalReferences; capacity; promptReason: string | null }`; `CompileGenerationInput.character?: CompileCharacterContext | null`; `CompileGenerationInput.characterInputs?: CompileInputEntry[]`.
  - `composePrompt` option: `character?: { name: string; description: string; mode: 'references' | 'prompt'; reason?: string | null }`.

- [ ] **Step 1: Write failing pure `applyCharacter` tests in `tests/compiler/characters.test.ts`**

Use an image descriptor with `edit.references {min:1,max:2}`, a video descriptor with `referenceToVideo:true,maxReferenceImages:2`, and a text-only image descriptor. Character `Mira` has refs `a,b,c`; explicit inputs use `{assetId, role, kind:'image'}`; available inputs are `a,b,c` with role `reference`.

Assert (context always carries `id: character.id`, `name: character.name`, `description: character.description`):
- image refs mode when empty explicit → `{ mode:'references', referenceCount:2, totalReferences:3, capacity:2, promptReason:null }`, `extraInputs` assets `[a,b]` (role `reference`, preserving kind/mime/ext).
- explicit `[a reference]` with available `[a,b]` and capacity 2 → references mode, `referenceCount:2`, `totalReferences:2`, `extraInputs` assets `[b]`, no duplicate.
- explicit `[a reference]` with available `[a,b,c]` and capacity 2 → references mode, `referenceCount:2` (`present` `a` + `toAdd` `b`), `totalReferences:3`, `extraInputs` `[b]`.
- explicit `[x reference, y reference]` with char refs `a` → prompt mode reason `CHARACTER_REASONS.slotsInUse`, extra `[]`, count `0`, `totalReferences:1`, `capacity:2`, `promptReason` set.
- text-only descriptor → prompt mode reason `noReferenceSupport`.
- video frame explicit → prompt mode reason `framesPresent` even if refs present.
- image `{min:2,max:3}` with available `a` and no explicit → prompt mode reason `minReferencesReason(2)`.
- empty `availableInputs` → prompt mode reason `noReferences`.
- video descriptor with empty explicit → references mode, `referenceCount: min(2, available)`, `totalReferences: available.length`, `capacity:2`.

- [ ] **Step 2: Write failing compile/prompt tests in `tests/compiler/compile.test.ts`**

Use the existing `seedreamDescriptor()` (`displayName: 'Seedream 4.5'`) and `stubPreview()` helpers, plus a base intent that includes `controls: { lookId: 'film-noir' }` so the clause-before-Style order is visible (`LOOKS_BY_ID['film-noir'].prompt === 'Low-key film noir lighting with deep shadows, haze, and mystery.'`). Add cases:
```ts
const STYLE = 'Style: Low-key film noir lighting with deep shadows, haze, and mystery.';
const baseIntent = {
  kind: 'image' as const,
  prompt: 'A portrait',
  characterId: 'char_mira',
  controls: { lookId: 'film-noir' },
  output: { n: 1 },
  target: { mode: 'auto' as const },
};
const target = {
  mode: 'auto' as const,
  connectionId: 'con_snap',
  connectionName: 'Snapshot',
  adapter: 'openai' as const,
  modelId: 'bytedance/seedream-4.5',
  displayName: 'Seedream 4.5',
};

const referencesCharacter = {
  id: 'char_mira', name: 'Mira', description: '29, tall, dark hair!', mode: 'references' as const,
  referenceCount: 1, totalReferences: 2, capacity: 2, promptReason: null,
};

// references mode: caller input only (base intent had none); clause before Style;
// character inputs appended to report.inputs/metas; 'character' NOT in promptGuided.
const references = compileGeneration({
  intent: baseIntent,
  descriptor: seedreamDescriptor(),
  target,
  inputs: [{ assetId: 'a', role: 'reference', kind: 'image' }],
  character: referencesCharacter,
  characterInputs: [{ assetId: 'a', role: 'reference', kind: 'image' }],
  requestPreview: stubPreview().requestPreview,
  local: false,
  nowIso: NOW,
});
assert.equal(references.report.finalPrompt, `A portrait The subject matches the reference images of Mira: 29, tall, dark hair. ${STYLE}`);
assert.deepEqual(references.report.promptGuided, ['look']);
assert.deepEqual(references.report.character, { id: 'char_mira', name: 'Mira', mode: 'references', referenceCount: 1 });
assert.deepEqual(references.report.inputs, [{ assetId: 'a', role: 'reference', kind: 'image' }]);
assert.deepEqual(references.normalized, {
  kind: 'image', prompt: 'A portrait', characterId: 'char_mira',
  controls: { lookId: 'film-noir' }, output: { n: 1 }, target: { mode: 'auto' },
});
assert.equal(references.normalized.inputs, undefined);
assert.equal(references.report.warnings[0], 'Character "Mira" has 2 reference image(s); Seedream 4.5 accepts 2 with the current inputs — using 1 of them.');

// caller input + character input (caller order first, then character inputs)
const both = compileGeneration({
  intent: { ...baseIntent, inputs: [{ assetId: 'caller', role: 'reference' }] },
  descriptor: seedreamDescriptor(),
  target,
  inputs: [
    { assetId: 'caller', role: 'reference', kind: 'image' },
    { assetId: 'a', role: 'reference', kind: 'image' },
  ],
  character: { ...referencesCharacter, referenceCount: 2, totalReferences: 2 },
  characterInputs: [{ assetId: 'a', role: 'reference', kind: 'image' }],
  requestPreview: stubPreview().requestPreview,
  local: false,
  nowIso: NOW,
});
assert.deepEqual(both.report.inputs.map((i) => i.assetId), ['caller', 'a']);
assert.equal(both.report.warnings.some((w) => w.startsWith('Character "Mira" has')), false);

// prompt mode: clause is before Style, promptGuided starts with 'character', warning exact
const prompt = compileGeneration({
  intent: baseIntent,
  descriptor: seedreamDescriptor(),
  target,
  inputs: [],
  character: {
    id: 'char_mira', name: 'Mira', description: '29, tall, dark hair!', mode: 'prompt',
    referenceCount: 0, totalReferences: 0, capacity: 4, promptReason: 'the model does not support reference image inputs',
  },
  characterInputs: [],
  requestPreview: stubPreview().requestPreview,
  local: false,
  nowIso: NOW,
});
assert.equal(prompt.report.finalPrompt, `A portrait Keep the subject consistent with the character Mira: 29, tall, dark hair. ${STYLE}`);
assert.deepEqual(prompt.report.promptGuided, ['character', 'look']);
assert.deepEqual(prompt.report.character, { id: 'char_mira', name: 'Mira', mode: 'prompt', referenceCount: 0 });
assert.equal(prompt.report.warnings[0], 'Character "Mira" is applied through prompt guidance for Seedream 4.5: the model does not support reference image inputs.');

// no character: report has no character field (byte-for-byte legacy shape)
const plain = compileGeneration({
  intent: { kind: 'image', prompt: 'A portrait', output: { n: 1 }, target: { mode: 'auto' } },
  descriptor: seedreamDescriptor(),
  target,
  inputs: [],
  requestPreview: stubPreview().requestPreview,
  local: false,
  nowIso: NOW,
});
assert.equal('character' in plain.report, false);
```
Also assert a references-mode generation whose `characterInputs` make total inputs invalid (e.g. a second input colliding with a caller input, or exceeding the descriptor's reference max) throws the typed `validateIntent` error rather than compiling.

- [ ] **Step 3: Run new tests to confirm failures**

Run: `node --test tests/compiler/characters.test.ts tests/compiler/compile.test.ts`
Expected: FAIL (module/functions/types missing).

- [ ] **Step 4: Implement `server/compiler/characters.ts`**

Compute reference capacity for image from `descriptor.image?.edit?.references` (`min = refs?.min ?? 0`, `max = refs?.max ?? 0`, support requires `max > 0`) and video from `referenceToVideo === true && (maxReferenceImages ?? 0) > 0` (`min = 0`, `max = referenceImages ?? 0`). `totalReferences = availableInputs.length`. Determine `explicitRefs` (caller inputs with `role === 'reference'`), `explicitIds` (all caller inputs), `present` (available whose ID is in `explicitIds`), `remaining` (available not present, in order), `freeSlots = Math.max(0, max - explicitRefs)`, `toAdd = remaining.slice(0, freeSlots)`. Choose prompt reasons in this priority: (1) !supported → `noReferenceSupport`; (2) `intent.kind === 'video'` and any explicit frame input → `framesPresent`; (3) `availableInputs.length === 0` → `noReferences`; (4) `present.length + toAdd.length === 0` → `slotsInUse`; (5) `intent.kind === 'image'` and `explicitRefs + toAdd.length < min` → `minReferencesReason(min)`. Otherwise references mode with `referenceCount = present.length + toAdd.length`, `extraInputs = toAdd`. `context` is always returned with `{ id, name, description, mode, referenceCount, totalReferences, capacity: max, promptReason }`; prompt mode has `referenceCount: 0`, `promptReason` set to the chosen reason, and `extraInputs: []`.

- [ ] **Step 5: Implement clause/report in `prompts.ts` and `compile.ts`**

- Export `ensureSentence` from `prompts.ts` only if helpful; otherwise keep it private and reuse the same logic. In `composePrompt`, after pushing the base prompt and before `Style:`, when `options.character` exists: `sentence = ensureSentence(character.description)`; references mode pushes `` `The subject matches the reference images of ${name}: ${sentence}` ``; prompt mode pushes `` `Keep the subject consistent with the character ${name}: ${sentence}` ``, adds `'character'` to `promptGuided`, and if `reason` is non-empty pushes `` `Character "${name}" is applied through prompt guidance for ${displayName}: ${ensureSentence(reason)}` `` to `warnings` (so the character warning comes before later look/control warnings). Do not add `'character'` to `promptGuided` in references mode.
- In `compileGeneration`: validate the base intent first to get `baseNormalized`; when `input.character?.mode === 'references'`, build an effective intent by appending `characterInputs` as `{assetId, role}` to the base `inputs` and validate that effective intent with `validateIntent(effectiveIntent, descriptor)`, throwing the same typed `ApiError` conversion as the base validation if invalid; otherwise the effective normalized intent equals `baseNormalized`. Check `input.inputs` one-to-one against the effective normalized inputs (count then each assetId/role/order), build `metas`/`report.inputs`/`composePrompt`/`estimate`/`nativeParams` from the effective normalized intent (pass `character: input.character ? { name, description, mode, reason: input.character.promptReason } : undefined` to `composePrompt`), and add `character: { id, name, mode, referenceCount }` to the partial report only when `input.character` is provided. Warnings order: cap warning first when `input.character?.mode === 'references' && input.character.referenceCount < input.character.totalReferences` with exact wording `` `Character "${name}" has ${totalReferences} reference image(s); ${displayName} accepts ${capacity} with the current inputs — using ${referenceCount} of them.` ``, then composed warnings, then the unknown-cost warning. Return `normalized: baseNormalized`.

- [ ] **Step 6: Run compiler tests, lint, typecheck**

Run: `node --test tests/compiler/characters.test.ts tests/compiler/compile.test.ts && pnpm lint && pnpm typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add server/compiler/characters.ts server/compiler/compile.ts server/compiler/prompts.ts tests/compiler/characters.test.ts tests/compiler/compile.test.ts
git commit -m "feat: compose character prompts and compile reports"
```

---

### Task 3: Service integration, runner, and end-to-end compile/generation tests

**Files:**
- Create: `tests/server/characters-compile.test.ts`
- Modify: `server/compiler/service.ts`
- Modify: `server/jobs/runner.ts`

**Interfaces:**
- Consumes: `applyCharacter`, `CompileCharacterContext`, `getCharacter`, `getAssetRow`, `resolveMediaPath`, `statSync`, `compileGeneration`, `createConnection`, `replaceDiscoveredModels`, `createAsset`, `createCharacter`, `bootTestApp`, `createFakeAdapter`/`waitFor`.
- Produces: `prepareGeneration` applies characters; `runner.loadInputs` reads `record.generation.compiled.inputs`.

- [ ] **Step 1: Write failing integration tests in `tests/server/characters-compile.test.ts`**

Implement a `setup()` helper called at the start of each test (or use `beforeEach`/`afterEach` with `bootTestApp`): boot `bootTestApp({ registry: { openai: harness.adapter } })` with `createFakeAdapter()`, create a local openai connection (store `createConnection` with `adapter: 'openai'`, local baseUrl, apiKey) and `replaceDiscoveredModels(db, connectionId, descriptors, NOW)` with descriptors for: image edit (displayName `'Image Edit'`, `image.generate: true`, `image.edit.references: {min:1,max:2}`, `image.maxN: 1`, `image.aspectRatios: ['1:1']`, `pricing: { image: { perImageUsd: 0.04 } }`), text-only image (displayName `'Text Only'`, `image.generate: true`, no `edit`, minimal `pricing`), image min-2 (displayName `'Pair Model'`, `image.generate: true`, `image.edit.references: {min:2,max:3}`, minimal `pricing`), video with references + first_frame (displayName `'Video Ref'`, `video.textToVideo: true`, `video.imageToVideo: true`, `video.frameInputs: ['first_frame']`, `video.referenceToVideo: true`, `video.maxReferenceImages: 2`, `pricing: { video: { perSecond: [{ resolutions: ['720p'], audio: false, usdPerSecond: 0.1 }] } }`). (Video estimates are still `unknown` without `durationSec`, so video assertions check for the character warning via `.find`/`.includes`, not an exact array; the image edit case has known pricing so its exact warning array is just the cap warning.) Seed **4** image assets `a,b,c,d` via `createAsset` with a tiny PNG and characters via `createCharacter`: a 3-ref `Mira` `[a,b,c]` with description `'29, tall and dark hair!'` and `defaultLookId: null`; a 2-ref pair `[a,b]`; a 1-ref single `[c]`; and a zero-ref character created with `[d]` then `DELETE /api/assets/d` (leaving `c` intact for the single). Add local `waitFor` polling `GET /api/generations/:id` until status is not `queued`/`running` (reuse the lifecycle-test helper shape: `waitGeneration(ctx, id, predicate)` with 4s timeout), and `postGeneration(intent)` asserting 201. Fresh state per test keeps destructive cases independent; the helper should return/close the app in cleanup.

Cover previews (`POST /api/compile/preview` with `{ intent }`) and generations:
- **References + generation:** pinned image-edit (`target: { mode:'pinned', connectionId, modelId:'image-edit' }`), prompt `'A portrait'`, `characterId` Mira, output `{n:1, aspectRatio:'1:1'}`. Preview: `report.character = {id, name:'Mira', mode:'references', referenceCount:2}`, `report.inputs` equals `[{assetId:a, role:'reference', kind:'image'}, {assetId:b, role:'reference', kind:'image'}]`, `report.finalPrompt` is exactly `'A portrait The subject matches the reference images of Mira: 29, tall and dark hair.'`, `report.warnings` is exactly `['Character "Mira" has 3 reference image(s); Image Edit accepts 2 with the current inputs — using 2 of them.']`, `report.promptGuided` is `[]`, and `report.request.body` contains the input asset IDs `[a,b]` (fake adapter preview maps `inputs.map(i => i.assetId)`). Then `POST /api/generations` with the same intent and wait completed; assert `harness.executeCalls[0].inputs.map(i=>i.assetId)` is `[a,b]`, stored `generation.intent` has `characterId: mira.id` and **no** `inputs` key, `generation.compiled.inputs.map(i=>i.assetId)` is `[a,b]`, `generation.compiled.character.mode === 'references'`, and `generation.outputAssetIds.length === 1`. (Use a fresh execute-call index per generation case; reset handler with `harness.useDefaultExecute()` between cases.)
- **Shared slot:** explicit `[a reference]` with the 2-ref pair character on image edit → references mode count 2, report inputs `[a,b]` (no duplicate `a`), cap warning absent.
- **Slots occupied:** explicit `[a reference, b reference]` with the single-ref `c` character on image edit → prompt mode, warning reason `the reference slots are already in use`, report inputs only `[a,b]`, final prompt contains `'Keep the subject consistent with the character '` (single's name) and warning is exact.
- **Text-only fallback:** text-only image model with the pair → prompt mode, warning reason `the model does not support reference image inputs`, `report.promptGuided` starts with `'character'`, `report.character.referenceCount === 0`, no request inputs.
- **Minimum unmet:** min-2 image model (`Pair Model`) with single-ref character and no explicit inputs → prompt mode, warning reason `the model needs at least 2 reference images`.
- **Zero refs:** the zero-ref character (asset deleted) → prompt mode, warning reason `the character has no reference images left`, report inputs `[]`.
- **Video references:** video model with pair → references count 2, request preview inputs `[a,b]`, final prompt has the references clause, `report.character.mode === 'references'`.
- **Video frames:** video model with explicit `{assetId: c, role:'first_frame'}` → prompt mode reason `frame inputs cannot be combined with reference images`; report inputs contain only the frame.
- **Missing character:** preview and generation with `characterId:'char_missing'` return `404` with `{ error: { code:'not_found', message:'Character not found.' } }` and no generation row is created.
- **No character:** preview report has no `character` property (`'character' in report === false`) and old request/inputs behavior is unchanged (e.g. explicit reference input still listed as before).
- **Deleted character mid-flight:** record `const before = harness.executeCalls.length`; set `harness.setExecuteHandler` to return a deferred promise; POST a references-mode generation for Mira; `await waitFor(() => harness.executeCalls.length === before + 1)` (the job has loaded its inputs and is executing); `DELETE /api/characters/:id` for Mira; resolve the deferred with `{ outputs: [pngOutput()], costActualUsd: 0.2 }`; wait completed and assert output asset created. The stored compiled report/inputs still reference `[a,b]`.
- **Retry reuses stored compiled report:** make the next `execute` throw `new ApiError(500, 'provider_error', 'boom')` (import `ApiError` from `shared/errors.ts`) for a Mira generation and wait failed; PATCH the Mira character to a different single reference list `[c]` (and new description); `POST /api/generations/:id/retry` (expect 200/queued) with the handler now throwing the same error again; wait failed; assert the second execute call's `report` and `inputs` still match the original stored compiled inputs/finalPrompt (character edit did not recompile it), and stored `compiled.character` is unchanged.
- **Retry after stored asset deletion fails without recompiling:** fail a Mira generation as above; `DELETE /api/assets/a` (prune removes `a` from Mira and the pair); retry it; wait failed and assert no new execute call was made (the runner stops at input loading) and the error is `code: 'invalid_request'`, `message: 'An input asset was not found.'`; the stored `compiled.character`/`compiled.inputs` still list the original `[a,b]`.

- [ ] **Step 2: Run the new test file and confirm failures**

Run: `node --test tests/server/characters-compile.test.ts`
Expected: FAIL (character not applied; runner ignores compiled inputs when inputs absent).

- [ ] **Step 3: Implement `prepareGeneration` character application**

After target resolution and the base `validateIntent`, if `normalized.characterId` is set load `getCharacter(db, normalized.characterId)`; missing → `new ApiError(404, 'not_found', 'Character not found.')`. Build `availableInputs` in stored reference order from the character's valid image assets whose media file exists via `resolveMediaPath` + `statSync` (skip missing rows/non-images/missing files). Call `applyCharacter({ character, descriptor: resolved.descriptor, intent: normalized, explicitInputs: compileInputs, availableInputs })`. Pass to `compileGeneration`: `intent: normalized`, `inputs: [...compileInputs, ...application.extraInputs]`, `character: application.context`, `characterInputs: application.extraInputs`. Return the compiler's base normalized intent. Include the effective input rows in `inputRows` if gathering them.

- [ ] **Step 4: Switch the runner to compiled inputs**

In `server/jobs/runner.ts` `loadInputs`, iterate `record.generation.compiled.inputs ?? []` instead of `record.generation.intent.inputs ?? []`.

- [ ] **Step 5: Run integration tests and existing compile/job tests**

Run: `node --test tests/server/characters-compile.test.ts tests/server/compile.test.ts tests/jobs/lifecycle.test.ts tests/integration/demo-flow.test.ts`
Expected: PASS. Run `pnpm lint && pnpm typecheck` too.

- [ ] **Step 6: Commit**

```bash
git add server/compiler/service.ts server/jobs/runner.ts tests/server/characters-compile.test.ts
git commit -m "feat: apply characters during generation preparation"
```

---

### Task 4: Composer state, character selection, and hydration logic

**Files:**
- Modify: `src/features/create/composer-logic.ts`
- Modify: `tests/frontend/character-logic.test.ts`
- Modify: `tests/frontend/composer-logic.test.ts`

**Interfaces:**
- Consumes: `Character`, `characterDefaultLook`, existing composer functions.
- Produces: `ComposerState.characterId: string | null`; `selectComposerCharacter(state: ComposerState, character: Pick<Character,'id'|'defaultLookId'> | null, kind: GenerationKind): ComposerState`; `hydrateComposer(intent, kind, settings, descriptor, availableCharacterIds?: readonly string[] | null)`.

- [ ] **Step 1: Write failing composer logic tests**

In `tests/frontend/composer-logic.test.ts` (which already has the `settings()`, `seedream`, and `baseState()` fixtures): add `characterId: null` to `baseState()` **and to every other full `ComposerState` object literal in the test file that does not spread `baseState()`** (e.g. the `pinnedState` and per-test `start`/`state`/`videoState`/`editOnlyState` literals), import `selectComposerCharacter`, assert `newComposer('image', settings()).characterId === null` in the existing `newComposer` test, and append:
```ts
test('selectComposerCharacter sets id, applies a valid default look, and clearing keeps the look', () => {
  const base = { ...newComposer('image', settings()), lookId: 'film-noir' };
  const selected = selectComposerCharacter(base, { id: 'char_1', defaultLookId: 'anime-cel' }, 'image');
  assert.equal(selected.characterId, 'char_1');
  assert.equal(selected.lookId, 'anime-cel');
  const noDefault = selectComposerCharacter(base, { id: 'char_2', defaultLookId: null }, 'image');
  assert.equal(noDefault.characterId, 'char_2');
  assert.equal(noDefault.lookId, 'film-noir');
  const cleared = selectComposerCharacter(selected, null, 'image');
  assert.equal(cleared.lookId, 'anime-cel');
  assert.equal(cleared.characterId, null);
});

test('buildIntent includes characterId only when selected and equality notices changes', () => {
  const state: ComposerState = {
    ...newComposer('image', settings()), prompt: 'A fox', characterId: 'char_1',
  };
  assert.equal(buildIntent(state, 'image', seedream).characterId, 'char_1');
  assert.equal('characterId' in buildIntent({ ...state, characterId: null }, 'image', seedream), false);
  assert.equal(composerStatesEqual(state, { ...state, characterId: null }), false);
  assert.equal(reconcileComposer(state, 'image', seedream).characterId, 'char_1');
  // a descriptor that cannot take references still keeps the character pick
  const textOnly = descriptor('cloud', 'text-only', {
    displayName: 'Text Only',
    image: { generate: true, maxN: 1, aspectRatios: ['1:1'] },
  });
  assert.equal(reconcileComposer(state, 'image', textOnly).characterId, 'char_1');
});

test('hydrateComposer keeps a character only when available and restores caller inputs', () => {
  const intent: GenerationIntent = {
    kind: 'image', prompt: 'A fox', characterId: 'char_1',
    inputs: [{ assetId: 'caller', role: 'reference' }],
    output: { n: 1 }, target: { mode: 'auto' },
  };
  const kept = hydrateComposer(intent, 'image', settings(), seedream, ['char_1']);
  assert.equal(kept?.characterId, 'char_1');
  assert.deepEqual(kept?.inputs, [{ assetId: 'caller', role: 'reference' }]);
  const missing = hydrateComposer(intent, 'image', settings(), seedream, []);
  assert.equal(missing?.characterId, null);
  assert.deepEqual(missing?.inputs, [{ assetId: 'caller', role: 'reference' }]);
  assert.equal(hydrateComposer(intent, 'image', settings(), seedream)?.characterId, 'char_1');
  assert.equal(hydrateComposer(intent, 'image', settings(), seedream, null)?.characterId, 'char_1');
  assert.equal(
    hydrateComposer({ ...intent, characterId: undefined }, 'image', settings(), seedream, [])?.characterId,
    null,
  );
});
```
The existing helper tests in `tests/frontend/character-logic.test.ts` cover `characterDefaultLook` already.

- [ ] **Step 2: Run the tests and confirm failures**

Run: `node --test tests/frontend/character-logic.test.ts tests/frontend/composer-logic.test.ts`
Expected: FAIL (missing state field/helpers).

- [ ] **Step 3: Implement composer logic**

Add `characterId: string | null` to `ComposerState`, set `null` in `newComposer`, preserve `state.characterId` in both `reconcileComposer` return objects, compare it in `composerStatesEqual`, include it in `buildIntent` when non-null, and parse/preserve it in `hydrateComposer` using the optional fifth argument `availableCharacterIds?: readonly string[] | null`: parse `characterId` from `intent.characterId` (string, non-empty, else null); when `availableCharacterIds` is `undefined` or `null` keep it, otherwise keep it only when that array includes it. `composerEstimate` needs no extra code because it goes through `buildIntent` + `validateIntent`. Add `selectComposerCharacter(state, character, kind)` using `characterDefaultLook(character, kind)`; when the default is null keep the current `lookId`; clearing (`character === null`) sets only `characterId` to null and keeps `lookId`.

- [ ] **Step 4: Run tests and typecheck**

Run: `node --test tests/frontend/character-logic.test.ts tests/frontend/composer-logic.test.ts && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/create/composer-logic.ts tests/frontend/character-logic.test.ts tests/frontend/composer-logic.test.ts
git commit -m "feat: add character state to composer logic"
```

---

### Task 5: Characters screen, editor dialog, and navigation

**Files:**
- Create: `src/features/characters/CharactersPage.tsx`
- Create: `src/features/characters/CharacterDialog.tsx`
- Create: `src/features/characters/CharacterReferenceThumb.tsx`
- Modify: `src/features/library/AssetPicker.tsx`
- Modify: `src/app/nav.ts`
- Modify: `src/app/router.tsx`
- Modify: `src/styles/app.css`

**Interfaces:**
- Consumes: `api`, `ApiClientError`, `useResource`, `Dialog`, `Button`, `Field`, `EmptyState`, `ErrorState`, `useAssetMedia`, `AssetPicker`, `useStudio().toast`, shared character helpers.
- Produces: `AssetPicker` optional prop `onPicked?: (asset: AssetView) => void`; `CharacterReferenceThumb({ assetId, alt?, className? })`; lazy `/characters` route and "Characters" nav item.

- [ ] **Step 1: Implement reference thumbnail and picker callback**

`CharacterReferenceThumb` calls `useAssetMedia(assetId)` and renders a square `.characters__thumb`: an `<img>` with `media.src` (empty `alt` unless provided), a loading placeholder while `media.loading`, or "Media unavailable" on error/missing src (keep the wrapper square and `overflow: hidden`). Extend `AssetPickerProps` with `onPicked?: (asset: AssetView) => void`. Inside the component define `pick(asset, role)` that calls `onPicked?.(asset)` then `onPick({ assetId: asset.id, role })`, and use it in the `kind === 'image'` "Add as reference" button and in `RolePickControls` (pass `onPick={(input) => { const asset = assets.find(...); ... }}` or pass the current `asset` down so both paths call `onPicked` exactly once).

- [ ] **Step 2: Implement `CharacterDialog`**

Props `{ open, character: Character | null, onClose, onSaved }`. On open, reset form from `character` (`character.referenceAssetIds` for selected refs) and clear server error/`dirty`/picker visibility. Fields: name input (maxLength 80), description textarea (maxLength 2000) with hint "Describe age, hair, build, clothing, and distinguishing features — useful when a model cannot use reference images.", reference list with `CharacterReferenceThumb` + remove buttons, count `n / 10`, "Add reference" toggling an inline `AssetPicker` (`kind="image"`, `roleOptions={['reference']}` using the `toast` from `useStudio`) with `onPicked={(asset) => { const next = addCharacterReference(referenceAssetIds, asset.id); setReferenceAssetIds(next.ids); setPickerOpen(false); }}`; when `next.capped` keep the picker/hint visible ("You can add up to 10 reference images.") and ignore duplicates. Default look `<select>` with `None` plus `BUILT_IN_LOOKS`. Compute `formError = characterFormError({ name, description, referenceAssetIds, defaultLookId })`; disable Save when `formError !== null || saving`. Show `formError` inline once `dirty` is true, or immediately when editing a character that currently has zero references (so the zero-reference edit block message "Add at least one reference image." is visible), and always show server errors inline (`ApiClientError.message`). On Save, submit normalized payload `{ name: normalizeCharacterName(name), description: normalizeCharacterDescription(description), referenceAssetIds, defaultLookId }` (or raw; server normalizes identically) to `POST /api/characters` or `PATCH /api/characters/:id`; on success toast (`Character created.` / `Character updated.`), `onSaved()`, close; on failure show `ApiClientError.message` inline and keep the dialog open. Put actions in the `Dialog` `footer` prop.

- [ ] **Step 3: Implement `CharactersPage` and wiring**

Lazy default-export page at `/characters`; `<header className="page-header">` with `<h1 className="page-title">Characters</h1>`, subtitle about keeping a subject consistent, primary `New character` button (same header markup pattern as `LibraryPage`). Load with `useResource((signal) => api<{ characters: Character[] }>('/api/characters', { signal }), [])` and `resource.reload()` after each mutation; render loading / `ErrorState` with retry / empty state / list. Local helper `referenceCountLabel(n)` returns `'No reference images — description only'` for 0, `'1 reference image'` for 1, `` `${n} reference images` `` otherwise. Grid of cards: first-reference `CharacterReferenceThumb` (only when `references[0]` exists; placeholder otherwise), name, description truncated with CSS, count label, default look name via `LOOKS_BY_ID[character.defaultLookId]?.name`, Edit/Delete buttons. Empty state explains saving traits/references and offers `New character`. Non-empty page also has `New character` in the header. Delete opens a confirm `Dialog` (`Delete "<name>"? Existing generations keep their media and prompts.`), calls `DELETE /api/characters/:id`, toasts (`Character deleted.`), reloads, shows errors via toast. Edit opens `CharacterDialog` with the character; create opens it with `character={null}`; `onSaved` calls `resource.reload()`. Add nav item after Video with `Users` icon imported from `lucide-react`: `{ to:'/characters', label:'Characters', icon:Users, placement:'primary', more:true }` (no `mobileTab`). Add lazy route `/characters` (import `../features/characters/CharactersPage.tsx`) and `characters__*` layout/card/dialog styles matching existing panels/chips/grids. Keep the `nav.ts` doc comment accurate.

- [ ] **Step 4: Verify typecheck/build and commit**

Run: `pnpm typecheck && pnpm build`
Expected: PASS. Commit:

```bash
git add src/features/characters src/features/library/AssetPicker.tsx src/app/nav.ts src/app/router.tsx src/styles/app.css
git commit -m "feat: add characters screen and editor"
```

---

### Task 6: Composer character picker, preview line, and hydration fetch

**Files:**
- Create: `src/features/create/CharacterPicker.tsx`
- Modify: `src/features/create/GenerationComposer.tsx`
- Modify: `src/features/create/CompilePreview.tsx`
- Modify: `src/features/create/WorkspacePage.tsx`
- Modify: `src/styles/app.css`

**Interfaces:**
- Consumes: `useResource`, `api`, `composer-logic` (`selectComposerCharacter`, `hydrateComposer`), `CharacterReferenceThumb`, `Character`, `CompileReport`.
- Produces: Character section in both Image/Video composers; `Character` section in preview; hydration that fetches `/api/characters` when reopening a generation.

- [ ] **Step 1: Implement `CharacterPicker`**

Props `{ kind, state, onStateChange }`. Load `GET /api/characters` with `useResource` on mount and show loading/error/retry states. With no characters and no selected/missing `characterId`: hint + `Link` to `/characters` ("Create a character"). Otherwise a labelled `<select>` (wrapped in `.control-group` with `setting-label` "Character") with `No character` (`value=""`) + each character name (value = id). On change call `onStateChange(selectComposerCharacter(state, characters.find(c => c.id === value) ?? null, kind))`. When `state.characterId` is set but missing from the loaded list, include a disabled/placeholder option at the current value with text `Character not found.`, show an alert/error line with the same text and a `Clear` button that calls `onStateChange(selectComposerCharacter(state, null, kind))`. When a character is selected, show the first-reference `CharacterReferenceThumb` (if `references[0]` exists), its description, a reference count (`No reference images — description only` or `n reference image(s)`), and the note "Reference images are attached when the selected model accepts them; otherwise the description is used."

- [ ] **Step 2: Wire composer, preview, and hydration**

Render `<CharacterPicker kind={kind} state={state} onStateChange={setState} />` in `GenerationComposer` after `<InputPicker .../>` and before the controls (`SettingsPanel`/`LookPicker`). In `CompilePreview` `ReportView`, when `report.character` exists add a section (e.g. before "Prompt-guided") with heading "Character" and a line `{report.character.name}: references ({report.character.referenceCount})` for `mode === 'references'` or `{report.character.name}: description only` for prompt mode. In `WorkspacePage`, change the pending state to `{ generation: GenerationView; characterIds: string[] | null } | null`: after loading `response.generation` via `fromGeneration`, if `typeof response.generation.intent.characterId === 'string' && response.generation.intent.characterId.length > 0`, fetch `GET /api/characters` (catch → `characterIds = []`; success → `characters.map(c => c.id)`); else `characterIds = null`. Store `{ generation: response.generation, characterIds }`; in the hydration effect destructure both, use `generation` as before, and pass `characterIds` as `hydrateComposer`'s fifth argument. Generations without a character use the normal path unchanged (`null` list preserves the absent id). Add picker/card styles (`characters__picker*`) to `app.css`.

- [ ] **Step 3: Verify typecheck/build and existing tests**

Run: `pnpm typecheck && pnpm build && node --test tests/frontend/character-logic.test.ts tests/frontend/composer-logic.test.ts`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/features/create/CharacterPicker.tsx src/features/create/GenerationComposer.tsx src/features/create/CompilePreview.tsx src/features/create/WorkspacePage.tsx src/styles/app.css
git commit -m "feat: pick characters in image and video composers"
```

---

### Task 7: Release 0.2.0, docs, QA, and tag

**Files:**
- Modify: `package.json`, `server/config.ts`, `shared/changelog.ts`, `CHANGELOG.md`, `README.md`, `src/features/settings/AboutPage.tsx`
- Modify version-pinning tests: `tests/integration/health.test.ts`, `tests/server/config.test.ts`, `tests/server/http.test.ts`, `tests/server/sync.test.ts`

- [ ] **Step 1: Bump version and release notes**

Set every pinned version to `0.2.0` (including all `0.1.1` occurrences in the four test files). Add a top `shared/changelog.ts` release `{ version:'0.2.0', date:'2026-12-29', title:'Open Field 0.2.0 — Characters', items:[...] }` describing Characters (save traits + refs, pick in Image/Video, automatic references or labeled description-only fallback) and the Prompt Enhance 2048-token cap fix. In `CHANGELOG.md`, replace the `Unreleased` section with `## 0.2.0 — 2026-12-29` carrying the Characters Added entry and the existing Prompt Enhance Fixed entry. Update `AboutPage` fallback to `0.2.0`.

- [ ] **Step 2: Update README**

Change `## What's in 0.1.1` to `## What's in 0.2.0`, add a Characters bullet (save a subject's traits and up to 10 reference images, optional default Look, pick in Image/Video, models receive refs or prompt guidance with preview labels/warnings), and update the version references in the release/backends notes to `0.2.0` while removing Characters from the "not part of" list. In the Roadmap, expand the Phase 2 line into per-feature items: check off `Characters` as shipped in `0.2.0`, leave Canvas, Audio, Lip Sync, and Recipes unchecked.

- [ ] **Step 3: Run the complete check suite**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`
Expected: all commands exit 0 with the full test suite passing. Fix any failures before continuing.

- [ ] **Step 4: Manual browser QA**

Run the built app against a temporary data directory/port (or the live server only after the owner agrees) and check desktop + 390px width: create/edit/delete a character with an upload; pick it in Image and Video; Preview request shows the Character line, prompt clause, injected inputs/request, and warnings; generate with Demo or a reference-capable connection; observe text-only description-only fallback; confirm mobile More sheet opens Characters and bottom tabs are unchanged. Record any fixes as follow-up commits; re-run checks after fixes.

- [ ] **Step 5: Commit, tag, and push**

```bash
git add package.json server/config.ts shared/changelog.ts CHANGELOG.md README.md src/features/settings/AboutPage.tsx tests/integration/health.test.ts tests/server/config.test.ts tests/server/http.test.ts tests/server/sync.test.ts
git commit -m "release: 0.2.0 characters"
git tag v0.2.0
git push origin main
git push origin v0.2.0
```
