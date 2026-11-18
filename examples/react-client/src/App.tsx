import { useState } from 'react';
import type { ReactElement } from 'react';
import { Provider } from 'react-redux';
import { ChatProvider, useConversationLifecycle } from '@salesforce/chat-sdk-react';
import { ChatWidget } from './ChatWidget';
import { createChatSetup } from './chatSetup';
import { loadConfig } from './config';
import { CatalogFrame } from './CatalogFrame';
import { startPrimaryDemoHost } from './primaryDemo';
import { CONVERSATION_ID_STORAGE_KEY, conversationIdStorage } from './conversationStorage';

/** Built once for the app's whole lifetime — see `chatSetup.ts` — rather than inside the
 * component, so Vite's dev-mode Fast Refresh re-rendering `App` doesn't rebuild the client/store. */
const { client, store, adapter, continuity } = createChatSetup();
const primarySecondaryDemo = loadConfig().primarySecondaryDemo;
if (primarySecondaryDemo) {
  // Opt-in (VITE_PRIMARY_SECONDARY_DEMO=true): this client becomes the primary for the catalog iframe.
  startPrimaryDemoHost(client);
}

/** A conversation id already being persisted means a reload is resuming an ongoing conversation,
 * not starting fresh — the widget should come back open rather than minimized (BUGS.md's
 * refresh-doesn't-reopen entry). Exported (and read fresh on every call, not cached) so a test can
 * exercise this decision directly against `localStorage` without mounting the whole `App` tree —
 * `Widget` itself pulls in `createChatSetup()`'s real client/auth wiring at module scope, which
 * isn't worth standing up just to assert a `useState` initializer's input. */
export function hasPersistedConversation(): boolean {
  return localStorage.getItem(CONVERSATION_ID_STORAGE_KEY) !== null;
}

function Widget(): ReactElement {
  const [isOpen, setIsOpen] = useState(hasPersistedConversation);
  const { status, error, conversationId, startConversation } = useConversationLifecycle({
    isOpen,
    continuity,
    // The Redux adapter isn't the client's default adapter, so connection bookkeeping is ours.
    stateAdapter: adapter,
    storage: conversationIdStorage,
    requestOpen: () => setIsOpen(true),
  });

  return (
    <>
      {isOpen && (
        <ChatWidget
          status={status}
          error={error}
          conversationId={conversationId}
          onStartConversation={startConversation}
        />
      )}
      <button
        type="button"
        className="launcher-button"
        onClick={() => setIsOpen((open) => !open)}
        aria-label={isOpen ? 'Close chat' : 'Open chat'}
      >
        {isOpen ? '✕' : '💬'}
      </button>
    </>
  );
}

/**
 * Wires `@salesforce/chat-sdk-core`, `@salesforce/chat-sdk-react`, and
 * `@salesforce/chat-sdk-adapter-redux` together. `autoConnect={false}` on the provider is
 * deliberate: `useConversationLifecycle` (inside `Widget`) drives `connect()` itself so it can
 * also sequence in `conversations.create(...)` and keep the Redux adapter's connection status in
 * sync — see that hook's doc comment for why the provider's own `autoConnect` isn't a fit here.
 */
export function App(): ReactElement {
  return (
    <Provider store={store}>
      <ChatProvider client={client} autoConnect={false}>
        <div className="app-shell">
          {primarySecondaryDemo && <CatalogFrame />}
          <Widget />
        </div>
      </ChatProvider>
    </Provider>
  );
}
