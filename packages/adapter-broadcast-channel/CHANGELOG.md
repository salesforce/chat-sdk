# @salesforce/chat-sdk-adapter-broadcast-channel

## 0.4.0

### Minor Changes

- 5af543c: You can now choose the conversation id the lifecycle controller uses for a new conversation, with the new `conversationId` option. The active conversation id is also now available in chat state as soon as the conversation starts (through the new `conversation:started` event), including for secondary clients, instead of only after the first message. Creating a conversation with `conversations.create` now also makes it the active one right away, rather than when its first message arrives.
- d1f70c0: Added `createGuestAuthAdapter`, a production-ready auth adapter for guest chats. It supports reCAPTCHA, resuming a guest after a page reload, and token refresh without losing the conversation. `createRestAuthAdapter` also gained `getCaptchaToken`, so signed-in token requests can pass reCAPTCHA. The `'unauthenticated'` mode of `createDevAuthAdapter` is deprecated in favor of `createGuestAuthAdapter`, and its `revoke()` no longer calls the service.
  
  Behavior changes:
  
  - The auth adapters now log through the client's logger.
  - A throwing `onTokenRefresh` or `onAccessToken` no longer fails the token call.
  - Concurrent `continuation()` calls share one request.
- 973cf78: Breaking: the minimum supported Node version is now 24.22.1 (was 20). Node 20, 21, 22 and 23 are no longer supported. The SDK is built and tested on Node 24 in CI.

### Patch Changes

- Updated dependencies [5af543c]
- Updated dependencies [d1f70c0]
- Updated dependencies [973cf78]
  - @salesforce/chat-sdk-core@0.4.0
  - @salesforce/chat-sdk-types@0.4.0
