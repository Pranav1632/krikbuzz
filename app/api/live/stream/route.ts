import { getBus } from '@/server/bus';
import { getLivePollMs, listLiveMatches, type LiveMatch } from '@/server/services/liveService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const KEEPALIVE_MS = 15_000;

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * GET /api/live/stream — Server-Sent Events stream for real live-score list updates.
 * Sends the current cached snapshot immediately, then pushes updated match lists whenever the
 * background poller publishes a `live_update` event (locally or across Redis cluster workers).
 * Clients fall back automatically to `/api/live/matches` polling if SSE drops.
 */
export async function GET(req: Request): Promise<Response> {
  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const safeEnqueue = (chunk: string): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          teardown();
        }
      };

      const unsubscribe = getBus().subscribe((event) => {
        if (event.type !== 'live_update' || !Array.isArray(event.matches)) return;
        const fetchedAt = typeof event.fetchedAt === 'number' ? event.fetchedAt : Date.now();
        safeEnqueue(
          formatSseEvent('live', {
            matches: event.matches as LiveMatch[],
            meta: {
              source: 'cricbuzz',
              servedAt: Date.now(),
              fetchedAt,
              cache: 'fresh',
              cacheAgeMs: Math.max(0, Date.now() - fetchedAt),
              stale: false,
              pollIntervalMs: getLivePollMs(),
              stats: null,
              breaker: null,
              lastError: null,
              lastSuccessAt: fetchedAt,
            },
          }),
        );
      });

      const keepAlive = setInterval(() => {
        safeEnqueue(': keepalive\n\n');
      }, KEEPALIVE_MS);
      keepAlive.unref?.();

      const teardown = (): void => {
        if (closed) return;
        closed = true;
        clearInterval(keepAlive);
        unsubscribe();
        req.signal.removeEventListener('abort', teardown);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      cleanup = teardown;
      req.signal.addEventListener('abort', teardown, { once: true });

      // Push initial snapshot right away so the client doesn't wait for the next upstream change.
      void listLiveMatches()
        .then((initial) => {
          safeEnqueue(formatSseEvent('live', initial));
        })
        .catch(() => {
          safeEnqueue(': snapshot-unavailable\n\n');
        });
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
