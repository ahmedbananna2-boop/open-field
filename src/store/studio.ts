import { create } from 'zustand';
import type {
  AppSettings,
  Connection,
  Folder,
  GenerationView,
  ModelRecord,
} from '../../shared/types.ts';
import { ApiClientError, api, getClientToken, setAuthToken } from '../api/client.ts';
import type { ServerEvent } from '../api/sse.ts';

export const AUTH_TOKEN_STORAGE_KEY = 'open-field.token';

export interface StudioMeta {
  version: string;
  node: string;
  platform: string;
  ffmpeg: boolean;
  dataDir: string;
  host: string;
  port: number;
  authRequired: boolean;
  demoAvailable: boolean;
}

export type AuthState = 'checking' | 'needs-token' | 'ready';
export type EventState = 'connecting' | 'live' | 'reconnecting';
export type ToastTone = 'info' | 'success' | 'warning' | 'danger';

export interface Toast {
  id: string;
  message: string;
  tone: ToastTone;
}

export const DEFAULT_SETTINGS: AppSettings = {
  preferLocal: true,
  favoriteModels: [],
  workspaceTargets: {},
};

function readStoredToken(): string | null {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    return storage?.getItem(AUTH_TOKEN_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function storeToken(token: string | null): void {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    if (!storage) {
      return;
    }
    if (token) {
      storage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      storage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Storage can be unavailable in private browsing; the in-memory token still works.
  }
}

const initialStoredToken = readStoredToken();
if (initialStoredToken) {
  setAuthToken(initialStoredToken);
}

type MetaResponse = StudioMeta;

interface SettingsResponse {
  settings: AppSettings;
}

interface ConnectionsResponse {
  connections: Connection[];
}

interface FoldersResponse {
  folders: Folder[];
}

interface ModelsResponse {
  models: ModelRecord[];
}

interface GenerationsResponse {
  generations: GenerationView[];
  total: number;
  nextOffset: number | null;
}

export interface StudioState {
  meta: StudioMeta | null;
  connections: Connection[];
  modelsByConnection: Record<string, ModelRecord[]>;
  modelsLoading: Record<string, boolean>;
  settings: AppSettings | null;
  folders: Folder[];
  activeGenerations: GenerationView[];
  assetsVersion: number;
  resyncVersion: number;
  generationVersion: number;
  authState: AuthState;
  authError: string | null;
  eventState: EventState;
  toasts: Toast[];

  bootstrap(): Promise<void>;
  submitToken(token: string): Promise<boolean>;
  forgetToken(): Promise<void>;
  refreshConnections(): Promise<void>;
  loadModels(connectionId: string, force?: boolean): Promise<void>;
  setModelsForConnection(connectionId: string, models: ModelRecord[]): void;
  updateSettings(patch: Partial<AppSettings>): Promise<boolean>;
  refreshFolders(): Promise<void>;
  refreshActiveGenerations(): Promise<void>;
  handleServerEvent(event: ServerEvent): void;
  toast(message: string, tone?: ToastTone): void;
  dismissToast(id: string): void;
  handleUnauthorized(): void;
}

let toastSequence = 0;

function errorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return 'Something went wrong.';
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 401;
}

function pruneModels(
  modelsByConnection: Record<string, ModelRecord[]>,
  connections: Connection[],
): Record<string, ModelRecord[]> {
  const ids = new Set(connections.map((connection) => connection.id));
  const next: Record<string, ModelRecord[]> = {};
  for (const [connectionId, models] of Object.entries(modelsByConnection)) {
    if (ids.has(connectionId)) {
      next[connectionId] = models;
    }
  }
  return next;
}

function isActiveGeneration(generation: GenerationView): boolean {
  return generation.status === 'queued' || generation.status === 'running';
}

export const useStudio = create<StudioState>((set, get) => {
  const reportError = (error: unknown, fallback?: string): void => {
    if (isUnauthorized(error)) {
      get().handleUnauthorized();
      return;
    }
    get().toast(fallback ?? errorMessage(error), 'danger');
  };

  return {
    meta: null,
    connections: [],
    modelsByConnection: {},
    modelsLoading: {},
    settings: null,
    folders: [],
    activeGenerations: [],
    assetsVersion: 0,
    resyncVersion: 0,
    generationVersion: 0,
    authState: 'checking',
    authError: null,
    eventState: 'connecting',
    toasts: [],

    async bootstrap() {
      const hadToken = Boolean(getClientToken());

      const results = await Promise.allSettled([
        api<MetaResponse>('/api/meta'),
        api<SettingsResponse>('/api/settings'),
        api<ConnectionsResponse>('/api/connections'),
        api<FoldersResponse>('/api/folders'),
        api<GenerationsResponse>('/api/generations?active=1&limit=100'),
      ]);

      const unauthorized = results.some(
        (result) => result.status === 'rejected' && isUnauthorized(result.reason),
      );
      if (unauthorized) {
        set({
          authState: 'needs-token',
          authError: hadToken
            ? 'That access token was not accepted. Check the token and try again.'
            : null,
          eventState: 'connecting',
        });
        return;
      }

      const [metaResult, settingsResult, connectionsResult, foldersResult, activeResult] = results;
      const patch: Partial<StudioState> = {
        authState: 'ready',
        authError: null,
      };
      if (metaResult!.status === 'fulfilled') {
        patch.meta = metaResult!.value;
      }
      if (settingsResult!.status === 'fulfilled') {
        patch.settings = settingsResult!.value.settings;
      }
      if (connectionsResult!.status === 'fulfilled') {
        const connections = connectionsResult!.value.connections;
        patch.connections = connections;
        patch.modelsByConnection = pruneModels(get().modelsByConnection, connections);
      }
      if (foldersResult!.status === 'fulfilled') {
        patch.folders = foldersResult!.value.folders;
      }
      if (activeResult!.status === 'fulfilled') {
        patch.activeGenerations = activeResult!.value.generations;
      }
      set(patch);

      const failures = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (failures.length > 0) {
        get().toast(
          'Some studio data could not be loaded. Check that the Open Field server is running.',
          'danger',
        );
      }
    },

    async submitToken(token: string) {
      const trimmed = token.trim();
      if (trimmed.length === 0) {
        set({ authError: 'Enter the access token to continue.' });
        return false;
      }
      setAuthToken(trimmed);
      storeToken(trimmed);
      set({ authState: 'checking', authError: null, eventState: 'connecting' });
      await get().bootstrap();
      if (get().authState === 'ready') {
        return true;
      }
      setAuthToken(null);
      storeToken(null);
      return false;
    },

    async forgetToken() {
      setAuthToken(null);
      storeToken(null);
      set({
        authState: 'checking',
        authError: null,
        meta: null,
        connections: [],
        modelsByConnection: {},
        modelsLoading: {},
        settings: null,
        folders: [],
        activeGenerations: [],
        eventState: 'connecting',
        toasts: [],
      });
      await get().bootstrap();
    },

    async refreshConnections() {
      try {
        const response = await api<ConnectionsResponse>('/api/connections');
        set((state) => ({
          connections: response.connections,
          modelsByConnection: pruneModels(state.modelsByConnection, response.connections),
        }));
      } catch (error) {
        reportError(error, 'Could not refresh connections.');
      }
    },

    async loadModels(connectionId: string, force = false) {
      if (!connectionId) {
        return;
      }
      const state = get();
      if (!force && state.modelsByConnection[connectionId]) {
        return;
      }
      if (state.modelsLoading[connectionId]) {
        return;
      }
      set((current) => ({
        modelsLoading: { ...current.modelsLoading, [connectionId]: true },
      }));
      try {
        const response = await api<ModelsResponse>(
          `/api/connections/${encodeURIComponent(connectionId)}/models`,
        );
        set((current) => ({
          modelsByConnection: {
            ...current.modelsByConnection,
            [connectionId]: response.models,
          },
          modelsLoading: { ...current.modelsLoading, [connectionId]: false },
        }));
      } catch (error) {
        set((current) => ({
          modelsLoading: { ...current.modelsLoading, [connectionId]: false },
        }));
        reportError(error, 'Could not load models for this connection.');
      }
    },

    setModelsForConnection(connectionId: string, models: ModelRecord[]) {
      set((current) => ({
        modelsByConnection: {
          ...current.modelsByConnection,
          [connectionId]: models,
        },
        modelsLoading: { ...current.modelsLoading, [connectionId]: false },
      }));
    },

    async updateSettings(patch: Partial<AppSettings>) {
      const base = get().settings ?? DEFAULT_SETTINGS;
      const next: AppSettings = {
        preferLocal: patch.preferLocal ?? base.preferLocal,
        favoriteModels: patch.favoriteModels ?? base.favoriteModels,
        workspaceTargets:
          patch.workspaceTargets !== undefined
            ? { ...base.workspaceTargets, ...patch.workspaceTargets }
            : base.workspaceTargets,
      };
      try {
        const response = await api<SettingsResponse>('/api/settings', {
          method: 'PUT',
          body: next,
        });
        set({ settings: response.settings });
        return true;
      } catch (error) {
        reportError(error, 'Could not save settings.');
        return false;
      }
    },

    async refreshFolders() {
      try {
        const response = await api<FoldersResponse>('/api/folders');
        set({ folders: response.folders });
      } catch (error) {
        reportError(error, 'Could not refresh folders.');
      }
    },

    async refreshActiveGenerations() {
      try {
        const response = await api<GenerationsResponse>('/api/generations?active=1&limit=100');
        set({ activeGenerations: response.generations });
      } catch (error) {
        reportError(error, 'Could not refresh active jobs.');
      }
    },

    handleServerEvent(event: ServerEvent) {
      switch (event.type) {
        case 'generation.updated': {
          set((state) => ({ generationVersion: state.generationVersion + 1 }));
          void get().refreshActiveGenerations();
          break;
        }
        case 'asset.created':
        case 'asset.updated':
        case 'asset.deleted': {
          set((state) => ({ assetsVersion: state.assetsVersion + 1 }));
          break;
        }
        case 'connection.updated': {
          set((state) => {
            const modelsByConnection = { ...state.modelsByConnection };
            const modelsLoading = { ...state.modelsLoading };
            delete modelsByConnection[event.connectionId];
            delete modelsLoading[event.connectionId];
            return { modelsByConnection, modelsLoading };
          });
          void (async () => {
            await get().refreshConnections();
            const stillExists = get().connections.some(
              (connection) => connection.id === event.connectionId,
            );
            if (stillExists && get().modelsByConnection[event.connectionId] === undefined) {
              await get().loadModels(event.connectionId, true);
            }
          })();
          break;
        }
        case 'folders.updated': {
          void get().refreshFolders();
          break;
        }
      }
    },

    toast(message: string, tone: ToastTone = 'info') {
      toastSequence += 1;
      const id = `toast_${Date.now()}_${toastSequence}`;
      set((state) => ({
        toasts: [...state.toasts.slice(-4), { id, message, tone }],
      }));
      if (typeof globalThis.setTimeout === 'function') {
        const ttl = tone === 'danger' || tone === 'warning' ? 7000 : 4500;
        globalThis.setTimeout(() => {
          get().dismissToast(id);
        }, ttl);
      }
    },

    dismissToast(id: string) {
      set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
    },

    handleUnauthorized() {
      if (get().authState === 'needs-token') {
        return;
      }
      set({
        authState: 'needs-token',
        authError: 'This server needs a valid access token. Enter it to continue.',
        eventState: 'connecting',
      });
    },
  };
});

/** Convenience for checking whether a generation belongs in the active tray. */
export function isGenerationActive(generation: GenerationView): boolean {
  return isActiveGeneration(generation);
}
