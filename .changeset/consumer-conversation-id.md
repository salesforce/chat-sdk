---
'@salesforce/chat-sdk-adapter-auth': minor
'@salesforce/chat-sdk-adapter-broadcast-channel': minor
'@salesforce/chat-sdk-adapter-primary-link': minor
'@salesforce/chat-sdk-adapter-redux': minor
'@salesforce/chat-sdk-adapter-webstorage': minor
'@salesforce/chat-sdk-core': minor
'@salesforce/chat-sdk-logging-events': minor
'@salesforce/chat-sdk-mock-server': minor
'@salesforce/chat-sdk-react': minor
'@salesforce/chat-sdk-types': minor
---

You can now choose the conversation id the lifecycle controller uses for a new conversation, with the new `conversationId` option. The active conversation id is also now available in chat state as soon as the conversation starts (through the new `conversation:started` event), including for secondary clients, instead of only after the first message. Creating a conversation with `conversations.create` now also makes it the active one right away, rather than when its first message arrives.
