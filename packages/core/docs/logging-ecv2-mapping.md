# Logging: mapping from the Enhanced Chat v2 web client

How the diagnostics of Salesforce's Enhanced Chat v2 (ECv2) web client map onto the SDK's logging.
ECv2 writes to O11y through its own logging utility; the SDK routes everything through the
[`Logger`](../README.md#logging) you register, so the same records can go to the console in
development and to your observability client in production.

Two sources produce records:

- **Core log points** (`ChatClientOptions.logger`): internal decisions and outcomes, listed below.
- **Event records** (`@salesforce/chat-sdk-logging-events`): one record per domain event, by id and
  status.

Records carry ids, statuses, counts and timings only. Message text, attachment names, tokens and raw
payloads are never logged.

## Transport

| ECv2                                                          | SDK                                                                                                                                                                                                              |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSE opened / closed                                           | `sseClient.open` (info; `reconnect` flag distinguishes the first open)                                                                                                                                           |
| SSE error, 429, unknown HTTP error, ping timeout, idle stream | `transport:error` event record (`warn`; `error` when terminal), carries the HTTP status                                                                                                                          |
| Reconnect attempt N, backoff delay                            | `sseClient.reconnect` (debug: attempt, max, delay, whether auth-related)                                                                                                                                         |
| JWT refresh before reconnect                                  | `sseClient.authRefresh` (warn, only when the refresh fails)                                                                                                                                                      |
| "SSE maximum retry attempts reached"                          | terminal `transport:error` event record (`error`)                                                                                                                                                                |
| First ping missed, falling back to long poll                  | `chatClient.transportFallback` (warn: SSE failed, switching; info: fallback preferred)                                                                                                                           |
| Long-poll start/stop/success/empty polls                      | Not logged in core: the long-poll transport is a plugin (`ClientPlugin.transportFallback`) and reports through the same `transport:error` events. Per-poll success logs are intentionally dropped (high volume). |

## Auth

| ECv2                                  | SDK                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------- |
| Auth token failure, fetch failure     | `transport:error` event record with `status`, `method`, `endpoint`                  |
| Token refresh succeeded               | `httpClient.authRefresh` (info)                                                     |
| Token refresh failed                  | `httpClient.authRefresh` (warn)                                                     |
| Replay of the failed request          | `httpClient.authReplay` (debug on success; warn when rejected again)                |
| Session cleared after an auth failure | `authRecovery.automatic` (warn) and the `auth:sessionDiscarded` event record (warn) |
| Host handled the failure              | `authRecovery.consumerHandler` (info)                                               |

## Conversation lifecycle

| ECv2                                             | SDK                                                                                                            |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Resume from list, "expected 1 open conversation" | `lifecycle.resume` (info: resumed id or none, rejected stored id, open count; warn if the continuation failed) |
| Conversation created                             | `lifecycle.claim` (info, `outcome`: `created`, `resumed` or `joined`; debug on a tolerated 409)                |
| Conversation closed                              | `lifecycle.ended` (info, `reason`: `closed` or `discarded`) and the `conversation:closed` event record         |
| Bootstrap/create failure                         | `lifecycle.start` (error)                                                                                      |
| Post-reload history refresh failure              | `lifecycle.reconcile` (debug)                                                                                  |

## Messaging

| ECv2                                                            | SDK                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Message sent / failed                                           | `message` and `transport:error` event records (id, type, sender role; no text)  |
| Delivery and read acknowledgements                              | `delivery:ack` / `read:ack` event records (debug)                               |
| Held or timed-out send                                          | `sendGate` (debug when held; warn on timeout) with conversation and message ids |
| Participant and session-status changes, routing, queue position | Event records (info/debug)                                                      |

## Voice

Voice lives in the V1 SDK, not in core. Core logs nothing for voice; the connection timeline (credentials
received, connect, mute, disconnect, errors) is the voice package's job and goes through the same
`Logger` when that package is wired up.

## Intentionally not logged

- Message text, attachment file names, citations, session-context values, tokens and JWT claims.
- Click and UI telemetry (FAB, header, carousel and button interactions, web-view overlays): these
  belong to the UI layer, not the SDK.
- Timing metrics (time to widget ready, first message, first token, voice connection) and the PDP
  product-feature events: product telemetry rather than diagnostics. Compute them from event
  timestamps in your own `Logger` or event mapper if you need them.
- Per-poll, per-token and per-keystroke events (`streaming:token`, `typing:*`).
- ECv2's raw `console` output and its debug leftovers (full data-message payloads, room objects).

## Not carried over

ECv2 log records include `configDev`, `convType`, `hostUrl`, `clientName` and JWT claims on every
record. The SDK does not add these: stamp them in your `Logger` provider (they are properties of your
deployment, not of the SDK). Records already carry `conversationId` where one applies.
