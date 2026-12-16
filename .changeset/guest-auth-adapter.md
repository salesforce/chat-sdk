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

Added `createGuestAuthAdapter`, a production-ready auth adapter for guest chats. It supports reCAPTCHA, resuming a guest after a page reload, and token refresh without losing the conversation. `createRestAuthAdapter` also gained `getCaptchaToken`, so signed-in token requests can pass reCAPTCHA. The `'unauthenticated'` mode of `createDevAuthAdapter` is deprecated in favor of `createGuestAuthAdapter`, and its `revoke()` no longer calls the service.

Behavior changes:

- The auth adapters now log through the client's logger.
- A throwing `onTokenRefresh` or `onAccessToken` no longer fails the token call.
- Concurrent `continuation()` calls share one request.
