import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createPwaUpdateController,
  type PwaUpdateController,
  type UpdateContainer,
} from './update-controller.ts';

export type { PwaUpdateController, UpdateContainer } from './update-controller.ts';
export { createPwaUpdateController } from './update-controller.ts';

export function usePwaUpdate(): {
  updateReady: boolean;
  applyUpdate: () => void;
  dismiss: () => void;
} {
  const controllerRef = useRef<PwaUpdateController | null>(null);
  const [updateReady, setUpdateReady] = useState(false);

  useEffect(() => {
    const container =
      typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? (navigator.serviceWorker as unknown as UpdateContainer)
        : null;
    const controller = createPwaUpdateController({
      isProduction: Boolean(import.meta.env.PROD),
      container,
      reload: () => window.location.reload(),
    });
    controllerRef.current = controller;
    const sync = () => setUpdateReady(controller.isUpdateReady());
    const unsubscribe = controller.subscribe(sync);
    sync();
    return () => {
      unsubscribe();
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, []);

  const applyUpdate = useCallback(() => controllerRef.current?.applyUpdate(), []);
  const dismiss = useCallback(() => controllerRef.current?.dismiss(), []);

  return { updateReady, applyUpdate, dismiss };
}
