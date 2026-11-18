import type { MessagingConversationEntry, RoutingStatus } from '@salesforce/chat-sdk-types';

/**
 * Auth context attached to `Request.auth` by {@link import('./middleware/auth').requireAuth}
 * once a Bearer token has been validated against the {@link MockServerStore}.
 */
export interface AuthContext {
  token: string;
  subject: string;
  orgId: string;
  esDeveloperName: string;
  /** The `capabilitiesVersion` the token was requested with. */
  capabilitiesVersion: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    /** Populated by `requireAuth` middleware; absent on the two token-issuing endpoints. */
    auth?: AuthContext;
  }
}

/** In-memory record for an issued access/continuation token. */
export interface TokenRecord {
  subject: string;
  orgId: string;
  esDeveloperName: string;
  /** `capabilitiesVersion` the client requested at auth time; inherited by continuation tokens.
   * Omitted (e.g. in hand-seeded test records) is treated as `'1'`. */
  capabilitiesVersion?: string;
  /** Epoch ms of the last authenticated request that used this token; drives idle-session
   * expiry (see `MockServerStore.IDLE_SESSION_TTL_MS`). Set on issue, bumped on every
   * successful `requireAuth` check. */
  lastActivity: number;
}

/** In-memory record for a conversation created via `createConversation`. */
export interface ConversationRecord {
  conversationId: string;
  esDeveloperName: string;
  orgId: string;
  /** Participant subject of the end user who created this conversation. */
  subject: string;
  channelAddressIdentifier: string;
  routingStatus: RoutingStatus;
  startTimestamp: number;
  /** `0` while open; set to the close time once closed. */
  endTimestamp: number;
  isClosed: boolean;
  /** Tracks `endMessagingSession` separately from `closeConversation`, per the real API. */
  sessionEnded: boolean;
  /** `capabilitiesVersion` of the token that created the conversation; gates token streaming. */
  capabilitiesVersion: string;
  /** `false` until the chatbot participant has joined (only ever `false` when a participant-join
   * delay is configured); messages received while `false` are accepted but never answered. */
  botJoined: boolean;
  entries: MessagingConversationEntry[];
}

/** In-memory record for a file uploaded via `sendFile`. */
export interface StoredFile {
  buffer: Buffer;
  contentType: string;
  filename: string;
}
