# @salesforce/chat-sdk-react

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

To choose the id of each new conversation, pass `conversationId: () => string | Promise<string>`.
It is read at create time, and only when nothing was resumed, stored, or claimed by another tab
(precedence: resumed, then stored or claimed, then yours, then generated). Return a fresh id each
time. The id is in `useConversation().conversationId` from creation, before the first message.
Ids are expected to be UUIDs; a warning is logged when the value is not UUID-shaped. Any successful
`conversations.create` makes that id the active one, so creating a second conversation in the
background switches `useConversation().conversationId` right away.

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list and the `examples/react-client` reference app.
