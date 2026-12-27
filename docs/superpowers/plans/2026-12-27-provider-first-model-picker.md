# Provider-First Model Picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every model picker open on a Providers screen and drill into one provider's filtered, searchable model list.

**Architecture:** Extend the pure grouping logic with a capability `kind` filter, add a tiny pure module for provider-row labels, then turn the shared `ModelPicker` popover into two screens (Providers → provider/Favorites model list). Image/Video composer, Settings defaults, and Prompt Enhance keep using the same component.

**Tech Stack:** React 19, TypeScript, lucide-react icons, plain CSS, `node:test` for pure logic.

**Spec:** `docs/superpowers/specs/2026-12-27-provider-first-model-picker-design.md`

## Global Constraints

- No backend, API, routing, discovery, or capability-inference changes; no new dependencies.
- One shared `ModelPicker` serves Image/Video composer, Prompt Enhance, and both Settings default-model fields.
- Filtering lives in `groupModelOptions`: `chatOnly` keeps `descriptor.chat`; `kind: 'image' | 'video'` keeps `descriptor.image` / `descriptor.video`; disabled connections and empty groups are dropped; `includeDemo: false` hides Demo; `compatible` still disables rows with a reason.
- Provider row subtitle: host from `baseUrl` (empty for Demo or unparseable URLs) plus count wording — `N image model(s)`, `N video model(s)`, `N chat model(s)`, or `N model(s)` — joined with ` · `, e.g. `gen.pollinations.ai · 6 image models`.
- Screen flow: opening always shows **Providers**; **Escape** in a model screen goes back to Providers, **Escape** on Providers closes and returns focus to the trigger.
- Exact copy: `Providers`, `Favorites`, `Auto`, `Search models…`, `No models match your search.`, `No favorite models.`, `No models available yet. Sync a connection first.`; back-button accessible name `Back to providers`.

## Review Focus

1. A provider with only text models must not appear on the Image page (and must appear in Enhance prompt); with Auto off and no matching provider the trigger stays disabled — Task 1 kind tests, Task 2 QA.
2. Same-named connections ("Custom server" ×3) and empty/unparseable `baseUrl` must render distinguishable rows without throwing — Task 1 `providerHost`/`providerSubtitle` tests, Task 2 QA.
3. Live data disabling/removing the provider whose list is open must fall back to Providers instead of showing a dead list — Task 2 fallback logic and QA.
4. Keyboard-only flow: arrows/Enter/Home/End on both screens; Escape in a model list returns to Providers (not close); Enter on the Back button goes back without selecting the active row; focus lands in search/list and returns to the trigger on close — Task 2 QA.
5. Unpinning the last favorite inside Favorites shows `No favorite models.`; a `compatible`-disabled row cannot be chosen and shows its reason — Task 1 favorites-only-matching test, Task 2 QA.

---

### Task 1: Picker filtering and provider-row helpers (pure logic)

**Files:**
- Modify: `src/features/connections/connection-logic.ts`
- Create: `src/features/create/model-picker-logic.ts`
- Test: `tests/frontend/connection-logic.test.ts`, `tests/frontend/model-picker-logic.test.ts`

**Interfaces:**
- Consumes: `Connection`, `ModelDescriptor`, `ModelRecord`, `GenerationKind` from `shared/types.ts`; existing `ModelOptionGroup` / `GroupModelOptionsSettings` in `connection-logic.ts`.
- Produces:
  - `GroupModelOptionsSettings.kind?: GenerationKind`
  - `modelMatchesFilter(descriptor: ModelDescriptor, filter: { chatOnly?: boolean; kind?: GenerationKind }): boolean`
  - `groupModelOptions(connections, modelsByConnection, options): ModelOptionGroup[]` (existing signature, now honours `kind`)
  - `src/features/create/model-picker-logic.ts`:
    - `export interface ProviderFilter { chatOnly?: boolean; kind?: GenerationKind }`
    - `providerHost(connection: Pick<Connection, 'baseUrl' | 'adapter'>): string`
    - `modelCountLabel(count: number, filter: ProviderFilter): string`
    - `providerSubtitle(connection: Pick<Connection, 'baseUrl' | 'adapter'>, modelCount: number, filter: ProviderFilter): string`

- [ ] **Step 1: Write the failing tests**

Append to `tests/frontend/connection-logic.test.ts` (uses its existing `connection` / `record` helpers):

```ts
test('groupModelOptions filters by picker kind and keeps favorites only on matching models', () => {
  const alpha = connection({ id: 'con_alpha', name: 'Alpha' });
  const textOnly = connection({ id: 'con_text', name: 'Text only' });
  const modelsByConnection: Record<string, ModelRecord[]> = {
    con_alpha: [
      record(
        { connectionId: 'con_alpha', modelId: 'chat-1', chat: { tools: true } },
        { connectionId: 'con_alpha', modelId: 'chat-1' },
      ),
      record(
        { connectionId: 'con_alpha', modelId: 'image-1', image: { generate: true } },
        { connectionId: 'con_alpha', modelId: 'image-1' },
      ),
      record(
        { connectionId: 'con_alpha', modelId: 'video-1', video: { textToVideo: true } },
        { connectionId: 'con_alpha', modelId: 'video-1' },
      ),
    ],
    con_text: [
      record(
        { connectionId: 'con_text', modelId: 'chat-2', chat: {} },
        { connectionId: 'con_text', modelId: 'chat-2' },
      ),
    ],
  };

  const images = groupModelOptions([alpha, textOnly], modelsByConnection, {
    kind: 'image',
    favorites: ['con_alpha::image-1', 'con_alpha::chat-1'],
  });
  assert.deepEqual(images.map((group) => group.connection.id), ['con_alpha']);
  assert.deepEqual(images[0]!.models.map((option) => option.record.modelId), ['image-1']);
  assert.equal(images[0]!.models[0]!.favorite, true);

  const videos = groupModelOptions([alpha, textOnly], modelsByConnection, { kind: 'video' });
  assert.deepEqual(videos.map((group) => group.connection.id), ['con_alpha']);
  assert.deepEqual(videos[0]!.models.map((option) => option.record.modelId), ['video-1']);

  const chat = groupModelOptions([alpha, textOnly], modelsByConnection, { chatOnly: true });
  assert.deepEqual(chat.map((group) => group.connection.id), ['con_alpha', 'con_text']);
  assert.deepEqual(chat[0]!.models.map((option) => option.record.modelId), ['chat-1']);
});
```

Create `tests/frontend/model-picker-logic.test.ts`:

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  modelCountLabel,
  providerHost,
  providerSubtitle,
} from '../../src/features/create/model-picker-logic.ts';

test('providerHost returns the URL host and blanks Demo or unparseable base URLs', () => {
  assert.equal(
    providerHost({ adapter: 'openai', baseUrl: 'https://gen.pollinations.ai/v1' }),
    'gen.pollinations.ai',
  );
  assert.equal(
    providerHost({ adapter: 'openai', baseUrl: 'http://localhost:1234/v1' }),
    'localhost:1234',
  );
  assert.equal(providerHost({ adapter: 'demo', baseUrl: 'demo://local' }), '');
  assert.equal(providerHost({ adapter: 'openai', baseUrl: '' }), '');
  assert.equal(providerHost({ adapter: 'openai', baseUrl: 'not a url' }), '');
});

test('modelCountLabel uses the active filter unit with singular/plural wording', () => {
  assert.equal(modelCountLabel(1, { kind: 'image' }), '1 image model');
  assert.equal(modelCountLabel(6, { kind: 'image' }), '6 image models');
  assert.equal(modelCountLabel(2, { kind: 'video' }), '2 video models');
  assert.equal(modelCountLabel(5, { chatOnly: true }), '5 chat models');
  assert.equal(modelCountLabel(1, {}), '1 model');
  assert.equal(modelCountLabel(0, {}), '0 models');
});

test('providerSubtitle joins host and count, omitting a blank host', () => {
  const openai = { adapter: 'openai' as const, baseUrl: 'https://gen.pollinations.ai/v1' };
  const demo = { adapter: 'demo' as const, baseUrl: 'demo://local' };
  assert.equal(
    providerSubtitle(openai, 6, { kind: 'image' }),
    'gen.pollinations.ai · 6 image models',
  );
  assert.equal(providerSubtitle(demo, 3, { kind: 'image' }), '3 image models');
  assert.equal(providerSubtitle({ adapter: 'openai', baseUrl: 'nope' }, 2, {}), '2 models');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/frontend/connection-logic.test.ts tests/frontend/model-picker-logic.test.ts`
Expected: FAIL — the new test file cannot resolve `model-picker-logic.ts`, and the kind test keeps chat/video models.

- [ ] **Step 3: Implement the helpers**

- In `connection-logic.ts`: add `kind?: GenerationKind` to `GroupModelOptionsSettings` (import the type from `shared/types.ts`). Add
  `export function modelMatchesFilter(descriptor: ModelDescriptor, filter: { chatOnly?: boolean; kind?: GenerationKind }): boolean`
  returning `Boolean(descriptor.chat)` when `filter.chatOnly`, else `Boolean(descriptor.image)` for `kind === 'image'`, `Boolean(descriptor.video)` for `kind === 'video'`, else `true`. Replace the inline `chatOnly` filter in `groupModelOptions` with `listed.filter((record) => modelMatchesFilter(record.descriptor, options))`.
- Create `model-picker-logic.ts`:
  - `providerHost`: return `''` when `adapter === 'demo'`; else parse `baseUrl` with `new URL` and return `url.host` (empty string on throw or empty host).
  - `modelCountLabel`: unit is `chat` when `filter.chatOnly`, else `image`/`video` for `filter.kind`, else no unit; return `${count} ${unit ? `${unit} ` : ''}model${count === 1 ? '' : 's'}`.
  - `providerSubtitle`: join `[providerHost(connection), modelCountLabel(modelCount, filter)].filter((part) => part.length > 0)` with `' · '`.

- [ ] **Step 4: Run the tests and typecheck to verify they pass**

Run: `node --test tests/frontend/connection-logic.test.ts tests/frontend/model-picker-logic.test.ts && pnpm typecheck`
Expected: all tests pass, typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add src/features/connections/connection-logic.ts src/features/create/model-picker-logic.ts tests/frontend/connection-logic.test.ts tests/frontend/model-picker-logic.test.ts
git commit -m "feat: add provider-first model picker helpers"
```

---

### Task 2: Two-screen picker UI, kind wiring, styles, and browser QA

**Files:**
- Modify: `src/features/create/ModelPicker.tsx`, `src/features/create/GenerationComposer.tsx`, `src/features/settings/SettingsPage.tsx`, `src/styles/app.css`
- Not modified: `src/features/create/PromptEnhance.tsx` (keeps `chatOnly`)
- Test: browser QA only (no DOM test harness); existing unit tests must stay green.

**Interfaces:**
- Consumes Task 1: `groupModelOptions(..., { kind, chatOnly, compatible, favorites, includeDisabled, includeDemo })`, `providerSubtitle(connection, count, { chatOnly, kind })`, `modelCountLabel(count, { chatOnly, kind })`.
- Produces: `ModelPickerProps.kind?: GenerationKind`; `ModelSection` in `GenerationComposer` accepts and forwards `kind: GenerationKind`.

- [ ] **Step 1: Rebuild `ModelPicker` as two screens**

- Add `kind?: GenerationKind` to `ModelPickerProps`; pass `kind` into `groupModelOptions`. Add lucide icons `ChevronLeft`, `ChevronRight` alongside the existing `Check`, `ChevronDown`, `Search`, `Star`.
- Replace the single `entries` model with:
  - `type PickerScreen = { kind: 'providers' } | { kind: 'favorites' } | { kind: 'connection'; connectionId: string }`, state initialized to `{ kind: 'providers' }`, reset to providers whenever the picker opens (`openPicker` also clears `query` and `activeIndex`).
  - Derive `favoriteRows = rows.filter((row) => row.option.favorite)` and `activeGroup` from `screen`, with `effectiveScreen` falling back to `{ kind: 'providers' }` when `screen` names a connection no longer in `groups`.
  - Providers-screen entries in order: `Auto` (only when `allowAuto && !chatOnly`, same hint/check styling and `model-picker__option--auto` class as today), `Favorites` row (only when `favoriteRows.length > 0`; star icon, subtitle `modelCountLabel(favoriteRows.length, { chatOnly, kind })`, `Check` when the pinned target is a favorite), then one row per group: connection name, Demo badge when `adapter === 'demo'`, subtitle `providerSubtitle(group.connection, group.models.length, { chatOnly, kind })`, `Check` when `value.mode === 'pinned' && value.connectionId === group.connection.id`, and a trailing `ChevronRight` with class `model-picker__row-chevron`.
  - Model-screen entries: for `connection`, that group's `models` mapped to `PickerRow` (current `connectionName`/`connectionAdapter` mapping); for `favorites`, `favoriteRows`; then filter by `rowMatches(row, normalizedQuery)` (unchanged matcher). Screen title is the connection name or `Favorites`, plus Demo badge when applicable; subtitle is `modelCountLabel(screenRowsBeforeQuery.length, { chatOnly, kind })`.
- Popover layout:
  - Providers screen: no search box; one `<div className="model-picker__list" role="listbox" id={listboxId} aria-label={ariaLabel} tabIndex={-1} ref={listRef}>` containing the rows above (role `option`, `aria-selected` as described, `tabIndex={-1}` buttons, active class on `activeIndex`, `onMouseEnter` sets active). Empty state keeps `No models available yet. Sync a connection first.`
  - Model screen: header block (`model-picker__header`) with back button (`model-picker__back`, `aria-label="Back to providers"`, `ChevronLeft` + text `Providers`) and `model-picker__title` + `model-picker__subtitle`; then the existing search box (`Search models…`, `aria-label="Search models"`, typing resets `activeIndex` to 0); then the listbox of model rows rendered exactly like today's model rows (display name, Demo badge only in provider header, mono model id, disabled reason, selected check, star toggle). Empty state: `No favorite models.` when Favorites has no rows, else `No models match your search.` when the query is non-empty, else the existing no-models message. Remove `sectionLabel`, `connectionNameById`, and the `.model-picker__section` rendering.
- Navigation and focus:
  - Activating a provider/Favorites row calls `goToScreen(next)` (`setScreen`, clear `query`, `setActiveIndex(0)`); Auto selects `{ mode: 'auto' }` and closes; a model row selects `{ mode: 'pinned', connectionId, modelId }` and closes; disabled rows do nothing.
  - `listRef` (`HTMLDivElement`) focused when open on the providers screen; `searchRef` focused when open on a model screen (effect keys on `open` plus screen identity so typing does not refocus). Add `tabIndex={-1}` to the list so it can receive focus.
  - `handleKeyDown` on the popover: ArrowUp/Down/Home/End move `activeIndex` among selectable entries for the current screen; Enter activates the active entry; Escape calls `goToScreen({ kind: 'providers' })` on a model screen (no close) and `closePicker(true)` on providers. Ignore Enter when `event.target` is inside `.model-picker__back` so the button's native click only goes back. Keep click-outside close and trigger toggle/disabled behavior unchanged.
  - Trigger label/caption/chevron markup stays untouched.

- [ ] **Step 2: Wire `kind` at the call sites**

- `GenerationComposer.tsx`: add `kind: GenerationKind` to `ModelSectionProps` (import the type), destructure it in `ModelSection`, pass `kind={kind}` to `<ModelPicker>`, and pass `kind={kind}` when rendering `<ModelSection>`.
- `SettingsPage.tsx`: pass `kind="image"` to the Default Image model picker and `kind="video"` to the Default Video model picker.
- Leave `PromptEnhance.tsx` as is (`chatOnly` only).

- [ ] **Step 3: Add styles in `src/styles/app.css`**

Next to the existing `.model-picker__*` rules add rules using existing tokens: `.model-picker__header` (column flex, small gap, padding), `.model-picker__back` (inline flex, min-height 36px, sage text, 8px radius, transparent background, hover/focus-visible states), `.model-picker__title` (13.5px, 600 weight, paper color, inline flex with 6px gap, `overflow-wrap: anywhere`), `.model-picker__subtitle` (11px, sage), `.model-picker__row-chevron` (flex none, sage), and `.model-picker__row-icon` (flex none, sage) for the Favorites row icon. Do not reuse `.model-picker__chevron` inside rows because `.model-picker--open .model-picker__chevron` rotates it. Keep popover width/max-height and `.model-picker__list` scrolling intact.

- [ ] **Step 4: Run checks**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`
Expected: lint 0 errors (existing warnings allowed), typecheck 0, all tests pass (426 expected: 422 + 4 new tests), build succeeds.

- [ ] **Step 5: Browser QA on a temp server (desktop 1440×900 and mobile 390×844)**

Start a temp server on an unused port with a temp `OPENFIELD_DATA_DIR`; seed Demo plus a Custom connection pointing at a local stub `/v1/models` exposing at least one image model (`black-forest-labs/flux.1-schnell`, display name `FLUX.1 Schnell`), one video model, and one chat-only model, then Sync. Verify:

- Image page Model opens on Providers with Auto, Favorites (when starred), and only providers that have image models; each provider row shows host + image model count; chat-only provider absent.
- Opening Pollinations or the stub provider shows only its image models, back button returns to Providers, search filters within the provider, choosing a model updates the trigger and closes.
- Auto shows its resolved hint and check; star/unstar works; Favorites row opens a list of only starred matching models; unpinning the last one shows `No favorite models.`
- Keyboard: Arrow/Enter through providers, Enter on Back returns to Providers without picking a row, Escape in a model list returns to Providers, Escape on Providers closes with focus back on the trigger.
- Settings Default Image/Video pickers show only image/video models respectively; Enhance prompt picker lists chat models by provider.
- Disabling the open provider from another tab falls back to Providers; long names/hosts do not overflow at 390px.
- Fix any issue found, then re-run Step 4.

- [ ] **Step 6: Commit**

```bash
git add src/features/create/ModelPicker.tsx src/features/create/GenerationComposer.tsx src/features/settings/SettingsPage.tsx src/styles/app.css
git commit -m "feat: make the model picker provider-first"
```
