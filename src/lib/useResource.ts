import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';
import { ApiClientError, NETWORK_ERROR_MESSAGE } from '../api/client.ts';

export interface ResourceState<T> {
  data: T | null;
  error: ApiClientError | null;
  loading: boolean;
  reload(): void;
}

function toClientError(error: unknown): ApiClientError {
  if (error instanceof ApiClientError) {
    return error;
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new ApiClientError(0, 'network_error', NETWORK_ERROR_MESSAGE);
  }
  return new ApiClientError(0, 'network_error', NETWORK_ERROR_MESSAGE);
}

/**
 * Run an abortable async loader and expose `{data, error, loading, reload}`.
 * Stale responses are discarded, and the in-flight request is aborted when
 * dependencies change or the component unmounts.
 */
export function useResource<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: DependencyList,
): ResourceState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const loaderRef = useRef(loader);

  useEffect(() => {
    loaderRef.current = loader;
  });

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);
    loaderRef
      .current(controller.signal)
      .then((result) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        setData(result);
        setError(null);
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        if (
          caught instanceof Error &&
          (caught.name === 'AbortError' || caught.name === 'TimeoutError')
        ) {
          return;
        }
        setError(toClientError(caught));
        setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
    // The caller's dependency list plus our local reload counter drive refetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, revision]);

  const reload = useCallback(() => {
    setRevision((value) => value + 1);
  }, []);

  return { data, error, loading, reload };
}
