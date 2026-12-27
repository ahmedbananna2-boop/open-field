# Provider-first model picker — Design

**Date:** 2026-12-27
**Status:** Proposed — awaiting user approval
**Area:** `src/features/create/ModelPicker.tsx`, `src/features/connections/connection-logic.ts`, `src/styles/app.css`, call sites, frontend tests
**Supersedes:** the single-list picker description in the Phase 1 plan (Task 15, `ModelPicker.tsx` bullet), where this document differs.

## Intent and why

On the Image page the Model popover mixes every model from every enabled connection into one list — text models next to image models, multiple connections sharing the name "Custom server", and search as the only way to cut through. The user asked for each provider to have its own list instead. The goal is to pick a provider with one tap and then pick one of only that provider's usable models, without hunting or typing.

## Goals

- Opening the picker starts on a **Providers** screen, not the full model list.
- A provider row opens that provider's **own model list**, with search inside it.
- Models are filtered to what the picker is for: image models on the Image page, video models on Video, chat models in Enhance prompt, image or video models for the Settings defaults.
- Provider rows distinguish same-named connections (host shown) and show how many usable models they have.
- Auto and Favorites remain reachable in one tap.

## Non-goals

- No backend, API, routing, discovery, or capability-inference changes.
- No renaming of connections and no change to Auto routing rules.
- No global search across providers; search lives only inside a provider list.
- No new dependencies.

## Anti-goals

- Kind-incompatible models must not be selectable on a page they cannot run on.
- Favorites must not be lost (they are stored in `settings.favoriteModels` and listed in Settings).
- Keyboard operation and focus return must not regress.

## Constraints

- One reusable `ModelPicker` serves the Image/Video composer, Prompt Enhance, and both Settings default-model fields; all keep working through the same component.
- Popover stays inside the current mobile width; reuse existing design tokens and `model-picker__*` styles where possible.
- Filtering/grouping logic stays pure and unit-testable with `node:test` (no DOM test harness exists).

## Approaches

1. **Provider first, then its models (drill-down) — chosen.** Two screens inside the existing popover: Providers list, then that provider's filtered model list with back button and search. Trade-off: two taps to reach a model in another provider; gains short lists, kind filtering, and room for a host subtitle.
2. **Provider tabs across the top of the popover.** One tap fewer, but sideways-scrolling chips on a phone and fiddlier tab/tabpanel keyboard semantics.
3. **Separate Provider and Model dropdowns side by side.** Most literal and discoverable, but adds a second field in the composer and both Settings defaults and complicates Auto mode.

The user picked approach 1.

## Design

### Props and filtering

- `ModelPicker` adds one optional prop: `kind?: 'image' | 'video'`.
- Call sites: `GenerationComposer` passes `kind={kind}`; Settings "Default Image model" passes `kind="image"` and "Default Video model" passes `kind="video"`; `PromptEnhance` keeps `chatOnly` (no `kind`).
- Usable models for a picker:
  - `chatOnly`: models with a `chat` descriptor (as today).
  - `kind === 'image' | 'video'`: models whose descriptor has that section, matching Auto routing's capability check.
  - Disabled connections are hidden, `includeDemo: false` still hides Demo, empty groups are dropped.
  - `compatible` still marks a row disabled with its reason; disabled rows stay visible in the model list, as today.
- Filters are implemented in the pure grouping logic (`groupModelOptions` gains `kind`), so provider counts, favorites, and model rows all use the same set.

### Providers screen (first view)

- Opening the picker always shows this screen with an empty query and reset active row.
- Contents in order:
  1. **Auto** row, only when `allowAuto && !chatOnly`, with the existing `autoHint` as secondary line and a check when the current target is Auto.
  2. **Favorites** row, only when at least one favorite model passes the current filter; opens a "Favorites" model list (same row design, starred models across providers).
  3. One row per connection with at least one usable model, in connection order: connection name, adapter Demo badge where applicable, a subtitle with the host from `baseUrl` and model count (e.g. `gen.pollinations.ai · 6 image models`; count wording follows the active filter, pluralised), and a chevron. A check marks the provider of the currently pinned target.
- No search input on this screen. Empty state stays "No models available yet. Sync a connection first."
- Row labels use the connection name and host, not an adaptor badge, so three connections named "Custom server" remain distinguishable.

### Provider model screen

- Header: **Back** button to Providers, the provider name (or "Favorites"), Demo badge if applicable, and a subtitle with the model count.
- Search input ("Search models…") filters only this list, case-insensitively over display name, model id, and provider name, same matcher as today.
- Rows match today's model rows: display name, mono model id, disabled reason if any, selected check, and the star toggle that pins/unpins a favorite.
- Choosing an enabled model pins it (`{ mode: 'pinned', connectionId, modelId }`) and closes the picker.
- If live data removes the open provider (connection disabled or models cleared), the picker falls back to the Providers screen.

### Keyboard and focus

- Providers screen: Arrow Up/Down/Home/End move the active row, Enter/Space opens the active row (provider, Favorites, or Auto selects and closes), Escape closes.
- Model screen: Arrow keys/Home/End/Enter operate the visible model rows, Escape goes back to Providers, typing focuses/runs search; focus moves to the search input when the screen opens.
- Closing, selecting Auto, or choosing a model returns focus to the trigger as today. Clicking outside still closes the whole popover; changing screens clears the query and active index.

### Trigger

Unchanged: shows `Auto` or `Provider / Model display name`, caption with Auto hint, model id, or base URL; disabled when there are no options.

## What's left to the builder

- Implement the two screens, back navigation, kind filter, provider-row helper (host + count wording), and styles.
- Add pure-logic tests for kind/chat filtering, provider omission and counts, host/subtitle wording, favorites filtering, and `groupModelOptions` `kind`.
- Browser QA on desktop and mobile with Demo plus at least one non-Demo provider: provider list, drill-down, back, search inside provider, Auto, Favorites, Settings defaults, Enhance prompt, keyboard Escape/Enter, focus return. Fix visual/accessibility issues found.
