# Characters (Phase 2, slice 1) — Design

**Date:** 2026-12-29
**Status:** Proposed — awaiting user approval
**Area:** `server/` (migration, characters store/routes, compiler, assets), `shared/types.ts`, `src/features/characters/`, `src/features/create/`, `src/app/`
**Part of:** Phase 2, slice 1 of 5 (Characters → Canvas → Audio → Lip Sync → Recipes)

## Intent and why

Keep the same subject across image and video generations instead of re-describing them (or uploading the same faces) every time. A user saves a character once — name, traits, and reference images — then picks it in the Image or Video composer. The server attaches its reference images and adds a consistency clause to the prompt. When the chosen model cannot use reference images, the character still works from its written description, and the app says so plainly.

## Goals

- Create, edit, and delete characters with a name, description/traits, 1–10 reference images (from the Library or uploaded in place), and an optional default look.
- Pick a character in the Image and Video composers; it is sent as `characterId` on the intent.
- Server-side injection in the same `prepareGeneration` path used by preview and generation: reference inputs for models that accept them, a consistency clause in the final prompt, and honest degradation to description-only otherwise.
- The compiler report records how the character was applied (`references` or `prompt`), and warnings explain any fallback or capped references.
- Characters screen at `/characters` in the primary navigation and the mobile More sheet.
- Release as `0.2.0` (also picks up the unreleased Prompt Enhance budget fix).

## Non-goals

- No model training, fine-tuning, embeddings, face detection, or identity scoring.
- No Canvas/Audio/Lip Sync/Recipes work in this slice.
- No character support in Prompt Enhance, and no per-character voice.
- No auto-routing change to prefer reference-capable models; no bulk import/export.
- No new dependencies and no network in tests.

## Anti-goals

- Do not mutate the user's typed prompt; the character clause lives only in the compiled final prompt.
- Do not silently ignore a selected character: the report always says whether references or description-only were used.
- Must not break existing intents that omit `characterId`: compile output, stored intent shape, and reports stay byte-for-byte compatible.
- Do not leave dangling references that crash character reads or generations when a Library asset is deleted.

## Constraints

- Local-first, offline tests (fake providers), existing error envelope, `node:test`, pure logic in testable modules.
- No DOM test harness; UI behavior gets pure-logic tests plus manual browser QA.
- Preview (`/api/compile/preview`) and generation (`POST /api/generations`) go through `prepareGeneration`/`compileGeneration`, so both must show identical character handling.
- Reference images are existing Library `image` assets, identified by asset ID. No files are copied.
- Reuse `AssetPicker` (it already supports search and image upload) and existing dialog/panel styles.

## Approaches

1. **Server-side expansion in `prepareGeneration` before compile — chosen.** The intent carries `characterId`; the server loads the character, chooses references vs description-only for the resolved model, passes the character's reference inputs to the compiler, and composes the clause. Trade-off: touches the compiler/service and the runner (which now loads inputs from the compiled report), but every caller (UI, preview, API, future recipes/studios) gets identical behavior and labels.
2. **Client-side expansion in the composer.** The UI loads the character, appends its reference asset IDs to `inputs` and adds the clause to the prompt it sends. Trade-off: far less server work, but it mutates the user's prompt, duplicates degradation rules in the UI, and API/other clients behave differently. Rejected.
3. **Prompt-preset characters only.** Store name + traits and rely on the clause everywhere. Trade-off: trivial, but ignores reference images, which is the main reason characters exist. Rejected.

For reference storage, raw Library asset IDs win over copying files into a character folder: no duplicate media, existing thumbnails/upload work, and deleting the asset is handled by pruning.

## Design

### Data model

Migration v2 adds:

```sql
CREATE TABLE characters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  reference_asset_ids_json TEXT NOT NULL DEFAULT '[]',
  default_look_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

- IDs use the existing `newId('char')`.
- `reference_asset_ids_json` stores unique asset IDs in display order (first is the card thumbnail).
- No foreign key on the array. When `DELETE /api/assets/:id` succeeds, prune that ID from every character's list (a character may end up with zero references and then acts as description-only).

### Shared types

```ts
export interface CharacterReference {
  assetId: string;
  name: string;
  url: string; // /api/assets/<id>/file, same as AssetView.url
}

export interface Character {
  id: string;
  name: string;
  description: string;
  referenceAssetIds: string[];
  references: CharacterReference[]; // existing image assets only, stored order
  defaultLookId: string | null;
  createdAt: string;
  updatedAt: string;
}
```

- `GenerationIntent` gains optional `characterId?: string`.
- `PromptGuided` gains `'character'`.
- `CompileReport` gains optional `character?: { id: string; name: string; mode: 'references' | 'prompt'; referenceCount: number }`. Omitted when no character was used.
- `ComposerState` gains `characterId: string | null` (initial `null`).

### API

New `server/stores/characters.ts` and `server/routes/characters.ts`, registered in `server/app.ts`; same envelope and unknown-field rejection as folders.

| Route | Result |
| --- | --- |
| `GET /api/characters` | `200 { characters }`, `created_at ASC, rowid ASC` |
| `GET /api/characters/:id` | `200 { character }`, else `404 not_found` |
| `POST /api/characters` | `201 { character }` |
| `PATCH /api/characters/:id` | `200 { character }`, partial update |
| `DELETE /api/characters/:id` | `204`, else `404 not_found` |

Validation (400 `invalid_request` with a specific message):

- `name`: string, control characters stripped, trimmed, 1–80 characters.
- `description`: string, trimmed, 1–2000 characters (required, so description-only fallback is meaningful). Every run of whitespace — including newlines and tabs — collapses to one space before trimming, so storage and the prompt clause always hold a single canonical line; the client helper mirrors this.
- `referenceAssetIds`: array of 1–10 unique strings; every ID must exist and be an image asset. Required on create; on update, validated the same way when present. The edit dialog always sends the full list, so editing a character that lost all its references (pruned on asset deletion) requires adding at least one reference image before Save unlocks — the dialog says so inline.
- `defaultLookId`: omitted/`null`, or a known built-in look id (`LOOKS_BY_ID`). Setting any other value is rejected. Default look is a composer convenience (see below), not a compiler default.

### Generation intent and compiler

- `validateIntent` / `assertIntentShape`: when `characterId` is present it must be a string; trim it and keep it only when non-empty. It does not change capability validation, so auto-routing and pinned-model validation behave exactly as without a character.
- `prepareGeneration` loads the character after resolving the target (missing character → `404 not_found`, "Character not found."). It then decides how to apply the character for the resolved descriptor:

Let the character's *available references* be its stored reference assets that still exist as image assets in the Library, in stored order. Compare them with the caller's explicit reference inputs:

- **present**: character references whose asset ID is already among the caller's inputs. They count as attached, do not consume new slots, and are never duplicated.
- **to add**: the remaining available references, capped to the free slot count (`max` minus the caller's explicit reference inputs). Missing asset rows/files are skipped rather than failing the generation.

| Model can take references? | Inputs | Result |
| --- | --- | --- |
| No (image has no `edit.references` with `max > 0`; video has `referenceToVideo === false` or `maxReferenceImages` ≤ 0) | any | **prompt** mode |
| Yes, but the caller supplied `first_frame`/`last_frame` inputs (video) | frames present | **prompt** mode (frames and references cannot mix) |
| Yes | `present.length + toAdd.length > 0` and, for image edit with `min`, total explicit refs + `toAdd.length` ≥ `min` | **references** mode, `referenceCount = present.length + toAdd.length` |
| Yes | no character references are present or fit (no available refs, no free slots, or `min` cannot be met) | **prompt** mode |

- In **references** mode the `to add` images are appended as extra `{ assetId, role: 'reference' }` inputs after the caller's own inputs, and all references (caller's plus character's) appear in `report.inputs` and the request preview. They are **not** written back into the normalized intent's `inputs`: the stored intent keeps only the caller's inputs plus `characterId`. `compileGeneration` receives the character context and builds the full effective input list for validation/composition internally, returning the original normalized intent.
- The job runner loads an execution's inputs from the stored `compiled.inputs` (the report's input list) instead of `intent.inputs`. For existing generations the two lists are identical, so behavior is unchanged; retries reuse the stored report and keep working if the character was edited or deleted later (missing asset files still fail as today).
- The user's `prompt` stays as typed. `composePrompt` inserts one clause after the base prompt and before `Style:`:
  - references mode: `The subject matches the reference images of <name>: <description>.`
  - prompt mode: `Keep the subject consistent with the character <name>: <description>.`
  - Description is trimmed and normalized to a single trailing period the same way control phrases are (`ensureSentence`).
- `promptGuided` adds `'character'` only in prompt mode. `report.character` is `{ id, name, mode, referenceCount }` where `referenceCount` is the number of character images actually attached (0 in prompt mode).
- Warnings:
  - Prompt mode: `Character "<name>" is applied through prompt guidance for <displayName>: <reason>.` Reasons: no reference input support, reference slots already in use / frames present, model minimum not met, character has no reference images left.
  - References mode with capped images (`referenceCount` below the number of available references): `Character "<name>" has <total> reference image(s); <displayName> accepts <capacity> with the current inputs — using <used> of them.`
  - References mode without capping adds no warning. Character references already present in the caller's inputs count as used and never trigger a "slots in use" warning on their own.
- Pre-existing reports without `character` are still valid. Compile preview calls the same path, so the report's inputs, final prompt, mode, and warnings match what generation submits.

### Composer (Image and Video)

- `ComposerState.characterId` is set by a Character control in `GenerationComposer`; `composerEstimate` includes `characterId` only when non-null.
- A `CharacterPicker` section (shown on both Image and Video):
  - Loads `GET /api/characters` on mount. With no characters, shows a short hint and link to `/characters`.
  - Otherwise a labelled select (`No character` plus each name) and, when one is selected, its thumbnail, description, and reference count. A note says references are attached when the selected model accepts them, otherwise the description is used.
  - A selected character that was deleted server-side surfaces the server's "Character not found." error as the existing inline error/toast; the user can pick another or clear.
- Default look behavior (decided call): when a character with a `defaultLookId` valid for the current kind is selected, the composer sets `lookId` to it, visibly updating the Look chips; the user can still pick another look or `No look` afterwards. Clearing the character leaves the chosen look alone. The server does not apply default looks implicitly.
- Reopening a generation in Image/Video ("open in" hydration) restores the prompt, controls, target, the caller's own inputs, and `characterId` — character references never appear as user-attached inputs because they are not stored in `intent.inputs`. If the character no longer exists in the fetched characters list, hydration drops `characterId` (the rest stays usable) rather than surfacing a "Character not found." error.
- `CompilePreview` shows a Character line when `report.character` exists: name, `references (<n>)` or `description only`, which exposes prompt-mode fallback next to the prompt-guided list.

### Characters screen and navigation

- New `/characters` route (lazy page) and nav item `Characters` with a `Users` icon in `placement: 'primary'`, `more: true` (desktop sidebar; mobile More sheet), after Video. Mobile bottom tabs stay Home, Image, Video, Library.
- `CharactersPage`:
  - Header "Characters", subtitle about keeping a subject consistent, primary "New character" button.
  - Cards/rows showing thumbnail (first reference), name, truncated description, reference count ("3 reference images" / "No reference images — description only"), default look name when set, and Edit/Delete actions.
  - Empty state explains the feature and offers "New character".
  - Loads via `useResource`; reloads after each mutation. Delete asks for confirmation, noting existing generations keep their media and prompts.
- `CharacterDialog` (create/edit):
  - Name input, description textarea with a hint to describe age, hair, build, clothing, distinguishing features.
  - Reference images list: thumbnails with remove; "Add reference" opens `AssetPicker` (image-only, includes search and upload); duplicates ignored; stops at 10 with a hint.
  - Default look select: None plus built-in looks.
  - Save button disabled until client-side validation passes (same rules as the server); server errors shown inline.
- Uses existing panel, dialog, chip, grid, and thumbnail patterns with a few `characters__*` styles.

### Release

- Bump `0.2.0` in `package.json`, `server/config.ts`, `shared/changelog.ts` (adds the Characters entry; carries over the unreleased Prompt Enhance budget fix), `AboutPage` fallback, and tests that pin the version.
- README: add Characters to the feature list and split the Phase 2 roadmap line into per-feature items, ticking Characters.
- Tag `v0.2.0` and push after checks are green.

## Tests and QA

- `tests/server/characters.test.ts`: CRUD, ordering, unknown fields, name/description/refs/look validation, 404s, delete, asset deletion pruning, 0-reference character read.
- `tests/server/characters-compile.test.ts` (or additions to `tests/server/compile.test.ts`): preview and generation with a fake provider for references mode (prompt clause + injected inputs + provider receives the edit request), prompt-mode fallback on a text-only model, capping warning, shared slots with explicit references, full slots, image minimum not met, video references mode, video frame conflict, missing character 404, zero-reference character, and unchanged behavior without `characterId`.
- `tests/compiler/compile.test.ts` / prompts tests: clause placement and `promptGuided: ['character']` only in prompt mode; no `character` report field when unused.
- `tests/frontend/character-logic.test.ts`: character form validation helpers (including whitespace collapse and the zero-reference edit block), reference add/dedupe/cap, default-look application on selection, intent includes `characterId` only when selected, and hydration keeps/drops `characterId` based on availability.
- Full `pnpm lint && pnpm typecheck && pnpm test && pnpm build` green.
- Manual browser QA (live server, desktop + phone width): create/edit/delete with upload; pick in Image and Video; Preview request shows character line, clause, and warnings; generate through Demo or Pollinations; text-only fallback visible; mobile More sheet navigation.

## What's left to the builder

- Implement migration v2, store, routes, asset pruning, shared types, service/compiler changes, the runner's switch to `compiled.inputs`, prompt clause wording as above, and SSE-free refresh behavior.
- Build the Characters page/dialog and composer Character section, wire nav/route, add styles, show character info in CompilePreview, and make hydration restore/drop `characterId` as described.
- Write the tests listed, update README/changelog/version, run checks and browser QA, and fix issues found.
