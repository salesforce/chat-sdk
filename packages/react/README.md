# @salesforce/chat-sdk-react

> **Beta:** This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion. Any use of the Beta Service is subject to the applicable Beta Services Terms provided at [Agreements and Terms](https://www.salesforce.com/company/legal/agreements/).

Hooks-first, unstyled React bindings for `@salesforce/chat-sdk-core`: `useConnectionState`,
`useConversation`, `useMessages`, `useSendMessage`, `useTypingIndicator`, `useParticipants`, `useConversationLifecycle`, and
headless components (`MessageList`, `Composer`, `TypingIndicator`, `ConnectionStatus`) with no
bundled styling.

## Install

```sh
npm install @salesforce/chat-sdk-react @salesforce/chat-sdk-core react
```

## Usage

```tsx
import { ChatClient } from '@salesforce/chat-sdk-core';
import { ChatProvider, useMessages, useSendMessage } from '@salesforce/chat-sdk-react';

const client = new ChatClient({/* ... */});

function ChatWidget() {
  const messages = useMessages();
  const sendMessage = useSendMessage();
  return (
    <div>
      {messages.map((m) => (
        <div key={m.id}>{m.text}</div>
      ))}
      <button onClick={() => sendMessage('hello')}>Send</button>
    </div>
  );
}

export function App() {
  return (
    <ChatProvider client={client}>
      <ChatWidget />
    </ChatProvider>
  );
}
```

`ChatProvider` never constructs the client itself — wire up whichever `AuthAdapter`/
`StateAdapter` you need and pass the instance in.

## Conversation lifecycle

`useConversationLifecycle` wraps core's `ConversationLifecycleController`: connect, claim or create a
conversation, recover after a reload, coordinate with other tabs, and restart. Use it with
`<ChatProvider autoConnect={false}>`, since the controller owns `connect()`.

```tsx
const { status, conversationId, error, startConversation } = useConversationLifecycle({
  isOpen, // nothing connects while false
  continuity, // optional, e.g. createWebStorageContinuity(...)
  stateAdapter, // optional; needed with an injected adapter such as adapter-redux
  requestOpen: () => setIsOpen(true), // a sibling tab started a conversation while this one is closed
});
```

`status` is `idle | connecting | ready | ended | error`; call `startConversation()` to restart once it
is `ended`. Pass stable `continuity`, `stateAdapter` and `storage` instances (they are read once).
See core's README for details.

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list and the `examples/react-client` reference app.
