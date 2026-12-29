# Changelog

All notable changes to Open Field are documented in this file.

## 0.2.0 — 2026-12-29

### Added

- **Characters** — save a subject once with a name, description, up to 10
  Library reference images, and an optional default Look, then pick it in the
  Image and Video composers. Models that accept reference images receive the
  character's references (capped to the available slots); other models apply the
  description through labeled prompt guidance. The request preview shows the
  character mode and any fallback or capping warnings.

### Fixed

- Prompt Enhance now caps the chat request at 2048 completion tokens, so
  credit-limited providers such as OpenRouter no longer reject the call for
  reserving a model's full output window (shown as a 402 error).

## 0.1.1 — 2026-12-27

### Added

- **Provider-first model picker** — choosing a model now opens your providers
  first (Auto, Favorites when you have any, then each enabled provider with its
  host and model count), then that provider's own kind-filtered model list with
  search, favorites, and a Back control. Arrow keys, Home/End, Enter/Space, and
  Escape work across both screens.

### Fixed

- Image, Video, and Settings default pickers only list providers and models
  that match the workspace kind (image, video, or chat for Prompt Enhance).
- Uploads from the Android WebView no longer fail: picked files are read into
  memory before sending, with a clear `file_unreadable` error when a file
  cannot be read.

## 0.1.0 — 2026-12-26

First public release: Phase 1 — Foundation & Core Generation.

### Added

- **Image workspace** — text-to-image generation and reference-based edits with
  24 built-in Looks, a 16-move camera vocabulary, aspect/ratio and count
  controls where the model supports them, and Prompt Enhance.
- **Video workspace** — short video generation through OpenRouter or Demo with
  camera moves, first/last-frame and reference-image inputs.
- **Connections** — connection templates for LM Studio, llama.cpp, Ollama,
  stable-diffusion.cpp server, OpenRouter, OpenAI-compatible gateways, and
  one-click Demo mode; test, model sync, and per-model capability overrides
  that survive re-sync.
- **Capability-aware compiler** — validates an intent against the selected
  model's capabilities, compiles prompts and native parameters, and shows a
  redacted request preview with native vs. prompt-guided labels for every
  approximation.
- **Persistent jobs** — durable queue with concurrency limits, cancel, retry,
  and resume-polling after a server restart; media ingestion into the local
  Library.
- **Library** — uploads, folders, favorites, search, filters, tags, range
  playback, and reuse/regenerate actions for images and videos.
- **Activity & costs** — generation history with status, retries, and cost
  breakdown (estimated vs. actual, local/Demo/unknown, usage strip).
- **Settings & auto-routing** — local-first routing preferences, workspace
  defaults, pinned models, and data facts in About.
- **PWA** — installable app shell with manifest, icons, offline fallback page,
  update prompt, and a service worker that never caches `/api`, SSE, or media.
- **Privacy & security** — local SQLite storage with 0600/0700 permissions,
  plaintext keys never returned by the API, bearer-token auth with Host
  allowlist for network binding, magic-byte upload sniffing (SVG rejected), and
  no telemetry or runtime CDNs.
- **Release packaging** — README with real Demo-mode screenshots, Dockerfile,
  Docker Compose stack, third-party notices, and CI on Node 24 and 26.

### Known limits

- Local video generation is not part of 0.1.0; video runs through OpenRouter or
  Demo.
- Capabilities for generic local servers are inferred from model IDs and
  endpoints until overridden.
- Prompt-guided controls are approximations and are labeled in the preview.
- Audio, Canvas, Characters, Lip Sync, Recipes, Studios, and the Field Agent are
  planned for later phases.
