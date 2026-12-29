# Open Field

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js ≥ 24](https://img.shields.io/badge/node.js-%E2%89%A5%2024-3c873a.svg)](https://nodejs.org)
[![CI](https://github.com/ahmedbananna2-boop/open-field/actions/workflows/ci.yml/badge.svg)](https://github.com/ahmedbananna2-boop/open-field/actions)

![Open Field home screen with recent results, quick actions, and the studio sidebar](docs/screenshots/home-desktop.png)

Open Field is a local-first creative studio for images and short video using your own models: point it at local OpenAI-compatible servers, OpenRouter, or the one-click Demo mode. No account, no cloud, no subscription, no telemetry — your prompts, keys, and media stay on your machine, and every generation runs on a connection you configured.

## Why not Higgsfield itself?

Higgsfield's studio is genuinely good at directed image and video generation, but it is a hosted service with its own model catalog, credits, and cloud account. Open Field is an independent, self-hosted, bring-your-own-model alternative: you connect the models you already run or pay for, and a capability-aware compiler translates your intent into the best request each model accepts. Native controls stay native; approximations are labeled in the request preview instead of being passed off as model features.

Open Field is **not affiliated with, endorsed by, or sponsored by** Higgsfield AI. It contains none of Higgsfield's logos, artwork, or copy.

## What's in 0.2.0

This is the Phase 2 opening release. Everything listed here works today; later-phase features are not included.

- **Image** — text-to-image generation and reference-based edits, 24 built-in Looks, count/aspect controls where supported, and Prompt Enhance (deterministic in Demo, or routed through your chosen chat model with an editable result).
- **Characters** — save a subject's name, description, up to 10 Library reference images, and an optional default Look, then pick it in the Image or Video composer. Models that accept reference images receive the character's references (up to their reference slots); other models receive the description as labeled prompt guidance. The preview shows the character mode, injected inputs, and any fallback or capping warnings.
- **Video** — short video generation through **OpenRouter or Demo** (see [Supported backends](#supported-backends)), with camera moves (16 built-in), first/last-frame inputs, and reference images. Local video generation is not in 0.2.0.
- **Capability-aware compiler** — validates intent against the chosen model, composes the final prompt and native parameters, and shows a redacted request preview with **native** vs. **prompt-guided** labels.
- **Connections** — templates for local servers, OpenRouter, OpenAI-compatible gateways, and Demo; test, sync, and per-model capability overrides that survive re-sync.
- **Persistent jobs** — durable queue with concurrency limits, cancel, retry, and resume-polling after a server restart.
- **Library** — uploads, folders, favorites, tags, search, filters, range playback, and reuse/regenerate actions for images and videos.
- **Activity and costs** — completed and failed generations, retries, and a usage strip that separates estimated from actual cost and labels local, Demo, and unpriced usage.
- **Settings and auto-routing** — local-first auto-routing preferences, workspace defaults, and pinned favorite models.
- **Provider-first model picker** — pick a provider first (Auto, Favorites, or any enabled provider with a matching model), then choose from that provider's own kind-filtered, searchable model list.
- **Onboarding, What's New, and About** — first-run templates with one-click Demo mode, in-app release notes, and version/data facts.
- **Installable PWA** — manifest, icons, installable shell, offline fallback page, and a user-approved update prompt; the service worker never caches `/api`, SSE, or media.

## Screenshots

All screenshots are real captures of the running app in Demo mode, at 1440×900 (desktop) and 390×844 (mobile).

| | |
| --- | --- |
| ![Home](docs/screenshots/home-desktop.png) **Home** — recent results, quick actions, and connection status. | ![Image workspace](docs/screenshots/image-workspace-desktop.png) **Image workspace** — prompt, Look, references, and settings. |
| ![Request preview](docs/screenshots/preview-dialog.png) **Request preview** — compiled request with native and prompt-guided labels. | ![Library](docs/screenshots/library-desktop.png) **Library** — populated grid, folders rail, search, and filters. |
| ![Library detail](docs/screenshots/library-detail-desktop.png) **Library detail** — media preview, reuse actions, and organization. | ![Library metadata](docs/screenshots/library-detail-metadata.png) **Library detail (scrolled)** — tags, file facts, and prompt. |
| ![Activity](docs/screenshots/activity-desktop.png) **Activity** — completed generations, status, and the usage strip. | ![Connections](docs/screenshots/connections-desktop.png) **Connections** — connected providers and starting templates. |
| ![Connection detail](docs/screenshots/connections-detail-desktop.png) **Connection detail** — synced Demo models and capability overrides. | ![What's New & About](docs/screenshots/about-desktop.png) **What's New & About** — shipped release notes and local facts. |
| ![Onboarding](docs/screenshots/onboarding-desktop.png) **First run** — onboarding with six starting templates and one-click Demo. | |
| ![Video workspace on mobile](docs/screenshots/video-workspace-mobile.png) **Video workspace on a phone** — prompt, Looks, camera moves, frames, and outputs. | ![Settings on mobile](docs/screenshots/settings-mobile.png) **Settings on a phone** — routing defaults and workspace preferences. |

## Supported backends

| Backend | Base URL | Used for in 0.2.0 | Notes |
| --- | --- | --- | --- |
| **Demo** | none (bundled) | Image, video, chat (Prompt Enhance) | Bundled CC0/generated sample media, no network, $0; outputs are illustrative. |
| **LM Studio** | `http://localhost:1234/v1` | Chat + the image endpoints it exposes | Local; capabilities are inferred and editable per model. |
| **llama.cpp server** | `http://<host>:8080/v1` (yours) | Chat + images | Local; OpenAI-compatible endpoints. |
| **Ollama** | `http://localhost:11434/v1` | Chat; image models only when served through its OpenAI-compatible endpoint | Local; capabilities are inferred and editable. |
| **stable-diffusion.cpp server** | `http://<host>:8080/v1` (yours) | `/v1/images/generations`, `/v1/images/edits`, and chat | Local image generation and editing. |
| **OpenRouter** | `https://openrouter.ai/api/v1` | Chat, image generate/edit, and video generate with discovery and pricing | API key required. |
| **OpenAI or any OpenAI-compatible gateway** | your endpoint (`.../v1`) | Chat + images | API key optional (required only if your gateway enforces one). |

- **Video requires OpenRouter or Demo in 0.2.0.** Local video generation is not included yet.
- Capabilities for generic local servers are **inferred** from model IDs and endpoints until you override them on the connection's model rows.
- Audio, Canvas, Lip Sync, and Recipes are not part of 0.2.0; they are planned for Phase 2 (see [Roadmap](#roadmap)).

## Quick start

Requirements: **Node.js ≥ 24** (the server runs TypeScript directly through Node's type stripping and uses built-in `node:sqlite`) and **pnpm**. No native addons or compilers are needed.

### Development

```bash
pnpm install
pnpm dev
```

`pnpm dev` starts two processes:

- The API server on `http://127.0.0.1:4780` (watched and restarted on changes).
- Vite on `http://localhost:5173` (`strictPort` — it exits if 5173 is taken, so free the port or use the production flow below).

Open the Vite URL (`http://localhost:5173`). Vite proxies `/api` to `http://127.0.0.1:4780`, so the UI, SSE, and media all work from the dev origin. Use this mode while editing frontend or server code.

### Production build

```bash
pnpm build && pnpm start
```

Open **http://127.0.0.1:4780**. `pnpm start` runs `node server/index.ts`, which serves the built `dist/` app, the API, SSE, and media from one port. Run `pnpm build` again after source changes; `pnpm start` needs `dist/`.

### First run

1. On an empty studio, choose **Try Demo mode** for a zero-setup tour, or pick a starting template under **Connections**.
2. For a real provider: add the connection (base URL and optional key), press **Test**, then **Sync models**.
3. Open **Image** or **Video**, choose a synced model, write a prompt, optionally pick a Look, camera move, or input frames, then **Generate**. Check **Preview** before spending credits to see exactly what will be sent.
4. Generated media and uploads land in **Library**; costs and job history are in **Activity**.

## Use it from your phone

Run the production build on the computer or phone that will do the serving (run `pnpm build` first if needed):

```bash
HOST=0.0.0.0 OPENFIELD_TOKEN=<long-random-token> pnpm start
```

Then open `http://<host-ip>:4780` on your phone over the same network and enter the token once in the browser prompt. If you omit `OPENFIELD_TOKEN` on a non-loopback bind, the server generates a 32-byte token, saves it to `<data-dir>/access-token` (mode `0600`), and prints it once on startup — read it from that file or the logs.

> **Plain HTTP warning.** Open Field does not terminate TLS. On a LAN, HTTP sends your token, prompts, and media in cleartext. Use this only on a trusted network, or put the server behind a TLS reverse proxy or VPN. Binding to `127.0.0.1` (the default) keeps it local to the machine.

- **Install on your home screen** — open the site in your mobile browser and choose **Add to Home Screen**. The app ships a manifest, icons, and a standalone display mode.
- **Offline page** — the home-screen app caches only its app shell. If the server is unreachable, it shows a friendly offline page with a Retry button; a new shell version prompts before reloading. `/api`, SSE, and media are never cached.
- **Running the server on a phone** — Node.js ≥ 24 via Termux or proot works because every dependency is pure JavaScript; there are no native addons to compile. Keep the data directory out of shared storage.

## Docker

```bash
docker compose up --build
```

Open **http://127.0.0.1:4780**. The container binds `0.0.0.0:4780` internally, requires a bearer token, and Compose publishes it only on host loopback (`127.0.0.1:4780`).

- **Token** — the first start auto-generates a token, writes it to `/data/access-token`, and logs it once:

  ```bash
  docker compose logs open-field
  ```

  Or set `OPENFIELD_TOKEN` in a `.env` file next to `compose.yaml` (empty or unset means auto-generated and logged).
- **Persistence** — the SQLite database, API keys, and all media live in the named volume `open-field-data` mounted at `/data`. `docker compose down` keeps the volume; `docker compose down -v` deletes it and everything in it.
- **Image** — `Dockerfile` is based on `node:24-bookworm-slim`, installs `pnpm@12.22.0`, performs a frozen-lockfile install, builds the frontend, runs as the unprivileged `node` user, and starts `node server/index.ts` with `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=4780`, `OPENFIELD_DATA_DIR=/data`.

## Configuration

| Variable / flag | Default | Description |
| --- | --- | --- |
| `HOST` / `--host` | `127.0.0.1` | Address to bind. A non-loopback bind enables bearer-token authentication and requires `OPENFIELD_TOKEN` (or generates one). |
| `PORT` / `--port` | `4780` | HTTP port for the API, static app, SSE, and media. |
| `OPENFIELD_DATA_DIR` | `~/.open-field` | Data directory (`~/...` is expanded). Created with mode `0700` if missing. |
| `OPENFIELD_TOKEN` | unset | Bearer token used when auth is required (non-loopback binds). If unset, a token is read from or generated into `<data-dir>/access-token` (mode `0600`) and printed once. On loopback, auth is not enforced. |
| `OPENFIELD_MAX_UPLOAD_BYTES` | `209715200` (200 MiB) | Maximum size of an uploaded file/request body. |
| `OPENFIELD_MAX_MEDIA_BYTES` | `209715200` (200 MiB) | Maximum size of generated or downloaded media. |

Data layout:

```text
<data-dir>/
├── open-field.db        # SQLite: connections, models, generations, assets, folders, characters, settings (0600)
├── open-field.db-wal    # SQLite sidecars when present (0600)
├── open-field.db-shm
├── media/               # uploaded and generated media (0700, files 0600)
└── access-token         # generated bearer token for non-loopback binds (0600)
```

- **Backup** — stop the server and copy the whole data directory. It contains your API keys in plaintext, so store backups accordingly.
- **Reset** — delete the data directory; this removes connections, keys, history, and media permanently.

## Privacy, security, and limits

**Privacy**

- Open Field has no analytics, telemetry, crash reporting, remote fonts, or runtime CDNs.
- Outbound network traffic goes only to the provider base URLs you configure and to media URLs those providers return (for example, OpenRouter download links).
- Prompts, reference images, masks, and other inputs are sent to the provider you choose for that generation. OpenRouter image references are sent inline (base64) as its API requires. Local connections keep generation on your network.

**Security**

- API keys are stored in plaintext inside the local SQLite database. The database file is `0600` and data directories are `0700`; that file-permission boundary is the threat model. Protect the device and data directory.
- The API never returns saved keys: connection responses expose only `hasKey` and `last4`. Logs redact tokens and secrets.
- Loopback binds (`127.0.0.1`, `::1`, `localhost`) require no password but accept only loopback `Host` headers to blunt DNS rebinding. Non-loopback binds require a bearer token; in token mode the UI sends the bearer on API and SSE requests and fetches media with it, playing downloaded bytes from local blob object URLs so the token never appears in a URL, history, or the service worker cache.
- Uploads are sniffed by magic bytes, accepted only as supported raster images, video, or audio, and **SVG is rejected**. The default limit is 200 MiB per upload.
- Provider API calls do not follow redirects. Media downloads reject credentials in URLs and, for public providers, non-HTTPS URLs and private/loopback targets; OpenRouter polling and video download URLs are pinned to the configured OpenRouter origin.
- No CORS headers are sent; the API is meant for the same-origin app, not third-party web pages.
- The PWA never caches `/api`, SSE, or media; its service worker handles only the static app shell and an offline fallback page.

**Known limits**

- Capabilities of generic local servers are inferred from model IDs and endpoints; override them per model when the inference is wrong.
- Prompt-guided controls (camera moves, some Looks, aspect ratios) are approximations. The request preview labels each one as native or prompt-guided.
- OpenRouter's API and model catalog can change independently of Open Field; discovery and pricing may lag until re-synced.
- Without `ffmpeg` (optional), image dimensions for video/audio files are not probed.
- Actual cost is shown only when the provider reports usage; otherwise costs are estimated or marked unpriced.
- Demo media is illustrative sample media and does not reflect prompt details.
- Local video generation and speech/audio workspaces are not part of 0.2.0; they arrive in later phases.

## Development and tests

```bash
pnpm dev        # API on 127.0.0.1:4780 (watch) + Vite on http://localhost:5173
pnpm lint       # oxlint
pnpm typecheck  # tsc -b for app, node and server projects
pnpm test       # node --test "tests/**/*.test.ts"
pnpm build      # typecheck + Vite production build into dist/
pnpm start      # serve the built app and API on 127.0.0.1:4780
```

- Tests include compiler approval-style snapshots, adapter and API integration tests against **fake provider servers**, job/queue lifecycle and resume tests, server security/upload tests, frontend logic tests, and PWA worker/manifest tests. No live provider calls or paid keys are used in tests or CI.
- Optional smoke testing against real servers (LM Studio, llama.cpp, Ollama, stable-diffusion.cpp, OpenRouter) is manual and user-run: start your provider, add it in **Connections**, press **Test** and **Sync models**, and try an Image or Video generation.
- The test runner is `node --test "tests/**/*.test.ts"`; there is no browser automation suite in CI. CI (`.github/workflows/ci.yml`) runs on Node 24 and 26: `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`.
- The runtime dependency tree is small and pure JavaScript: React, React DOM, React Router, Zustand, Lucide icons, and two variable fonts via Fontsource. The server uses only Node built-ins (`node:http`, `node:sqlite`, `node:crypto`, …).

## Roadmap

- [x] **Phase 1 — Foundation & Core Generation** (shipped in 0.1.0): Image and Video workspaces, Connections, capability-aware compiler and preview, persistent jobs, Library, Activity/costs, Settings/auto-routing, Demo mode, PWA shell.
- [ ] **Phase 2 — Canvas, Audio, Lip Sync, Recipes**:
  - [x] **Characters** (shipped in 0.2.0): save a subject's traits, reference images, and default Look; pick it in Image and Video.
  - [ ] **Canvas**: mask/outpaint/inpaint editing and reference packs.
  - [ ] **Audio**: TTS, music/SFX when declared.
  - [ ] **Lip Sync**: sync audio to a character or video.
  - [ ] **Recipes**: built-in and user Recipes; video edit/extend/transform/upscale recipes.
- [ ] **Phase 3 — Studios & Projects**: projects/scenes/shots, storyboard and planner, Cinema/Shorts/Campaigns/Explainer/Personas studios, optional ffmpeg export and posters.
- [ ] **Phase 4 — Field Agent, Explore, Assistant, Depth**: agent runs with approval gates, bundled example projects, app assistant, recipe/project sharing, plus stretch items such as a CLI/MCP surface and an experimental `sdcpp-native` adapter.

Phases 2–4 get their own detailed plans at their gates (see `docs/superpowers/specs/2026-12-25-open-field-design.md` §7). The app has no placeholder destinations: navigation items only appear when the phase behind them works. Later nav entries arrive with their phase.

## Contributing

Contributions are welcome — open an issue to discuss a bug or a Phase 2+ idea before sending a large pull request. Please keep the project's ground rules intact:

- Run `pnpm lint && pnpm typecheck && pnpm test && pnpm build` before opening a PR.
- No telemetry, no runtime CDNs, no accounts or cloud services, and no native-addon dependencies.
- Never commit real API keys, tokens, generated media, or `.env` files.
- Never advertise a prompt-simulated effect as a native model capability; label approximations in the compiler and preview.
- Keep tests offline (fake providers only).

## Credits and licenses

- **Code** — MIT License, © 2026 Open Field contributors (see `LICENSE`).
- **Fonts** — Space Grotesk and Inter, SIL Open Font License 1.1, self-hosted via Fontsource.
- **Icons** — Lucide, ISC License (Feather-derived icons under MIT).
- **Demo media** — `flower.mp4` / `flower.webm` are CC0 clips from MDN sample media; the three demo PNGs are original images generated by `scripts/make-demo-media.ts`.
- Full dependency and media notices: `THIRD_PARTY_NOTICES.md` and `server/demo-assets/SOURCES.md`.

## License

[MIT](LICENSE) © 2026 Open Field contributors.

Open Field is an independent project and is not affiliated with, endorsed by, or sponsored by Higgsfield AI.
