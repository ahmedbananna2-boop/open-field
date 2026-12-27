import { useEffect, useRef, useState } from 'react';

export function usePwaUpdate(): {
  updateReady: boolean;
  applyUpdate: () => void;
  dismiss: () => void;
} {
  const [updateReady, setUpdateReady] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const waitingRef = useRef<ServiceWorker | null>(null);
  const reloadStartedRef = useRef(false);

  useEffect(() => {
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then((registration) => {
          registrationRef.current = registration;
          if (registration.waiting) {
            waitingRef.current = registration.waiting;
            if (navigator.serviceWorker.controller) {
              setUpdateReady(true);
            }
          }
          registration.addEventListener('updatefound', () => {
            const installing = registration.installing;
            if (installing) {
              installing.addEventListener('statechange', () => {
                if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                  setUpdateReady(true);
                }
              });
            }
          });
        })
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!updateReady) return;
    const onControllerChange = () => {
      if (!reloadStartedRef.current) {
        reloadStartedRef.current = true;
        window.setTimeout(() => window.location.reload(), 0);
      }
    };
    navigator.serviceWorker?.addEventListener('controllerchange', onControllerChange);
    return () => {
      navigator.serviceWorker?.removeEventListener('controllerchange', onControllerChange);
    };
  }, [updateReady]);

  async function applyUpdate(): Promise<void> {
    const waiting = waitingRef.current;
    if (waiting) {
      waiting.postMessage({ type: 'SKIP_WAITING' });
    }
    if (!reloadStartedRef.current) {
      reloadStartedRef.current = true;
      window.setTimeout(() => window.location.reload(), 3000);
    }
  }

  function dismiss(): void {
    setDismissed(true);
  }

  return { updateReady: updateReady && !dismissed, applyUpdate, dismiss };
}
