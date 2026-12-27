export interface ChangelogRelease {
  version: string;
  date: string;
  title: string;
  items: string[];
}

/** Shipped releases shown in Settings → About → What's New. */
export const CHANGELOG_RELEASES: ChangelogRelease[] = [
  {
    version: '0.1.1',
    date: '2026-12-27',
    title: 'Open Field 0.1.1',
    items: [
      "Provider-first model picker: choose Auto, Favorites, or an enabled provider first, then pick from that provider's own searchable model list.",
      'Image, Video, and Settings model pickers only show providers and models that match the workspace kind.',
      'Fixed image uploads from the Android app: picked files are read before uploading, with a clear error if a file cannot be read.',
    ],
  },
  {
    version: '0.1.0',
    date: '2026-12-26',
    title: 'Open Field 0.1.0 — Phase 1',
    items: [
      'Image generation with your own models: text-to-image and reference edits.',
      'Video generation through OpenRouter and Demo: text, first/last frames, and reference images.',
      'Bring your own models with Connections for OpenAI-compatible local servers, OpenRouter, and Demo mode.',
      'Capability-aware compiler with final-prompt composition, native parameter mapping, and a redacted request preview.',
      'Capability discovery, test and sync, plus manual per-model overrides that survive re-sync.',
      'Prompt Enhance with deterministic Demo results and your chosen chat model.',
      'Persistent Library and Activity with uploads, folders, favorites, search, cost estimates, and cancellable jobs.',
      'Auto-routing (local-first by default), workspace defaults, and pinned favorite models.',
      'Installable PWA with an offline shell; no telemetry and no runtime CDNs.',
      'Local-first privacy: your keys and media stay in your local data folder.',
    ],
  },
];

export const CHANGELOG = CHANGELOG_RELEASES;
