export interface UpdateWorker {
  state: string;
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: () => void): void;
}

export interface UpdateRegistration {
  waiting: UpdateWorker | null;
  installing: UpdateWorker | null;
  addEventListener(type: string, listener: () => void): void;
}

export interface UpdateContainer {
  controller: unknown;
  register(scriptURL: string, options: unknown): Promise<UpdateRegistration>;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface PwaUpdateController {
  isUpdateReady(): boolean;
  applyUpdate(): void;
  dismiss(): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export interface PwaUpdateOptions {
  isProduction: boolean;
  container: UpdateContainer | null;
  reload: () => void;
  schedule?: (callback: () => void, ms: number) => unknown;
  cancelSchedule?: (id: unknown) => void;
}

const UPDATE_FALLBACK_MS = 3000;

export function createPwaUpdateController(options: PwaUpdateOptions): PwaUpdateController {
  const container = options.container;
  const schedule =
    options.schedule ?? ((callback: () => void, ms: number) => globalThis.setTimeout(callback, ms));
  const cancelSchedule =
    options.cancelSchedule ??
    ((id: unknown) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>));

  const listeners = new Set<() => void>();
  let updateReady = false;
  let dismissed = false;
  let disposed = false;
  let applying = false;
  let reloadStarted = false;
  let waiting: UpdateWorker | null = null;
  let fallbackId: unknown = null;

  function notify(): void {
    for (const listener of listeners) listener();
  }

  function isUpdateReady(): boolean {
    return updateReady && !dismissed;
  }

  function markUpdate(worker: UpdateWorker | null): void {
    if (disposed) return;
    if (!container?.controller) return;
    if (!worker) return;
    waiting = worker;
    if (!updateReady) {
      const wasReady = isUpdateReady();
      updateReady = true;
      if (isUpdateReady() !== wasReady) notify();
    }
  }

  function watchInstalling(registration: UpdateRegistration, worker: UpdateWorker | null): void {
    if (!worker) return;
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed') {
        markUpdate(registration.waiting ?? worker);
      }
    });
  }

  function reloadOnce(): void {
    if (reloadStarted) return;
    reloadStarted = true;
    if (fallbackId !== null) {
      cancelSchedule(fallbackId);
      fallbackId = null;
    }
    options.reload();
  }

  function onControllerChange(): void {
    if (disposed || !applying) return;
    reloadOnce();
  }

  if (options.isProduction && container) {
    container.addEventListener('controllerchange', onControllerChange);
    Promise.resolve(container.register('/sw.js', { scope: '/', updateViaCache: 'none' }))
      .then((registration) => {
        if (disposed) return;
        if (registration.waiting) markUpdate(registration.waiting);
        watchInstalling(registration, registration.installing);
        registration.addEventListener('updatefound', () => {
          watchInstalling(registration, registration.installing);
        });
      })
      .catch(() => {});
  }

  function applyUpdate(): void {
    if (disposed || applying) return;
    applying = true;
    const target = waiting;
    if (!target) {
      reloadOnce();
      return;
    }
    target.postMessage({ type: 'SKIP_WAITING' });
    if (fallbackId === null && !reloadStarted) {
      fallbackId = schedule(() => {
        fallbackId = null;
        reloadOnce();
      }, UPDATE_FALLBACK_MS);
    }
  }

  function dismiss(): void {
    if (disposed || dismissed) return;
    const wasReady = isUpdateReady();
    dismissed = true;
    if (isUpdateReady() !== wasReady) notify();
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    applying = false;
    container?.removeEventListener('controllerchange', onControllerChange);
    if (fallbackId !== null) {
      cancelSchedule(fallbackId);
      fallbackId = null;
    }
    listeners.clear();
  }

  return { isUpdateReady, applyUpdate, dismiss, subscribe, dispose };
}
