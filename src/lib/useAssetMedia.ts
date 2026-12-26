import { useCallback, useEffect, useState } from 'react';
import { ApiClientError, getAuthToken } from '../api/client.ts';
import { fetchMediaBlob, mediaFilePath } from '../api/media.ts';

export interface UseAssetMediaOptions {
  enabled?: boolean;
}

export interface AssetMediaState {
  src: string | null;
  loading: boolean;
  error: ApiClientError | null;
  retry(): void;
}

interface MediaState {
  src: string | null;
  loading: boolean;
  error: ApiClientError | null;
}

const EMPTY_STATE: MediaState = { src: null, loading: false, error: null };

/**
 * Resolve the display source for an asset.
 *
 * Without an auth token the direct file URL streams natively (Range/seeking
 * included, no blob in memory). With a token, only when `enabled !== false`,
 * the file is fetched with the bearer header and exposed as an object URL
 * that is revoked on asset change, retry, or unmount.
 */
export function useAssetMedia(
  assetId: string,
  options: UseAssetMediaOptions = {},
): AssetMediaState {
  const enabled = options.enabled !== false;
  const token = getAuthToken();
  const [retryCount, setRetryCount] = useState(0);
  const [state, setState] = useState<MediaState>(EMPTY_STATE);

  useEffect(() => {
    if (!enabled || !assetId) {
      setState(EMPTY_STATE);
      return;
    }
    if (!token) {
      setState({ src: mediaFilePath(assetId), loading: false, error: null });
      return;
    }

    const controller = new AbortController();
    let active = true;
    let objectUrl: string | null = null;
    setState({ src: null, loading: true, error: null });

    fetchMediaBlob(mediaFilePath(assetId), { signal: controller.signal })
      .then((blob) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setState({ src: objectUrl, loading: false, error: null });
      })
      .catch((caught: unknown) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        if (caught instanceof Error && caught.name === 'AbortError') {
          return;
        }
        const error =
          caught instanceof ApiClientError
            ? caught
            : new ApiClientError(0, 'network_error', "Can't reach the Open Field server. Is it running?");
        setState({ src: null, loading: false, error });
      });

    return () => {
      active = false;
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };
  }, [assetId, enabled, token, retryCount]);

  const retry = useCallback(() => {
    setRetryCount((value) => value + 1);
  }, []);

  if (!enabled || !assetId) {
    return { src: null, loading: false, error: null, retry };
  }
  if (!token) {
    return { src: mediaFilePath(assetId), loading: false, error: null, retry };
  }
  return { ...state, retry };
}
