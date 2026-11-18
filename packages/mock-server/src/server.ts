import { createServer } from 'node:http';
import express, { type Express } from 'express';
import cors from 'cors';
import { MockServerStore } from './store';
import { createAuthRouter } from './routes/auth';
import { createConversationsRouter } from './routes/conversations';
import { createNotificationsRouter } from './routes/notifications';
import { createSseRouter } from './routes/sse';
import { resolveConversationConfig, type ConversationConfigOverrides } from './conversationOptions';
import type { StreamingConfigOverrides } from './streaming';
import { resolveStreamingConfig } from './streaming';

export interface CreateMockServerOptions {
  /** Injects a pre-populated store (mainly for tests that want to seed state). */
  store?: MockServerStore;
  /** Controls the scripted bot responder's streaming behavior; see {@link StreamingConfigOverrides}.
   * Defaults to streaming enabled (only for `capabilitiesVersion` 65, as on the live service) with
   * a 300-400ms per-word delay. */
  streaming?: StreamingConfigOverrides;
  /** Opt-in live-service fidelity for the conversation flow (participant-join timing); see
   * {@link ConversationConfigOverrides}. Defaults to instant chatbot presence. The end user's own
   * messages are always echoed over SSE, as on the live service. */
  conversation?: ConversationConfigOverrides;
}

export interface ListenResult {
  /** The base URL the server is listening on, e.g. `http://localhost:3001`. */
  url: string;
  close: () => Promise<void>;
}

export interface MockServer {
  app: Express;
  /** Binds a real TCP port. Pass `0` (or omit) for an OS-assigned ephemeral port. */
  listen: (port?: number) => Promise<ListenResult>;
}

/** How often the idle-session sweep runs — independent of `IDLE_SESSION_TTL_MS` itself, just
 * frequent enough that abandoned tokens don't linger in memory for long after they expire. */
const IDLE_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Builds an Express app emulating the Enhanced Chat v2.0 (MIAW) REST + SSE API surface against
 * an in-memory store. Use `app` directly for tests (e.g. via `supertest`); call `listen()` only
 * when a consumer needs a real bound port (example apps, the `start` script).
 */
export function createMockServer(options: CreateMockServerOptions = {}): MockServer {
  const store = options.store ?? new MockServerStore();
  const streaming = resolveStreamingConfig(options.streaming);
  const conversation = resolveConversationConfig(options.conversation);
  const app = express();

  // Idle sessions are already rejected lazily on access (`requireAuth`); this sweep just
  // reclaims tokens nobody ever touches again. `.unref()` so an idle mock server can still exit
  // a test process/CLI on its own rather than being kept alive by this timer.
  const sweepInterval = setInterval(() => store.sweepExpiredSessions(), IDLE_SWEEP_INTERVAL_MS);
  sweepInterval.unref();

  app.use(cors());
  app.use(express.json());

  app.use('/iamessage/api/v2', createAuthRouter(store));
  app.use('/iamessage/api/v2', createConversationsRouter(store, streaming, conversation));
  app.use('/iamessage/api/v2', createNotificationsRouter(store));
  app.use(createSseRouter(store));

  const listen = (port = 0): Promise<ListenResult> =>
    new Promise((resolve) => {
      const server = createServer(app);
      server.listen(port, () => {
        const address = server.address();
        const boundPort = typeof address === 'object' && address ? address.port : port;
        resolve({
          url: `http://localhost:${boundPort}`,
          close: () =>
            new Promise<void>((closeResolve, closeReject) => {
              clearInterval(sweepInterval);
              server.close((err) => (err ? closeReject(err) : closeResolve()));
              // `close()`'s callback only fires once every connection ends, but open SSE/
              // EventSource clients are long-lived and never close on their own — force them
              // shut so shutdown doesn't hang forever.
              server.closeAllConnections();
            }),
        });
      });
    });

  return { app, listen };
}
