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

Breaking: the minimum supported Node version is now 22.12 (was 20). Node 20 and 21 are no longer supported. The SDK is tested on Node 24 in CI. This lets the SDK take `eventsource` 5.x, which needs Node >= 22.12.
