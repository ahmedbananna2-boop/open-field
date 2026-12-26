import type { ServerResponse } from 'node:http';

export type ServerEvent =
  | { type: 'generation.updated'; generationId: string }
  | { type: 'asset.created'; assetId: string }
  | { type: 'asset.updated'; assetId: string }
  | { type: 'asset.deleted'; assetId: string }
  | { type: 'folders.updated' }
  | { type: 'connection.updated'; connectionId: string };

export type EventSubscriber = (event: ServerEvent) => void;

export interface EventHub {
  publish(event: ServerEvent): void;
  subscribe(fn: EventSubscriber): () => void;
}

/** The hub returned by createEventHub also reports its subscriber count. */
export interface EventHubWithStats extends EventHub {
  subscriberCount(): number;
}

export function createEventHub(): EventHubWithStats {
  const subscribers = new Set<EventSubscriber>();

  return {
    publish(event: ServerEvent): void {
      for (const subscriber of [...subscribers]) {
        try {
          subscriber(event);
        } catch {
          // A failing subscriber (for example a disconnected SSE client) must
          // never prevent delivery to the others.
        }
      }
    },
    subscribe(fn: EventSubscriber): () => void {
      subscribers.add(fn);
      let active = true;
      return () => {
        if (!active) {
          return;
        }
        active = false;
        subscribers.delete(fn);
      };
    },
    subscriberCount(): number {
      return subscribers.size;
    },
  };
}

export function formatSseEvent(event: ServerEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Attach an SSE response to the hub: sends headers plus an initial
 * `: heartbeat` comment, forwards every published event as an
 * `event: <type>\ndata: <json>` frame, and sends periodic heartbeat comments.
 * Cleans up the subscription and interval when the response closes.
 */
export function writeSse(res: ServerResponse, hub: EventHub, heartbeatMs = 15000): () => void {
  if (res.destroyed || res.writableEnded) {
    return () => {};
  }

  const intervalMs = Number.isFinite(heartbeatMs) && heartbeatMs > 0 ? Math.max(1, heartbeatMs) : 15000;
  let closed = false;
  let unsubscribe: (() => void) | null = null;
  let heartbeat: NodeJS.Timeout | null = null;

  const cleanup = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (unsubscribe) {
      const fn = unsubscribe;
      unsubscribe = null;
      fn();
    }
    res.off('close', cleanup);
    res.off('error', cleanup);
  };

  const write = (chunk: string): void => {
    if (closed || res.writableEnded || res.destroyed) {
      return;
    }
    try {
      res.write(chunk);
    } catch {
      cleanup();
    }
  };

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });

  // Initial heartbeat/comment so clients see the stream open immediately and
  // event frames always follow at least one comment.
  write(': heartbeat\n\n');
  unsubscribe = hub.subscribe((event) => {
    write(formatSseEvent(event));
  });
  heartbeat = setInterval(() => {
    write(': heartbeat\n\n');
  }, intervalMs);
  heartbeat.unref();
  res.on('close', cleanup);
  res.on('error', cleanup);

  return cleanup;
}
