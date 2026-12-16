import { createGuestAuthAdapter } from '@salesforce/chat-sdk-adapter-auth';
import { createBroadcastChannelCoordinator } from '@salesforce/chat-sdk-adapter-broadcast-channel';
import { configureChatStore } from '@salesforce/chat-sdk-adapter-redux';
import type { ChatStore, ReduxStateAdapter } from '@salesforce/chat-sdk-adapter-redux';
import { createWebStorageContinuity } from '@salesforce/chat-sdk-adapter-webstorage';
import type { WebStorageContinuity } from '@salesforce/chat-sdk-adapter-webstorage';
import { ChatClient } from '@salesforce/chat-sdk-core';
import type { AuthAdapter, InstanceCoordinator } from '@salesforce/chat-sdk-core';
import { CONVERSATION_ID_STORAGE_KEY } from './conversationStorage';
import { loadConfig } from './config';
import type { AppConfig } from './config';

export interface ChatSetup {
  client: ChatClient;
  store: ChatStore;
  adapter: ReduxStateAdapter;
  /** Exposed so `useConversationLifecycle` can call `replay()` before `connect()` — see that
   * hook's doc comment for why replay has to happen first. */
  continuity: WebStorageContinuity;
  /** Exposed so `useConversationLifecycle` can `claim()` a conversation id and call
   * `hasOtherInstances()` on restore, to decide whether it's the sole tab and should reconcile its
   * replayed transcript against the server. */
  coordinator: InstanceCoordinator;
}

/** Storage key the guest token is cached under — shared across tabs so each tab's independent
 * SSE connection authenticates as the *same* participant subject, matching how real ECv2
 * (Salesforce's internal production client) stores its token in `localStorage` rather than
 * per-tab memory. Without this, two tabs would each mint their own anonymous subject and never
 * observe each other's conversation over SSE at all — `adapter-broadcast-channel` would only ever
 * relay locally-originated events, never dedupe real server deliveries. */
const AUTH_TOKEN_STORAGE_KEY = 'chat:example:authToken';

/** Namespaces the `BroadcastChannel` this example uses so it never cross-talks with some other,
 * unrelated app instance of this SDK that happens to be open on the same origin. */
const APP_ID = 'example-react-client';

/**
 * Seeds `getAccessToken()`'s cache from `localStorage` (so a reload resumes the same subject —
 * see `AUTH_TOKEN_STORAGE_KEY`'s doc comment) via `initialToken`, and writes every new token back
 * through `onTokenRefresh`, including one from a continuation, so the stored token never goes
 * stale. When `AuthRecoveryController` calls `revoke()` on an expired-token error, the adapter
 * genuinely refetches a fresh guest token instead of being stuck, and `onRevoke` drops the stored
 * token so a reload cannot resume the abandoned guest.
 *
 * A deployment with reCAPTCHA enabled also needs `getCaptchaToken`, which should resolve to a fresh
 * reCAPTCHA token on every call; the mock server does not require one, so this example omits it.
 */
function createAuthAdapter(config: AppConfig): AuthAdapter {
  const cachedToken = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) ?? undefined;
  return createGuestAuthAdapter({
    scrtUrl: config.scrtUrl,
    orgId: config.orgId,
    esDeveloperName: config.esDeveloperName,
    platform: 'Web',
    // The mock server (like the live service) only streams tokens for capabilitiesVersion 65.
    capabilitiesVersion: '65',
    initialToken: cachedToken,
    onTokenRefresh: (token) => {
      localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    },
    onRevoke: () => {
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    },
  });
}

/**
 * Builds the client + Redux store/adapter this example wires together, mirroring
 * `examples/cli/src/index.ts`'s `createGuestAuthAdapter` + `ChatClient` construction but
 * adding the Redux plumbing `adapter-redux`'s own docs call out as *not* automatic:
 * `stateAdapter` passed into `ChatClient` only becomes the source of truth for
 * `client.state` (what `@salesforce/chat-sdk-react`'s hooks read) — it still needs domain
 * events and connection-status changes pushed into it explicitly.
 *
 * Also wires the two continuity/middleware adapters as a live demonstration of
 * `ChatClientOptions.middleware` (see the root README's "Middleware & continuity"
 * section): `adapter-webstorage` persists every event so a reload can rehydrate the transcript,
 * and `adapter-broadcast-channel` syncs/dedupes events across tabs open on the same conversation.
 * Broadcast runs first so a cross-tab duplicate is vetoed before webstorage would persist it a
 * second time.
 *
 * Called once (see `App.tsx`'s `useState(() => createChatSetup())`) since both the client and the
 * store are meant to live for the lifetime of the app, not be rebuilt on every render.
 */
export function createChatSetup(): ChatSetup {
  const config = loadConfig();
  const { store, adapter } = configureChatStore();

  const authAdapter = createAuthAdapter(config);

  // Defaults to IndexedDB (see `WebStorageContinuityOptions.backend`'s doc comment) — no explicit
  // `backend` needed here since that default is exactly what this example wants.
  const continuity = createWebStorageContinuity({
    key: 'chat:example:events',
  });
  // The client attaches the coordinator and always runs its relay ahead of `middleware`, so
  // broadcast still vetoes a cross-tab duplicate before webstorage persists it a second time.
  const coordinator = createBroadcastChannelCoordinator({
    channelName: 'chat:example:sync',
    appId: APP_ID,
    claimKey: CONVERSATION_ID_STORAGE_KEY,
  });

  const client = new ChatClient({
    scrtUrl: config.scrtUrl,
    orgId: config.orgId,
    esDeveloperName: config.esDeveloperName,
    authAdapter,
    stateAdapter: adapter,
    instanceCoordinator: coordinator,
    middleware: [continuity.middleware],
  });

  // Not auto-wired by the client for a supplied `stateAdapter` (only its own built-in
  // `InMemoryStateAdapter` gets that treatment) — see `ReduxStateAdapter.handleDomainEvent`'s doc
  // comment in `@salesforce/chat-sdk-adapter-redux`.
  client.addEventListener({ predicate: () => true }, (event) => {
    adapter.handleDomainEvent(event);
  });

  return { client, store, adapter, continuity, coordinator };
}
