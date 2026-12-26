import {
  getClientFetch,
  getClientToken,
  isAbortError,
  notifyUnauthorized,
} from './client.ts';

/** Mirrors the server's SSE event payloads (see server/events.ts). */
export type ServerEvent =
  | { type: 'generation.updated'; generationId: string }
  | { type: 'asset.created'; assetId: string }
  | { type: 'asset.updated'; assetId: string }
  | { type: 'asset.deleted'; assetId: string }
  | { type: 'folders.updated' }
  | { type: 'connection.updated'; connectionId: string };

export interface ParsedSseEvent {
  event: string;
  data: string;
}

/**
 * Incremental Server-Sent Events parser. Feed decoded text chunks in any
 * split; events are returned once their terminating blank line arrives.
 */
export function createSseParser(): (chunk: string) => ParsedSseEvent[] {
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];

  return (chunk: string): ParsedSseEvent[] => {
    const events: ParsedSseEvent[] = [];
    buffer += chunk;
    let start = 0;

    const processLine = (rawLine: string): void => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line === '') {
        if (dataLines.length > 0) {
          const data = dataLines.join('\n');
          if (data.length > 0) {
            events.push({ event: eventName || 'message', data });
          }
        }
        eventName = '';
        dataLines = [];
        return;
      }
      if (line.startsWith(':')) {
        return;
      }
      const colon = line.indexOf(':');
      let field: string;
      let value: string;
      if (colon === -1) {
        field = line;
        value = '';
      } else {
        field = line.slice(0, colon);
        value = line.slice(colon + 1);
        if (value.startsWith(' ')) {
          value = value.slice(1);
        }
      }
      if (field === 'event') {
        eventName = value;
      } else if (field === 'data') {
        dataLines.push(value);
      }
    };

    while (true) {
      const newline = buffer.indexOf('\n', start);
      if (newline === -1) {
        break;
      }
      processLine(buffer.slice(start, newline));
      start = newline + 1;
    }
    buffer = buffer.slice(start);
    return events;
  };
}

/**
 * Deterministic reconnect backoff in milliseconds: 1s, 2s, 4s, 8s, then
 * capped at 15s. Invalid attempts fall back to the first step.
 */
export function reconnectDelay(attempt: number): number {
  const step = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return Math.min(15_000, 1000 * 2 ** Math.min(step, 10));
}

export interface SubscribeEventsHandlers {
  onEvent: (event: ServerEvent) => void;
  onOpen?: () => void;
  onAuthError?: () => void;
  /** Optional UI hook fired before each reconnect wait. */
  onReconnecting?: () => void;
}

function isServerEvent(value: unknown): value is ServerEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return typeof (value as { type?: unknown }).type === 'string';
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Subscribe to `/api/events` using fetch streaming (EventSource cannot send an
 * Authorization header). Parses SSE and JSON, drops malformed frames, and
 * reconnects with capped jittered backoff until `signal` aborts. A 401 calls
 * `onAuthError` and stops permanently.
 */
export async function subscribeEvents(
  handlers: SubscribeEventsHandlers,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return;
  }
  let attempt = 0;

  const handleRaw = (raw: ParsedSseEvent): boolean => {
    let payload: unknown;
    try {
      payload = JSON.parse(raw.data);
    } catch {
      return true;
    }
    if (!isServerEvent(payload)) {
      return true;
    }
    try {
      handlers.onEvent(payload);
    } catch {
      // Keep the stream alive even if a consumer callback fails.
    }
    return !signal.aborted;
  };

  while (!signal.aborted) {
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      const headers = new Headers({ Accept: 'text/event-stream' });
      const token = getClientToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const response = await getClientFetch()('/api/events', {
        method: 'GET',
        headers,
        signal,
      });
      if (signal.aborted) {
        return;
      }
      if (response.status === 401) {
        notifyUnauthorized();
        handlers.onAuthError?.();
        return;
      }
      if (!response.ok || !response.body) {
        throw new Error(`SSE connection failed with status ${response.status}.`);
      }

      attempt = 0;
      handlers.onOpen?.();
      reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      const parse = createSseParser();
      let aborted = false;
      const onAbort = (): void => {
        aborted = true;
        void reader?.cancel().catch(() => {});
      };
      signal.addEventListener('abort', onAbort, { once: true });

      try {
        while (!signal.aborted && !aborted) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          if (value) {
            for (const raw of parse(decoder.decode(value, { stream: true }))) {
              if (!handleRaw(raw)) {
                return;
              }
            }
          }
        }
        if (!signal.aborted && !aborted) {
          for (const raw of parse(decoder.decode())) {
            if (!handleRaw(raw)) {
              return;
            }
          }
        }
      } catch (error) {
        if (signal.aborted || isAbortError(error)) {
          return;
        }
        // Fall through to the reconnect wait.
      } finally {
        signal.removeEventListener('abort', onAbort);
        try {
          reader.releaseLock();
        } catch {
          // Reader may already be released by cancel().
        }
      }
    } catch (error) {
      if (signal.aborted || isAbortError(error)) {
        return;
      }
      // Transient network/HTTP failure: fall through to reconnect.
    }

    if (signal.aborted) {
      return;
    }
    handlers.onReconnecting?.();
    const jittered = reconnectDelay(attempt) * (0.8 + Math.random() * 0.4);
    attempt += 1;
    const waited = await sleepAbortable(Math.round(jittered), signal);
    if (!waited) {
      return;
    }
  }
}
