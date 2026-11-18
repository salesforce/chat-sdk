import { Router } from 'express';
import { getSseEventName } from '@salesforce/chat-sdk-types';
import type { MockServerStore, SseFrame } from '../store';
import { parseFrameId } from '../utils/frameId';
import { requireAuth, sendError } from '../middleware/auth';

/** Heartbeat interval so idle `EventSource` clients/proxies don't time the connection out. */
const HEARTBEAT_INTERVAL_MS = 15_000;

export function createSseRouter(store: MockServerStore): Router {
  const router = Router();

  router.get('/eventrouter/v1/sse', requireAuth(store), (req, res) => {
    const orgId = req.header('x-org-id');
    if (!orgId) {
      sendError(res, 400, 'X-Org-Id header is required.');
      return;
    }
    // Like the real service, the cursor is a previous frame's own `id:` (e.g. `3603876653.0`),
    // not `conversationEntry.identifier`; anything unparseable is a 400. Absent/empty means live-only.
    const lastEventId = req.header('last-event-id') || undefined;
    if (lastEventId !== undefined && parseFrameId(lastEventId) === undefined) {
      sendError(res, 400, `For input string: "${lastEventId}"`);
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = ({ id, envelope }: SseFrame): void => {
      // The real API sends every frame as a named event (e.g. `CONVERSATION_MESSAGE`,
      // `CONVERSATION_STREAMING_TOKEN`), not the SSE default of an unnamed "message" event — see
      // ENTRY_TYPE_TO_SSE_EVENT_NAME's doc comment. Matching that here is what exercises
      // SseClient's named-event listeners against a local server instead of only the generic one.
      const eventName = getSseEventName(envelope.conversationEntry.entryType);
      const eventLine = eventName ? `event: ${eventName}\n` : '';
      res.write(`id: ${id}\n${eventLine}data: ${JSON.stringify(envelope)}\n\n`);
    };
    // Replay and subscribe in the same tick so no frame can fall between the two.
    if (lastEventId !== undefined) {
      store.framesAfter(req.auth!.subject, lastEventId).forEach(send);
    }
    const unsubscribe = store.subscribe(req.auth!.subject, send);

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, HEARTBEAT_INTERVAL_MS);
    // Don't let a forgotten open connection keep the Node event loop (and test runner) alive.
    heartbeat.unref();

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  return router;
}
