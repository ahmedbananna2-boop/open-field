import { useEffect, useRef } from 'react';
import { useStudio } from '../store/studio.ts';

/** Trigger the initial studio bootstrap once on mount. */
export function useBootstrap(): void {
  const bootstrap = useStudio((state) => state.bootstrap);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    void bootstrap();
  }, [bootstrap]);
}
