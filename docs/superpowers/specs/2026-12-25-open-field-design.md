# Open Field — Design Document

**Date:** 2026-12-25
**Status:** Approved by the user on 2026-12-25 — source of truth for implementation. Phase 1 plan: `docs/superpowers/plans/2026-12-25-open-field-phase-1.md`.
**Repo:** `open-field` (working folder: `projects/higgsfield/`)
**License:** MIT

---

## 1. Intent

Open Field is an open-source, local-first creative studio in the spirit of Higgsfield AI: one workspace to generate, edit, and direct AI images, videos, and audio.

Its defining difference: **Open Field ships no AI models and no cloud.** Every generation runs on a model the user connects themselves — a local server (LM Studio, llama.cpp, stable-diffusion.cpp, Ollama, LocalAI, …) or a cloud provider (OpenRouter, any OpenAI-compatible API).

**Why this exists.** Higgsfield's studio experience — cinematic camera control, style presets, consistent characters, multi-shot studios, one-click apps, a planning agent — is genuinely useful, but tied to their model catalog, credits, and cloud account. Open Field keeps the whole studio experience and replaces the model layer with a bring-your-own-model one: your hardware, your keys, your files, your choice of model, with costs and approximations always visible.

**Brand.** "Open Field", original visual identity and copy. Independent project, not affiliated with or endorsed by Higgsfield AI; the README says so. We clone workflows and features, never Higgsfield's logos, artwork, copy, or layout.

---

## 2. Goals, Non-Goals, Anti-Goals

### Goals

- A mobile-first, local-first studio covering the full Higgsfield surface map: Image, Video, Audio, Canvas, Lip Sync, Cinema/Shorts/Campaigns/Explainer/Personas studios, Recipes (one-click apps), a Field Agent, Explore, Library, Assistant, and later CLI/MCP.
- **Bring-your-own-model connections**: local OpenAI-compatible servers and cloud providers, configured in-app, tested in-app, with keys stored only on the user's machine.
- **Capability-aware generation**: every model announces what it can do; every screen enables only what the chosen model supports; every request compiles to the best form the model accepts, with approximations clearly labeled.
- **Local-first**: all assets, history, projects, and settings live in a local data folder. No telemetry, no external CDNs/fonts at runtime, works offline once assets/models are local.
- **GitHub-ready**: one-command run, clean README with screenshots/backend table, CI, MIT license, demo mode that works with no backend, phased roadmap.
- Each phase leaves the repo in a shippable, tested state.

### Non-Goals

- Hosting or bundling any AI model or inference runtime.
- Accounts, login, cloud sync, multi-user collaboration, teams, workspaces, billing, credits, or a hosted community server.
- A native Android/iOS app (the UI is an installable PWA; a Capacitor wrapper is deferred and not designed here).
- Cloning Higgsfield's brand assets or pixel-copying their UI.
- Training/fine-tuning models on the user's behalf; doing pixel-level manipulation that requires dedicated models we don't have.

### Anti-Goals

- Any feature that silently spends the user's provider credits without an explicit action.
- Any feature that pretends a prompt-simulated effect is a native capability of the model ("fake face swap" advertised as face swap).
- Locking the app to one provider's API quirks, or requiring OpenRouter to get value.
- Sending API keys to the browser after they are saved, or logging them.
- A bloated dependency tree that can't be installed and run on a phone.

---

## 3. Constraints

- **Runtime environment:** Android phone via AntiGem/Termux. Node **v26.13.1**, pnpm **12.22.0**, git available, **no ffmpeg installed**, **no `/usr/bin/env`** (npm `.bin` shims break — run CLIs via `node node_modules/...` as noted in team memory), Node 26 has `node:sqlite` (DatabaseSync) and native TypeScript type stripping.
- **Node baseline:** require Node ≥ 24. Server is written in TypeScript with erasable-only syntax (`erasableSyntaxOnly`) and run directly by Node's type stripping; no server build step.
- **No native-addon dependencies** (no sharp, better-sqlite3, bcrypt, canvas, etc.) so install works on-phone.
- **ffmpeg is optional**: any feature needing it (video posters, stitching, transcoding, captions burn-in) degrades gracefully when it is absent.
- **House conventions** (from PanelForge): Vite + React + TypeScript, Oxlint, pnpm, CSS design tokens, mobile-first; branch naming/practices per superpowers skills.
- **Provider reality (verified Dec 2026):**
  - OpenRouter has an OpenAI-compatible chat API, a dedicated Image API (`POST /api/v1/images` with inputs/references/edits, sync or async jobs) with capability+pricing discovery (`/api/v1/images/models/.../endpoints`), an async Video API (`POST /api/v1/videos`, poll `polling_url`, supports text→video, first/last frames, reference images/videos/audio, audio generation, edit/extend tasks) with rich capability discovery (`/api/v1/videos/models`), and chat models with tools/vision.
  - LM Studio / llama.cpp / Ollama expose OpenAI-compatible chat + model lists; local image generation commonly comes from stable-diffusion.cpp's server, which exposes OpenAI-compatible `POST /v1/images/generations` and `POST /v1/images/edits` (it also has native async `sdcpp` APIs for image/video, but those are not part of the generic OpenAI adapter in v1).
  - Local video generation is rare; generic "OpenAI-compatible" connections will usually only offer chat/images/audio-speech. Video will mostly come from OpenRouter, with local video as a later experimental adapter.
- **Single user, single process**: no scaling/concurrency infrastructure beyond a local job queue.

---

## 4. Approaches Considered

### App shape

| Option | What it is | Trade-offs | Verdict |
|---|---|---|---|
| A. Browser-only PWA | Static SPA; providers called from the browser; data in IndexedDB | Local servers often lack CORS headers; long video jobs die with the tab; large media strains browser storage; keys exposed to browser JS only | Rejected |
| B. Local studio + thin Node server | SPA served by a small Node process; assets on disk, persistent job queue, all model calls proxied server-side | Needs Node on the host; more moving parts; solves CORS, persistence, and key handling; runs on phone or desktop; easy Docker | **Chosen** |
| C. Native Android (Capacitor) | Wrap the SPA as an APK | Extra build chain, background limits; can be added later around B's UI without architectural change | Deferred |

### Model-control strategy (how Higgsfield-style controls work with arbitrary models)

| Option | What it is | Trade-offs | Verdict |
|---|---|---|---|
| 1. Native-only | Enable a control only if the selected model exposes a native parameter | Honest, but with generic models almost all Higgsfield controls disappear | Rejected |
| 2. Prompt-only | Encode every control as prompt text | Works everywhere, but wastes native features (aspect, duration, first/last frame, audio, seed, edit masks) and limits quality | Rejected |
| 3. Hybrid capability translation | Model descriptor lists normalized capabilities (native fields, input limits, pricing) + per-model user overrides. Each workspace control compiles to native request fields where supported, else into prompt "director's language" (camera/lens/lighting wording, style phrasing). UI states which part is native vs prompt-guided | More engineering (capability schema + per-adapter compilers), but gives the full studio experience on any backend and is honest about approximations | **Chosen** |

---

## 5. Product Design

### 5.1 Naming map (own vocabulary, same jobs-to-be-done)

| Higgsfield surface | Open Field name | Notes |
|---|---|---|
| Image (incl. Soul Presets, Photodump, Edit Image, Draw to Edit) | **Image** | + **Canvas** for mask/region editing |
| Soul ID | **Characters** | Reference packs + descriptions; no training |
| Video (Camera Controls, Visual Effects, Draw to Video, UGC Factory) | **Video** | Camera moves & style presets compile per model |
| Audio (speech, music, SFX) | **Audio** | Speech via OpenAI-compatible TTS; music/SFX only if a connected model declares it |
| Cinema Studio, Lipsync Studio, Shorts/Marketing/Explainer/AI Influencer | **Studios:** Cinema, Lip Sync, Shorts, Campaigns, Explainer, Personas | All built on one project/shot engine |
| Supercomputer agent | **Field Agent** | Uses the user's chat model; plan-approve-run |
| Assist | **Assistant** | In-app help/prompt chat; works with or without a chat model |
| Apps (one-click effects) | **Recipes** | Built-in + user-saved recipes; run on available capabilities |
| Explore / community feed | **Explore** | Bundled, license-clean showcase + remix; no hosted backend |
| Assets | **Library** | Local asset library with folders, favorites, filters |
| History & credits | **Activity** | Jobs, usage, cost estimates/actuals; no credits |
| Drops | **What's New** | Static changelog in Settings/About |
| MCP & CLI | **CLI + MCP** (Phase 4, optional) | Wraps the local HTTP API |

### 5.2 Information architecture

**Desktop:** left sidebar — Home, Image, Video, Audio, Canvas, Studios (Cinema, Lip Sync, Shorts, Campaigns, Explainer, Personas), Recipes, Field Agent, Explore, Library, Assistant; footer: Connections, Settings, connection status dot.

**Mobile:** top bar (logo, active connection status chip, Assistant button); bottom tab bar — Home, Image, Video, Studios, Library. Everything else via a "More" drawer (Audio, Canvas, Recipes, Field Agent, Explore, Connections, Settings). Touch targets ≥ 44px; layouts single-column; generation composer stays reachable with one thumb.

**Phase-gated navigation (decided):** the sidebar/tabs/routes above describe the target-state IA. Each release shows **only working destinations** — no "coming soon" placeholder screens; the roadmap lives in the README and What's New. Phase 1 navigation: Home, Image, Video, Library, Activity, Connections, Settings (mobile tabs: Home, Image, Video, Library, More). Audio, Canvas, Characters, Studios, Recipes, Field Agent, Explore, and Assistant join the nav in the phase that ships them.

**Routes:** target state `/` Home, `/image`, `/video`, `/audio`, `/canvas`, `/studios/:studioId`, `/recipes`, `/recipes/:id`, `/agent`, `/explore`, `/library`, `/library/:assetId`, `/activity`, `/connections`, `/connections/:id`, `/settings`, `/settings/about`; Phase 1 registers only its live routes. Unknown or not-yet-shipped routes redirect to Home.

**First-run onboarding:** no connections → full-screen welcome with two actions: "Connect a model" (template cards: OpenRouter, LM Studio, llama.cpp, stable-diffusion.cpp, Ollama, Custom OpenAI-compatible) or "Try Demo mode". Without a connection the app is still usable: onboarding, Home, Library (existing assets), Connections, Settings, and What's New all work; Create screens show a connect prompt. Recipes browsing arrives with Phase 2 and Explore with Phase 4.

### 5.3 Connections (providers)

A **Connection** = `{ id, name, adapter, baseUrl, apiKey?, headers?, enabled, routingPriority, concurrency?, createdAt, lastSyncAt }`.

**Adapters (v1):**
1. `openai` — generic OpenAI-compatible: `GET /v1/models`; chat `/v1/chat/completions`; images `/v1/images/generations` + `/v1/images/edits`; speech `/v1/audio/speech`. Covers LM Studio, llama.cpp, stable-diffusion.cpp server, Ollama, vLLM, LocalAI, OpenAI, and any compatible gateway.
2. `openrouter` — OpenRouter: chat; Image API (`/api/v1/images`, async `/api/v1/images/jobs`); Video API (`/api/v1/videos` submit/poll/download); rich capability & pricing discovery from `/api/v1/models`, `/api/v1/images/models…/endpoints`, `/api/v1/videos/models`.
3. `demo` — simulated adapter returning bundled, license-clean sample media with artificial delay/progress. Badge: "Demo". No network calls. One tap from onboarding; can be removed.

Later (Phase 4+, experimental): `sdcpp-native` for stable-diffusion.cpp's native async image/video APIs (local video, audio-conditioned video). Design the adapter interface so this is additive only.

**Connection templates** prefill adapter + base URL + hints: OpenRouter `https://openrouter.ai/api/v1` (key required); LM Studio `http://localhost:1234/v1`; llama.cpp `http://localhost:8080/v1`; stable-diffusion.cpp `http://localhost:7860/v1`; Ollama `http://localhost:11434/v1`.

**Test & sync:** "Test connection" calls the model list with a short timeout (default 8 s), surfaces actionable errors (unreachable, 401, CORS irrelevant since server-side, TLS). "Sync models" refreshes the catalog. Keys are stored server-side in SQLite (DB file chmod 0600); the API returns only `hasKey` + last 4 characters. Never logged; redaction helper for all error strings.

**Base URL rules:** http/https only; normalize trailing `/`; adapter appends known paths; reject non-http(s), credentials in URL, and redirects to different origins when credentials are attached (no cross-origin redirect following with Authorization).

### 5.4 Capability model

Each discovered model gets a **ModelDescriptor**:

```ts
type CapabilitySource = 'discovered' | 'inferred' | 'manual';

interface ModelDescriptor {
  connectionId: string;
  modelId: string;            // provider model slug/id
  displayName: string;
  source: CapabilitySource;   // manual overrides merge on top, stamped 'manual'
  chat?:  { vision?: boolean; tools?: boolean; streaming?: boolean };
  image?: {
    generate?: boolean;
    edit?: { references: { min: number; max: number }; mask?: boolean; strength?: boolean };
    maxN?: number;
    aspectRatios?: string[];           // normalized "16:9" etc.
    resolutions?: string[];            // normalized tiers or pixel sizes
    sizes?: string[];                  // explicit WxH if offered
    seed?: boolean; negativePrompt?: boolean; quality?: string[]; outputFormats?: string[];
  };
  video?: {
    textToVideo?: boolean; imageToVideo?: boolean; referenceToVideo?: boolean;
    frameInputs?: ('first_frame' | 'last_frame')[];
    maxReferenceImages?: number; maxReferenceVideos?: number; referenceAudio?: boolean;
    tasks?: ('generate' | 'edit' | 'extend')[];
    durationsSec?: number[]; aspectRatios?: string[]; resolutions?: string[];
    generateAudio?: boolean; seed?: boolean;
  };
  audio?: { speech?: { voices?: string[]; formats?: string[] }; music?: boolean; sfx?: boolean; voiceClone?: boolean };
  pricing?: Pricing;          // normalized: perImage/byResolution, perSecond(byResolution,audio), perMTok in/out
  updatedAt: string;
}
```

**Discovery sources, in priority order:**
1. Provider metadata: OpenRouter models/images/videos APIs (modalities, supported parameters, frame images, durations, resolutions, aspect ratios, tasks, pricing SKUs). `openai` adapters get what `/v1/models` returns.
2. Inference heuristics for `openai` servers: model-id keyword hints (e.g. `flux`/`sdxl`/`sd3`/`qwen-image`/`z-image` → image.generate; `wan`/`ltx`/`hunyuan` → video hints where the local API supports it — flagged inferred; `tts`/`kokoro`/`piper` → audio.speech; `llava`/`qwen-vl`/`gemma-3`/`llama-*vision*` → chat.vision; tool-calling families → chat.tools). Inferred capabilities are marked `inferred`.
3. Manual overrides: per-model capability editor in Connection detail (toggles + numeric limits + aspect/duration lists). Manual always wins and survives re-sync. The UI marks overridden models.

**Capability labels in the UI:** a small "Native / Prompt-guided" indicator on each control in the generation settings explains whether it maps to a native field for the chosen model or is injected into the prompt. Route resolution never picks a model whose required capability is absent.

### 5.5 Auto-routing

User can always pick connection + model explicitly (sticky per workspace, remembered per session and optionally as default). **Auto** picks deterministically:

1. Filter enabled connections' models to those whose capabilities satisfy the request's *required* set (inputs available + output kind + requested limits).
2. Sort by routing preference (Settings → Generation → Auto priority, default **Local first**): local connections (loopback/private/LAN base URLs or adapter `demo`? — Demo excluded unless explicitly chosen) before cloud, then connection `routingPriority` order, then model preference order (user-pinned favorites first), then provider order returned.
3. If nothing qualifies, block before submission and explain the gap (e.g., "No connected model supports last-frame input at 1080p. Add a video model or adjust settings.").

### 5.6 The compiler (translation layer)

A pure, well-tested module shared by all workspaces.

**Input — a normalized `GenerationIntent`:**
```
{ kind: 'image'|'video'|'audio'|'lipsync',
  prompt, negativePrompt?,
  inputs: [{ assetId, role: 'reference'|'style'|'first_frame'|'last_frame'|'init_image'|'mask'|'source_video'|'source_audio' }],
  controls: { presetIds?: [], camera?: { moves?: string[], lens?: string, lighting?: string, palette?: string, filmStock?: string, strength?: 'subtle'|'medium'|'strong' }, characterIds?: [] },
  output: { n?, aspectRatio?, resolution?, durationSec?, generateAudio?, seed?, quality?, outputFormat? },
  target: { mode: 'auto', connectionId?, modelId? } }
```

**Pipeline:**
1. **Resolve** target model (explicit or auto-route). Reject if required capability missing; return a typed error (`missing_capability`, `unsupported_value`) with supported alternatives.
2. **Clamp/validate** values against the model's capabilities; UI already filters options per selected model, the server re-validates authoritatively (400 with supported values).
3. **Compose prompt**: base prompt → style preset phrasing → camera/director phrasing (only parts the model cannot accept natively) → character consistency clauses ("The person matches the reference images of <name>: <traits>") → recipe template wrapper → negative prompt (native field where supported, else "Avoid: …" clause where harmless and flagged prompt-guided).
4. **Map inputs to provider encoding**: image assets → base64 data URLs or multipart files per adapter; local videos/audio → data URLs only where the provider accepts them; models that require publicly reachable URLs report a clear unsupported-input error (we do not upload user media anywhere ourselves).
5. **Emit adapter request** (`ProviderRequest` with concrete endpoint, body, timeout) + a **CompileReport** (final prompt, native params, prompt-guided controls, estimated cost, warnings).
6. **Preview**: the UI exposes "Preview request" for the current composer — shows final prompt, native params, prompt-guided tags, estimated cost; never secrets.

Per-adapter request builders:
- `openai` images: `/v1/images/generations` JSON (`model, prompt, n, size, response_format: 'b64_json'`), edits as multipart `/v1/images/edits` (`image[]`, `mask`, `prompt`, `size`, `n`). Size derived from aspect × resolution tier table. Speech: `/v1/audio/speech` (`model, input, voice, response_format`).
- `openrouter` images: `POST /api/v1/images` with `input_references`, `aspect_ratio`/`resolution`/`size`, `quality`, `background`, `seed`, `n`; prefer `response_format: 'url'` or `b64_json` (download and persist either); optional async `/api/v1/images/jobs` for large/slow generations. Keep `image_edit_details` opaque state on generations to enable multi-turn edit chaining.
- `openrouter` video: `POST /api/v1/videos` with `model, prompt, duration, resolution, aspect_ratio, generate_audio, seed, frame_images, input_references, task` as supported; poll `polling_url` (authenticated, validate URL stays on the configured OpenRouter origin) with backoff; download `unsigned_urls[]`; support `tasks: edit/extend` when model declares them and local media can be provided as accepted URL forms.
- `demo`: predefined sample outputs matching requested kind/shape; runs the same job lifecycle.

**Presets:**
- **Looks** (style presets): id, name, category, prompt fragment, supports kinds (image/video), optional native suggestions. ~24 built-ins in the spirit of fashion/editorial/cinema styles; user can create custom Looks.
- **Camera moves**: dolly in/out, orbit left/right, crane up/down, handheld, tracking, whip pan, bullet-time/orbit, aerial rise, static locked-off, push-in, pull-back, crash zoom, etc. Each has prompt phrasing plus optional multi-axis combination syntax ("Combine: orbit left + push in"). Native mapping only where a provider exposes camera parameters (none standardized in v1; camera is prompt-guided in v1, marked as such).
- **Director's panel** (Cinema only): genre, camera body, lens, lighting, palette, pace, film stock — pure prompt language compiled into every shot.

### 5.7 Jobs, generations, assets

**Generation** = one requested creation (prompt + compiled inputs + target + params + status + result asset IDs + costs). **Job** = the runtime work record for a generation (queue/attempt state, provider job id, polling info, timestamps, error).

Lifecycle: `queued → running → completed | failed | cancelled`; async provider jobs also report `pending | in_progress` mapped into `running` with a phase note ("provider is rendering"). `interrupted` is used when the server restarts mid-sync-call (not auto-retried to avoid duplicate spend).

- **Persistence & resume:** queue in SQLite. Queued jobs start after restart. Jobs with a provider job id/polling URL resume polling. Sync calls that were mid-flight at shutdown become `failed` with a "retry" action. Polling uses ≥ 3–5 s backoff for video, gentler for demo/tests.
- **Per-connection concurrency:** default 1 for local connections, 2 for OpenRouter, 1 for Demo, configurable 1–4 per connection. Excess jobs wait in queue; UI shows queue position.
- **Retry rules:** polling GET/network errors retry automatically with backoff (max 5). Provider-reported generation failures are terminal; user may retry manually (not auto — avoids double billing). Ambiguous submission timeouts become `failed` with reason "outcome unknown — check your provider dashboard before retrying."
- **Cancel:** local sync calls aborted via fetch AbortController and job marked cancelled; async provider jobs stop being polled and marked cancelled with note that the provider may still complete and bill (no provider cancellation relied on; use it if the API offers one cleanly, e.g. OpenRouter cancel endpoints when present).
- **Costs:** estimate computed pre-submit from model pricing when known (OpenRouter image per-image/per-MP, video per-second SKUs; chat per-token) → displayed on Generate button and stored on the generation. Actual cost recorded when provider returns usage (OpenRouter `usage.cost`); local = "Local" (zero API cost); others = "Unknown". Activity sums actual where known, estimates otherwise, labeled.
- **Assets:** downloaded from provider URLs or decoded from base64; stored `data/media/<id>.<ext>` with type sniffed from bytes; ffprobe/ffmpeg absent → image dimensions read from built-in header parsing (PNG/JPEG/WebP); video/audio metadata (duration, dims) read lazily from browser metadata or optional ffprobe when present. Uploads go through same store (max upload default 200 MB, configurable; magic-byte validation; allowed types jpeg/png/webp/gif, mp4/webm/mov, mp3/wav/m4a/ogg/flac).
- **Library:** grid/list with kind filter (image/video/audio), source (generated/uploaded), favorites, folders, text search over prompt/name/tags, sort (newest/oldest/cost), infinite scroll. Asset detail: preview, prompt + compiled prompt, model/connection, params, seed, cost, actions (favorite, rename, move to folder, download, reuse as input, "Open in Image/Video", regenerate, retry, delete). Deleting an asset removes its file; generations referencing it remain with a "media deleted" record; deleting a generation entry is kept separate.
- **Folders:** single-level or nested? Nested folders (parentId), plus tags. Projects appear as a virtual folder in Library.

### 5.8 Feature map — everything, with BYO-model behavior

| Area | Feature | Behavior with user models | Phase |
|---|---|---|---|
| Image | Text-to-image, n images, aspect, size, seed, negative prompt | Native where declared; controls not supported by model are hidden from its form | 1 |
| Image | Reference / image-to-image / multi-reference generation | Requires `image.edit` / reference capability; native request fields | 1 |
| Image | Looks (style presets), Enhance prompt (explicit button, chat model) | Preset = prompt composition; Enhance uses chosen chat model, user can edit result | 1 |
| Image | Mask editing, inpainting, expand/outpaint, object replace, text fix (Canvas) | Mask + prompt sent as edit request when model supports mask/strength; otherwise Canvas is view-only with explanation. Expand uses computed outpaint mask where mask edits exist | 2 |
| Image | Upscale / variations / background removal / face swap / outfit swap etc. | Run as Recipes using edit/reference capability with clear "prompt-guided approximation" labels; only offered when an edit-capable model exists | 2 |
| Video | Text→video, image→video, first/last frame, reference→video, duration, aspect, resolution, audio on/off, seed | Native fields per adapter (OpenRouter; demo); camera/unlisted controls prompt-guided; UI hides unsupported values | 1 |
| Video | Camera moves & multi-axis motion, visual-effect presets | Prompt-guided in v1; combinable; preview shows phrasing | 1 |
| Video | Video edit/extend/transform, video upscale | Only for models declaring `edit`/`extend`/upscale tasks and accepting the media form we can supply | 2 / 4 |
| Audio | Speech (TTS), voice selection | OpenAI-compatible `/v1/audio/speech` when connected model declares speech; voices listed if discovered, else free-text/voice id input | 2 |
| Audio | Music, SFX, voice cloning | Only if a connected model declares it (capability-driven); hidden otherwise | 2+ |
| Characters | Character = name, description/traits, 1–10 reference images, default look | Injected as reference inputs + consistency clause; works well on reference-capable models, degrades to description-only elsewhere with label | 2 |
| Lip Sync | Image or video + script (+ TTS voice) or audio → talking clip | Requires video model accepting image/frame + audio or a lipsync task; TTS via audio model first when script is used; otherwise unsupported message | 2 |
| Recipes | Built-in one-click templates + "Save as Recipe" from any generation; user recipes with input slots | Each recipe declares required capabilities and input slots; runs only on satisfying models; label when approximation | 2 |
| Studios | Cinema (scene/shot planner, Director's Panel, characters, continuity), Shorts, Campaigns, Explainer, Personas | One project engine: brief → plan (chat model or manual template) → edit plan → generate shots through normal pipeline → review; optional ffmpeg stitch/export if present | 3 |
| Field Agent | Brief → plan → generate → review → iterate, in chat | Uses connected tool-capable chat model; tools = plan project, generate image/video/audio, edit file; explicit approval card with cost estimate before any spend; plan-only fallback when chat model lacks tools | 4 |
| Assistant | Help/prompt QA, app guidance | With chat model: chat with curated app knowledge; without: static FAQ + contextual tips | 4 (basic tips Phase 1) |
| Explore | Curated showcase + Remix | Bundled license-clean examples (prompts/settings/sample media); Remix opens the creation screen preloaded | 4 |
| Library | Assets, folders, favorites, search, reuse | Local, as above | 1 |
| Activity | Job history, usage, costs | Local; no credits | 1 |
| CLI/MCP | Scriptable generation + MCP server | Optional wrappers over the local HTTP API | 4 stretch |
| Teams/billing | — | Non-goals | — |

### 5.9 Studios and Field Agent (Phase 3–4 detail)

**Project engine:** `Project { id, kind, title, brief, styleBible, characterIds, aspect, planStatus, scenes: Scene[], createdAt, updatedAt }`, `Scene { id, title, description, shots: Shot[] }`, `Shot { id, intent, prompt, durationSec?, modelTarget?, inputAssetIds, cameraControls, status, generationIds, outputAssetIds }`. All studios are declarative definitions over this engine: brief fields + system prompt + plan JSON schema + default presets + shot templates.

**Planning:** explicit "Plan with AI" (requires a chosen chat model; one call with JSON output instructions, robust parse + one repair retry) or "Start from template" (manual scenes/shots, no AI needed). Users can edit any shot, add/remove scenes, and generate shots one at a time or all (queued). Regenerate shot keeps history via generations. Project view: storyboard cards with status; per-shot detail = the same composer; "Export" downloads generated files; if ffmpeg is detected, offer "Stitch video" (concat shots, optional crossfade/captions burn-in for Shorts/Explainer). If ffmpeg missing, export shot pack + script + manifest and say why.

**Studio intents:**
- **Cinema:** film scene planning; Director's Panel (lens/camera/lighting/palette/film stock/pace) applied as style bible + per-shot overrides; continuity via Characters + style clause; shot types (wide, medium, close-up, insert, establishing).
- **Shorts:** vertical-first; hook → value beats → CTA; scene/shot plan; caption script per shot; optional TTS voiceover if audio model exists; stitch/export when ffmpeg available.
- **Campaigns:** product/offer/audience/platform brief → 2–3 concepts → plan with hero stills + UGC-style and product shots; reuses image/video capabilities.
- **Explainer:** topic → narration script split into beats → slides/visual shots + voiceover (TTS if available) → export.
- **Personas:** character (reference pack + description + voice) → content pillars → post ideas (image/video) and talking clips via Lip Sync when supported.

**Field Agent (Phase 4):** a run = conversation + steps. Uses one chosen chat model (prefer `chat.tools`). Internal tools: `list_connections_and_models`, `plan_project(kind, brief)`, `create_generation(intent)`, `check_jobs`, `edit_project_shot`, `save_recipe`, `suggest_model`. The agent loop runs server-side with persisted run state; every tool call that would spend money or generate media must be preceded by an explicit approval card in the chat ("Generate 4 shots with <model> — est. $0.42" → Run / Edit). Without a tool-capable chat model, offers plan-only via the same JSON-plan path. Step/tool log visible.

### 5.10 Demo mode & Explore content

- Demo assets must be license-clean and created for this repo (generated by us or CC0), stored small (optimized webp/mp4, a handful ≤ a few MB total) under `demo/` or `server/demo-assets/`.
- Demo adapter produces kind-appropriate sample outputs (e.g. 3 sample images, 2 short videos with animation, 2 audio clips) mapped deterministically by prompt hash so different prompts yield different samples; fake 1.5–3 s progress; a couple of built-in failure triggers only in tests via prompt keyword.
- Explore ships 6–10 example entries (name, description, type, prompt, preset, optional sample media), clearly labeled "Example". No network fetch.

---

## 6. Architecture

### 6.1 Stack & topology

- **Monorepo single package** (not a workspace) so `pnpm install` is simple on a phone:
  - `src/` — frontend (React 19, TypeScript, Vite 8, plain CSS tokens, Oxlint).
  - `server/` — Node (≥ 24; dev 26) TypeScript ESM, native type stripping (`erasableSyntaxOnly`), `node:sqlite`, built-in `fetch`, `node:test` for server tests.
  - `shared/` — TS types/schemas + the compiler (`compileIntent`, capability helpers) imported by both server and frontend (frontend validates/greys controls from the same logic).
  - `docs/` — specs/plans.
  - `scripts/` — dev/build helpers (avoid `.bin` shims: spawn via `process.execPath` + module paths).
- **Runtime:** one Node process serves `/api/*`, `/api/events` (SSE), and static `dist/` (SPA fallback), plus `/api/assets/:id/file` with byte-range support. Default `http://127.0.0.1:4780` (env `PORT`, flag `--port`).
- **Dev:** `pnpm dev` runs Vite dev server (proxy `/api` → Node server on 4780) and Node server (`node --watch server/index.ts`) concurrently via a tiny Node script (no concurrently dep needed). `pnpm build` → `tsc -b` (typecheck) + `vite build`; `pnpm start` → `NODE_ENV=production node server/index.ts` serving `dist/`.
- **Frontend deps kept minimal:** react, react-dom, react-router-dom (history routing), zustand (tiny store), lucide-react? — decide by size; icons may be inline SVG. No UI kit, no CSS framework, no date/format libs (Intl). Fonts bundled open-license (SIL OFL) or system stack.
- **No new native deps.** Exact dependency choices for tiny helpers are the builder's call.

### 6.2 Server modules

```
server/
  index.ts            entry: config, db, http server, static, graceful shutdown
  app.ts              route table (hand-rolled tiny router over node:http or a micro-framework; builder's call)
  config.ts           data dir, port, host, token, env parsing
  db.ts               node:sqlite open + migrations (PRAGMA journal_mode=WAL)
  stores/             connections, generations/jobs, assets, characters, recipes, projects, settings
  adapters/
    types.ts          ProviderAdapter interface
    openai.ts         OpenAI-compatible adapter (chat/images/edits/speech/models)
    openrouter.ts     OpenRouter adapter (chat/images/video + discovery)
    demo.ts           simulated adapter
    registry.ts       adapter lookup
  capabilities/
    infer.ts          heuristics for openai models
    openrouter.ts     map provider metadata → ModelDescriptor
    merge.ts          discovered + inferred + manual override merge
    resolve.ts        auto-routing
  compiler/
    compile.ts        intent → ProviderRequest + CompileReport
    prompts.ts        preset/camera/character prompt composition
    presets.ts        built-in Looks/Camera moves (shared with frontend)
  jobs/
    queue.ts          persistent queue, concurrency per connection, cancellation
    runner.ts         run generation by kind through adapter; asset ingestion; cost
    poller.ts         async provider job polling/resume
  routes/             thin HTTP handlers per resource + SSE hub
  lib/                ids, mime sniffing, image header sizes, key redaction, atomic file writes, errors
```

**ProviderAdapter interface (conceptual):**
```
interface ProviderAdapter {
  readonly kind: 'openai' | 'openrouter' | 'demo';
  testConnection(conn): Promise<{ ok, models? , error? }>;
  discoverModels(conn): Promise<{ models: ModelDescriptor[], warnings: string[] }>;
  runRequest(conn, req: ProviderRequest, ctx: { signal, onProviderJob? }): Promise<ProviderResult>;
  pollJob?(conn, providerJob, signal): Promise<{ status, progress?, result?, error?, done }>;
  cancelJob?(conn, providerJob): Promise<void>;
}
type ProviderResult = { outputs: {kind, bytes|url(b64), mime, meta?}[], usage?: {cost?, tokens?}, providerJob?: {...}, raw?: unknown }
```
Adapter-specific details (auth headers, endpoints, body shaping) live entirely inside adapters; the compiler emits a provider-neutral request and adapters receive the CompileReport.

### 6.3 Data model (SQLite)

- `settings` (key/value JSON) — auto-routing priority, ports not here, UI prefs.
- `connections` — id, name, adapter, base_url, api_key (nullable; file 0600), headers_json, enabled, routing_priority, concurrency, created_at, last_sync_at.
- `models` — connection_id, model_id, descriptor_json, overrides_json, updated_at; PK (connection_id, model_id).
- `generations` — id, kind, status, target_mode, connection_id, model_id, intent_json, compiled_json, prompt, negative_prompt, params_json, cost_estimate_usd, cost_actual_usd, provider_job_json, error_json, recipe_id, project_id, shot_id, parent_generation_id, created_at, started_at, finished_at, queue_position/at.
- `jobs` — job table coupled 1:1 with generations in v1 (keep separate table if resume fields grow): generation_id, connection_id, state, attempts, next_poll_at, provider_job_id, polling_url, cancel_requested, last_error.
- `assets` — id, kind (image|video|audio), mime, ext, path, bytes, width, height, duration_ms, sha256, source (generated|upload|demo), generation_id, name, favorite, folder_id, tags_json, meta_json, created_at.
- `folders` — id, name, parent_id, created_at.
- `characters` — id, name, description, reference_asset_ids_json, default_look_json, created_at, updated_at.
- `recipes` — id, slug, name, description, category, builtin(0/1), input_slots_json, template_json, created_at, updated_at.
- `presets` — user Looks/camera combos (built-ins in code; user rows only).
- `projects`, `scenes`, `shots` — as in 5.9.
- `agent_runs` / `agent_messages` (Phase 4).
- `usage` is a view over generations; no separate ledger.

IDs: prefixed ULID-like sortable ids (`gen_`, `ast_`, `job_`, `con_`, etc.) generated with `crypto.randomUUID`/time-sortable helper. All timestamps ISO 8601 UTC. Migrations: simple ordered SQL array with `PRAGMA user_version`.

### 6.4 HTTP API (resource sketch)

- `GET /api/health` → `{ ok, version, demo: boolean }`
- `GET/PUT /api/settings`; `GET /api/meta` (version, platform, ffmpeg availability, data dir, bind address, authRequired)
- `GET/POST /api/connections`; `GET/PATCH/DELETE /api/connections/:id`; `POST /api/connections/:id/test`; `POST /api/connections/:id/sync`; `GET /api/connections/:id/models`; `PATCH /api/connections/:id/models/:modelId` (overrides); `POST /api/connections/:id/models/:modelId/reset`
- `POST /api/compile/preview` (intent → CompileReport, no spend)
- `POST /api/generations` (intent → creates generation + job, returns records); `GET /api/generations` (filters: status, kind, project, favorite?); `GET /api/generations/:id`; `POST /api/generations/:id/cancel`; `POST /api/generations/:id/retry`
- `POST /api/uploads` (multipart or raw) → asset; `GET /api/assets`; `GET/PATCH/DELETE /api/assets/:id`; `GET /api/assets/:id/file` (supports Range); `GET /api/folders`... CRUD
- `GET /api/characters`... CRUD; `GET /api/recipes` (+ user CRUD; POST /api/recipes/from-generation)
- `GET/POST /api/projects`; `GET/PATCH/DELETE /api/projects/:id`; `POST /api/projects/:id/plan` (AI plan or template); `POST /api/projects/:id/generate` (shots selection); `POST /api/projects/:id/export` (files/zip; optional stitch)
- `GET /api/explore`; `GET /api/changelog`
- `POST /api/assistant/chat`, `POST /api/agent/runs`, `GET /api/agent/runs/:id`, `POST /api/agent/runs/:id/approve` (Phase 4)
- `GET /api/events` — SSE: `generation.updated`, `asset.created`, `connection.updated`, `project.updated`, `agent.event`; heartbeat comment every 15 s; client reconnects + refetches snapshot.
- Errors: JSON `{ error: { code, message, details? } }` with stable codes (`missing_capability`, `unsupported_value`, `connection_failed`, `rate_limited`, `provider_error`, `not_found`, `unauthorized`, `invalid_request`).

### 6.5 Frontend structure

- `src/app/` router + shell (sidebar/topbar/bottom tabs, connection chip, event stream bridge, toasts).
- `src/features/connections/`, `create/` (Image/Video/Audio composers share a `GenerationComposer` + capability-driven `ModelPicker` + `SettingsSheet` + `CompilePreview`), `library/`, `characters/`, `recipes/`, `studios/`, `agent/`, `explore/`, `activity/`, `settings/`, `assistant/`.
- `src/api/` typed fetch client (shared types); `src/store/` zustand slices; `src/styles/` tokens/base/components.
- **Composer behavior:** picks target (Auto by default or pinned model); loads that model's capabilities; shows only valid options (aspect/duration/resolution/n/audio/seed); toggles "Enhance" (explicit), attach references (validated roles/count), choose Look, camera moves (video), Character; Generate button shows job cost estimate and "prompt-guided" count; Preview request opens CompileReport. On submit: optimistic job card appears in a bottom/side "Activity tray" with progress; completion inserts result into workspace result grid and Library.
- Job tray is global: visible running jobs (progress/queue), cancel, links to generation; failures show actionable error + retry.
- **PWA (minimal, Phase 1):** web app manifest + maskable icons; a small service worker caches only the app shell and static build assets (versioned by build hash, "update available" prompt to reload), and **never** caches `/api`, SSE, or media files. When the shell is cached but the server is unreachable, show a friendly offline page ("Open Field server isn't running"). Installation is optional; the app behaves identically in a normal tab.
- Performance: Start view fast; route-level code splitting; lazy-load heavy screens; `<img loading="lazy">`; video preload="metadata"; cap DOM in long grids (paging/virtualization if needed); memoized selects.

### 6.6 UX & visual direction

- **Mood:** "open field at golden hour meets the viewfinder" — dark, calm, cinematic, editorial. Not a copy of Higgsfield: no dark-neon-purple gradients, no Higgsfield marks. Starting tokens: deep green-black background (`#0B0E0B`), raised surfaces (`#141813`), warm paper text (`#F2EFE4`), muted sage (`#9AA391`), one signal accent — sun yellow (`#F2C14E`) for primary actions/focus; danger (`#FF6B5A`), success (`#8FD694`), info (`#9CC7FF`). Hairline borders (`rgba(242,239,228,.12)`), generous radii (12–20), soft elevation; subtle film grain optional in hero areas only. Builder may tune hexes within this direction.
- **Type:** display grotesk for page titles/hero numerals + clean UI sans for interface, bundled OFL fonts (e.g. Space Grotesk + Inter or similar) with system fallback; no runtime font CDN.
- **Motifs:** horizon line / viewfinder crop marks / "field notes" mono captions for metadata (FRAME 01, 16:9, 00:08). Motion: short 150–220 ms ease transitions, respects `prefers-reduced-motion`.
- **States:** every screen has empty, loading (skeletons), error (actionable), and offline/server-down states. Connection chip shows current provider health; if server unreachable, friendly "Open Field server isn't running" page.
- **Accessibility:** semantic landmarks, labeled controls, visible focus rings, contrast meets WCAG AA for text, buttons ≥ 44px on touch, keyboard-operable composer and dialogs.

### 6.7 Security & privacy

- Loopback bind by default (`127.0.0.1`). If run with `--host 0.0.0.0`/`HOST`, server requires an access token (`OPENFIELD_TOKEN` or auto-generated + printed once and saved in data dir); API/SSE require `Authorization: Bearer <token>`; UI prompts for it once. Host header allowlist when loopback (localhost/127.0.0.1/[::1]) to blunt DNS rebinding.
- Mutating endpoints accept JSON/multipart only; no CORS headers by default (same-origin SPA).
- Secrets: stored in SQLite (data dir 0700, DB file 0600); redacted in logs/errors; API responses only expose `hasKey`, `keyLast4`; CompileReport preview strips auth.
- Provider URLs: user-supplied http/https only; outbound fetch proxy not exposed; asset download URLs from providers fetched only from provider-declared origins (or same host as OpenRouter API with auth never sent to arbitrary redirect targets; limit redirects and drop Authorization on cross-origin redirects for downloads).
- Uploads: extension-independent MIME sniffing, randomized storage names, never executed, served with `Content-Disposition`/safe content-type + `X-Content-Type-Options: nosniff`; size limit; SVG uploads rejected (can contain script).
- Privacy: no analytics/telemetry; only outbound traffic is to configured connection base URLs and the media URLs those providers return. README privacy section states keys are stored locally in plaintext within a 0600 file, and why.
- Data dir: `OPENFIELD_DATA_DIR` or platform-appropriate default: `~/.open-field/` (Linux/Android/macOS), `%APPDATA%/open-field` on Windows (best-effort). Repo `.gitignore`s `.open-field/`, `data/`, `dist/`, `*.db`, `.env*`.

### 6.8 GitHub / open-source packaging

- **Repo:** `open-field`; package name `open-field` (verify npm availability before using; otherwise `@<user>/open-field` or `openfield-studio`). README title "Open Field", badge row (CI, license, Node version), hero screenshot/GIF, one-paragraph pitch, "Why not Higgsfield itself?" note, feature list per phase, **Supported backends** table (LM Studio, llama.cpp, Ollama, stable-diffusion.cpp, OpenRouter, OpenAI, custom), quick start (Node ≥ 24; `pnpm install`, `pnpm dev` or `pnpm build && pnpm start`; phone notes), Docker (optional `Dockerfile` + compose sample), privacy, roadmap checklist, contributing, license, "not affiliated with Higgsfield" disclaimer.
- **CI (GitHub Actions):** lint (oxlint), typecheck, tests, build on Node 24 + 26. No live provider calls.
- **Releases:** semantic tags after each phase; first public GitHub release after Phase 1. CHANGELOG.md from the start; issue templates optional.
- **Demo showcase:** README embeds screenshots/GIFs captured in Demo mode so the repo shows the product without keys or a hosted server.

---

## 7. Delivery Plan (phases as GitHub milestones)

Each phase ends: tests green, lint/typecheck/build green, README updated, changelog entry, usable release tag.

**Planning depth (decided):** the implementation plan covers **Phase 1 in full detail** — the first public release. Phases 2–4 stay outlined here and get their own detailed implementation plans at their gates, informed by what Phase 1 teaches. Later-phase tables are not pre-built in the Phase 1 migration.

### Phase 1 — Foundation & Core Generation (first public release)
- Repo scaffold (Vite/React/TS front, server TS ESM, shared, scripts, CI, LICENSE, README skeleton, `.gitignore`, oxlint, tsconfigs).
- Server foundation: config/data dir, SQLite + migrations, static serving, SPA fallback, SSE hub, error envelope, logging with redaction.
- Connections: CRUD, templates, test, sync, capability discovery/merge/overrides, 0600 key storage, masked API.
- Adapters: `openai` (models, images gen/edit, speech, chat for Enhance), `openrouter` (models/chat, images sync+async, videos submit/poll/download, discovery+pricing), `demo`.
- Compiler: intent model, validation, prompt composition for Looks + camera moves, providers mapping, CompileReport/preview, auto-router.
- Jobs: persistent queue, concurrency limits, resume polling, cancel, retry/cancel endpoints; asset ingestion; cost estimates/actuals.
- Prompt Enhance (explicit button in Image and Video, routed to a chosen chat model; output is editable before submitting).
- UI: phase-gated shell (sidebar/mobile tabs), onboarding/connect flow, Home, Image workspace, Video workspace, Library grid/detail/folders/favorites, Activity, Connections, Settings, What's New, job tray, compile preview, Demo mode.
- PWA: manifest, icons, shell-caching service worker (never caches `/api`, SSE, or media), offline/server-down fallback, update prompt.
- Look presets (~24) & Camera moves (~16) built-ins; bundled OFL fonts; design tokens.
- Tests: compiler (incl. approval-style snapshots of requests), adapters against fake provider servers, queue/resume, capability inference/merge, API integration, a couple of UI logic tests, PWA asset/manifest checks.
- **Exit:** fresh clone → connect LM Studio (images) or OpenRouter (images+video) or Demo → generate, see in Library, costs shown; README live-ready.

### Phase 2 — Characters, Canvas, Audio, Lip Sync, Recipes
- Characters CRUD + reference pack handling + compiler injection; character picker.
- Canvas editor: mask brush (paint/erase), expand/outpaint, inpainting/object replace routes through edit-capable models; unsupported states explained.
- Audio: TTS workspace (speech models), playback, assets; music/SFX only when capability declared.
- Lip Sync workspace: image/video + script (+ TTS) or audio → lipsync-capable model or clear gap report.
- Recipes: built-in catalog (~12–18 templates like Angles/Shots/Transitions/Outfit Swap/Outfit Style/Headshot/Relight/Billboard Ad/Sticker/Plushie with honest prompts/capability needs), run flow with input slots, "Save as Recipe", user recipe CRUD.
- Video edit/extend/transform + upscale recipes when declared.
- Tests for new compilers, recipes validation, canvas mask payloads, TTS/lipsync request mapping.

### Phase 3 — Studios & Projects
- Project engine (projects/scenes/shots), Project UI (list, planner, storyboard, shot composer, generate selected/all, regenerate, export).
- Studio definitions: Cinema, Shorts, Campaigns, Explainer, Personas; AI plan (`/plan` via chat model JSON) + template/manual plan; Director's Panel; style bible & characters.
- Optional ffmpeg detection: posters, stitch/export (concat, crossfade, captions for Shorts/Explainer), voiceover mix; graceful fallback to shot pack + manifest.
- Tests: planner schema parsing/repair, project shot state machine, export manifest.

### Phase 4 — Field Agent, Explore, Assistant, Depth
- Field Agent: agent runs, tool loop with approval gates, plan-only fallback, UI chat + step log; tools reuse generations/projects.
- Explore: 6–10 bundled example projects/recipes, Remix flow. Assistant chat (app knowledge) with static fallback.
- Sharing: export/import Recipe (JSON), project export manifest; demo media set finalized.
- Stretch (only if time allows): CLI + MCP server over local API; `sdcpp-native` experimental adapter for stable-diffusion.cpp video/audio-conditioned local generation; streaming previews; subfolders/tags polish.

---

## 8. Testing Strategy

- **Unit (`node:test`, runs via `node --test`):** compiler prompt composition + native mapping + validation errors, capability inference/merge/override precedence, auto-routing order, cost estimation, MIME sniffing/image dimensions, redaction, URL/origin rules for downloads.
- **Provider contract tests:** fake local HTTP servers emulating LM Studio/llama.cpp (chat/images/speech/models, errors 401/500), stable-diffusion.cpp server (`/v1/images/generations`, `/v1/images/edits` multipart, `/v1/models` fixed `sd-cpp-local`), OpenRouter (models/images/videos discovery, sync+async image, async video pending→in_progress→completed, failed, cancel, 402/429), and Demo. Fixtures captured from docs (no real keys/network in CI).
- **Integration:** boot server on ephemeral port with temp data dir; drive via HTTP: add connection → sync → compile preview → generate → SSE events → asset file/range → restart server mid-poll → job resumes → cancel/retry; auth-token mode when host non-loopback.
- **Frontend:** pure logic tests (capability-driven form gating, price formatting, store reducers); build + typecheck gate. PWA checks: manifest + icons exist in the build, service worker registers, shell serves the offline fallback when the server is stopped, and `/api`/SSE are never in the precache list. Manual QA checklist per phase on-device (Android, mobile viewport) + desktop; visual states reviewed via Demo mode.
- **No CI calls to paid providers.** Optional local smoke script for real backends lives in docs, explicitly user-run.

---

## 9. Decisions Made vs. Left to the Builder

**Decided in this design:** product scope and naming; local-first single-user, no accounts/cloud; thin Node server + SPA; SQLite via `node:sqlite`; TS ESM server run by Node type stripping; adapters (`openai`, `openrouter`, `demo`) and capability-translation strategy; capability schema/discovery/inference/override/auto-routing; compiler pipeline; job lifecycle/resume/cancel/concurrency/cost rules; asset storage and library model; security posture (loopback, token for non-loopback, key handling); target-state IA/routes/visual direction; **phase-gated navigation with no placeholder screens**; **minimal installable PWA in Phase 1** (manifest + shell-caching service worker + offline fallback); **Prompt Enhance in Phase 1** (explicit action, editable result); **implementation plan covers Phase 1 in full detail, later phases are outlined here and planned at their gates**; phases and first-release scope; Demo + Explore license-clean content; testing strategy; MIT + GitHub packaging.

**Left to the builder (small calls, no need to ask):** HTTP micro-router/framework choice (or none), tiny helper deps (icons, zustand, router), exact SQL column names/indices, prompt texts for built-in Looks/Camera moves/Recipes (taste + quality bar: concrete, model-agnostic, no brand names), exact preview/thumbnail approach when ffmpeg absent, port number default, internal file names, copy/microcopy, responsive breakpoints, exact palette tuning, bundled font choice (OFL only), sample media production method (generated by us or CC0, compressed), CI matrix details, Dockerfile details.

**Known risks & mitigations**
- *Capability metadata gaps on local servers* → inference + manual overrides + visible labels + accurate server errors.
- *Provider API drift (OpenRouter)* → adapters isolated, fixtures, tolerant parsing, compile preview, clear provider errors.
- *Long video jobs on flaky connections* → server-side persistence + polling resume; test restart mid-job.
- *Phone constraints* → no native deps, light frontend, limited concurrency, optional ffmpeg.
- *Feature sprawl* → phases are strict gates; each phase ships complete, not half-built across phases.
- *Trademark/brand* → original name/identity, "not affiliated" disclaimer, no copied assets.

---

## 10. What "done" looks like for the whole project

A person clones `open-field`, runs one command on a phone or laptop, adds a local server or OpenRouter key (or tries Demo), and can: generate and edit images, direct short videos with camera language, use characters for consistency, make speech and lip-synced clips, run one-click Recipes, plan and produce multi-shot projects in Cinema/Shorts/Campaigns/Explainer/Personas, browse and remix Explore examples, hand a brief to a Field Agent that plans and executes with their approval, and find everything neatly in their local Library — all without Open Field owning a single model, account, or cloud.
