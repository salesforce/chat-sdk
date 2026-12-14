import type {
  AccessTokenResponse,
  AcknowledgeEntriesRequest,
  AddTypingIndicatorRequest,
  AuthenticatedAccessTokenRequest,
  ContinuationAccessTokenResponse,
  ConversationId,
  ConversationRoutingStatusResponse,
  CreateConversationRequest,
  EsDeveloperNameQuery,
  ListConversationEntriesQuery,
  ListConversationEntriesResponse,
  ListConversationsQuery,
  ListConversationsResponse,
  RegisterDeviceForPushNotificationsRequest,
  SendFileRequest,
  SendMessageRequest,
  SendMessageResponse,
  UnauthenticatedAccessTokenRequest,
} from '@salesforce/chat-sdk-types';
import type { OperationRetry } from './retry';

/**
 * Request and response types of every operation core knows, keyed by {@link OperationName}. This
 * is a closed set: plugins override these operations (see {@link OperationOverrides}) and declare
 * additional ones of their own (see {@link PluginOperationSpec}) rather than widening this map.
 */
export interface OperationMap {
  /** Gets a token for an authenticated user. */
  authenticatedAccessToken: {
    request: AuthenticatedAccessTokenRequest;
    response: AccessTokenResponse;
  };
  /** Gets a token for an unauthenticated user. */
  unauthenticatedAccessToken: {
    request: UnauthenticatedAccessTokenRequest;
    response: AccessTokenResponse;
  };
  /** Revokes the current token. */
  revokeAccessToken: { request: void; response: void };
  /** Exchanges the current token for a continuation token. */
  continuationAccessToken: { request: void; response: ContinuationAccessTokenResponse };
  /** Starts a conversation. */
  createConversation: { request: CreateConversationRequest; response: void };
  /** Sends a typing indicator entry. */
  addTypingIndicator: {
    request: { conversationId: ConversationId; request: AddTypingIndicatorRequest };
    response: void;
  };
  /** Sends a message. */
  sendMessage: {
    request: { conversationId: ConversationId; request: SendMessageRequest };
    response: SendMessageResponse;
  };
  /** Sends a file as a multipart request. */
  sendFile: {
    request: { conversationId: ConversationId; request: SendFileRequest; fileData: Blob };
    response: SendMessageResponse;
  };
  /** Acknowledges conversation entries. */
  acknowledgeEntries: {
    request: { conversationId: ConversationId; request: AcknowledgeEntriesRequest };
    response: void;
  };
  /** Closes a conversation. */
  closeConversation: {
    request: { conversationId: ConversationId; query: EsDeveloperNameQuery };
    response: void;
  };
  /** Gets the routing status of a conversation. */
  getRoutingStatus: {
    request: { conversationId: ConversationId };
    response: ConversationRoutingStatusResponse;
  };
  /** Ends the messaging session of a conversation. */
  endSession: {
    request: { conversationId: ConversationId; query: EsDeveloperNameQuery };
    response: void;
  };
  /** Lists conversations. */
  listConversations: {
    request: { query?: ListConversationsQuery };
    response: ListConversationsResponse;
  };
  /** Lists the entries of a conversation. */
  listConversationEntries: {
    request: { conversationId: ConversationId; query?: ListConversationEntriesQuery };
    response: ListConversationEntriesResponse;
  };
  /** Downloads the transcript of a conversation. */
  getTranscript: {
    request: { conversationId: ConversationId; query: EsDeveloperNameQuery };
    response: Blob;
  };
  /** Registers a device for push notifications. */
  registerDevice: { request: RegisterDeviceForPushNotificationsRequest; response: void };
  /** Removes the push notification registration. */
  unregisterDevice: { request: void; response: void };
}

/** Name of an operation core knows about. */
export type OperationName = keyof OperationMap;

/**
 * Describes one HTTP request on the wire. `path` is relative to the API base path (the v2
 * `/iamessage/api/v2` by default); `basePath` replaces that prefix on the same host. Auth
 * (`Authorization: Bearer ...`) is added by the shared request path, never by the spec.
 */
export interface WireRequest {
  /** HTTP method, for example `GET` or `POST`. */
  method: string;
  /** Path relative to the API base path. */
  path: string;
  /** Replaces the default API base path (same host). Must start with `/`. */
  basePath?: string;
  /** Query-string parameters. Entries with an `undefined` value are left out. */
  query?: object;
  /** JSON-serialized, sets `Content-Type: application/json`. */
  body?: object;
  /** Sent as multipart; takes precedence over `body`. */
  formData?: FormData;
  /** Extra request headers. `Authorization` is set by the client when `requiresAuth` is on. */
  headers?: Record<string, string>;
  /** Defaults to `true`; only token-generation operations send no bearer token. */
  requiresAuth?: boolean;
  /** Per-request retry setting (see {@link OperationRetry}); `execute` fills it from
   * {@link OperationSpec.retry}. Only has an effect when the client has `retry` configured. */
  retry?: OperationRetry;
  /** Aborts the request and any retry wait; the pending call rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Operation name, reported to request-header hooks. Set by the client for named operations;
   * absent for a raw `PluginContext.request`. */
  operation?: string;
}

/** How one operation turns its request into a {@link WireRequest} and its response back into the
 * canonical result type. */
export interface OperationSpec<K extends OperationName> {
  /** Retry setting, applied only when the client has `retry` configured. Unset: idempotent
   * methods (GET/PUT/DELETE) are retried and POST (e.g. `sendMessage`) is not. `true` opts a
   * non-idempotent operation in, `false` opts out, an object also sets attempts/statuses. */
  retry?: OperationRetry;
  /**
   * Turns the operation's request into the HTTP request to send.
   *
   * @param request - The request passed to the operation.
   * @returns The HTTP request.
   */
  build(request: OperationMap[K]['request']): WireRequest;
  /** Defaults to the operation's standard decoding (JSON, empty, or `Blob`; see the built-in
   * operation of the same name). */
  parse?(response: Response): OperationMap[K]['response'] | Promise<OperationMap[K]['response']>;
}

/** Partial replacement set for the built-in operations. `'unsupported'` marks an operation as
 * absent: calling it throws {@link UnsupportedCapabilityError} and the capabilities that depend
 * on it are not provided. */
export type OperationOverrides = {
  [K in OperationName]?: OperationSpec<K> | 'unsupported';
};

/**
 * An operation a plugin adds (`ClientPlugin.additionalOperations`). It runs through the same
 * request path as core's operations (auth, retry, {@link ApiError} mapping, request-header hooks).
 * Unlike {@link OperationSpec}, `parse` is required: there is no default decoding for an operation
 * core doesn't know.
 */
export interface PluginOperationSpec<Req, Res> {
  /** Same semantics as {@link OperationSpec.retry}. */
  retry?: OperationRetry;
  /**
   * Turns the operation's request into the HTTP request to send.
   *
   * @param request - The request passed to the operation.
   * @returns The HTTP request.
   */
  build(request: Req): WireRequest;
  /**
   * Decodes the successful HTTP response.
   *
   * @param response - The 2xx response.
   * @returns The operation's result.
   */
  parse(response: Response): Res | Promise<Res>;
}

/** A plugin's additional operations by name. Names must not collide with core operations or with
 * another plugin's (a construction error). */
export type PluginOperationDefs = Record<string, PluginOperationSpec<never, unknown>>;

/** Callable form of {@link PluginOperationDefs}, as handed to the declaring plugin on
 * `PluginContext.operations`. */
export type PluginOperations<Ops extends PluginOperationDefs> = {
  readonly [K in keyof Ops]: Ops[K] extends PluginOperationSpec<infer Req, infer Res>
    ? (request: Req, options?: { signal?: AbortSignal }) => Promise<Res>
    : never;
};

type ResponseKind = 'json' | 'none' | 'blob';

const RESPONSE_KIND: Record<OperationName, ResponseKind> = {
  authenticatedAccessToken: 'json',
  unauthenticatedAccessToken: 'json',
  revokeAccessToken: 'none',
  continuationAccessToken: 'json',
  createConversation: 'none',
  addTypingIndicator: 'none',
  sendMessage: 'json',
  sendFile: 'json',
  acknowledgeEntries: 'none',
  closeConversation: 'none',
  getRoutingStatus: 'json',
  endSession: 'none',
  listConversations: 'json',
  listConversationEntries: 'json',
  getTranscript: 'blob',
  registerDevice: 'none',
  unregisterDevice: 'none',
};

/**
 * Default decoding for `name`'s response, used when its spec has no `parse`.
 *
 * @param name - The operation whose response is decoded.
 * @param response - The 2xx response.
 * @returns `undefined` for an operation with no response body, a `Blob` for `getTranscript`,
 *   otherwise the parsed JSON body.
 */
export async function parseDefaultResponse<K extends OperationName>(
  name: K,
  response: Response,
): Promise<OperationMap[K]['response']> {
  const kind = RESPONSE_KIND[name];
  if (kind === 'none') {
    return undefined as OperationMap[K]['response'];
  }
  if (kind === 'blob') {
    return (await response.blob()) as OperationMap[K]['response'];
  }
  return (await response.json()) as OperationMap[K]['response'];
}

/**
 * The v2 wire mapping: every operation core ships. Pass replacements for single entries as
 * `HttpClientOptions.operations`.
 */
export const BASE_OPERATIONS: { readonly [K in OperationName]: OperationSpec<K> } = {
  authenticatedAccessToken: {
    build: (request) => ({
      method: 'POST',
      path: '/authorization/authenticated/access-token',
      body: request,
      requiresAuth: false,
    }),
  },
  unauthenticatedAccessToken: {
    build: (request) => ({
      method: 'POST',
      path: '/authorization/unauthenticated/access-token',
      body: request,
      requiresAuth: false,
    }),
  },
  revokeAccessToken: {
    build: () => ({ method: 'DELETE', path: '/authorization/authenticated/access-token' }),
  },
  continuationAccessToken: {
    build: () => ({ method: 'GET', path: '/authorization/continuation-access-token' }),
  },
  createConversation: {
    build: (request) => ({ method: 'POST', path: '/conversation', body: request }),
  },
  addTypingIndicator: {
    build: ({ conversationId, request }) => ({
      method: 'POST',
      path: `/conversation/${conversationId}/entry`,
      body: request,
    }),
  },
  sendMessage: {
    build: ({ conversationId, request }) => ({
      method: 'POST',
      path: `/conversation/${conversationId}/message`,
      body: request,
    }),
  },
  sendFile: {
    // Builds a real `multipart/form-data` body via the platform `FormData`/`Blob` APIs (Node >= 20
    // and browsers) rather than a Node-only multipart library, so this stays isomorphic.
    // `messageEntry` is the JSON-encoded request; `fileData` is the binary payload.
    build: ({ conversationId, request, fileData }) => {
      const form = new FormData();
      form.append(
        'messageEntry',
        new Blob([JSON.stringify(request)], { type: 'application/json' }),
      );
      form.append('fileData', fileData);
      return { method: 'POST', path: `/conversation/${conversationId}/file`, formData: form };
    },
  },
  acknowledgeEntries: {
    build: ({ conversationId, request }) => ({
      method: 'POST',
      path: `/conversation/${conversationId}/acknowledge-entries`,
      body: request,
    }),
  },
  closeConversation: {
    build: ({ conversationId, query }) => ({
      method: 'DELETE',
      path: `/conversation/${conversationId}`,
      query,
    }),
  },
  getRoutingStatus: {
    build: ({ conversationId }) => ({ method: 'GET', path: `/conversation/${conversationId}` }),
  },
  endSession: {
    build: ({ conversationId, query }) => ({
      method: 'DELETE',
      path: `/conversation/${conversationId}/session`,
      query,
    }),
  },
  listConversations: {
    build: ({ query = {} }) => ({ method: 'GET', path: '/conversation/list', query }),
  },
  listConversationEntries: {
    build: ({ conversationId, query = {} }) => {
      const { entryTypeFilter, ...rest } = query;
      return {
        method: 'GET',
        path: `/conversation/${conversationId}/entries`,
        query: {
          ...rest,
          // The wire format wants a comma-joined string, not a JSON array.
          entryTypeFilter: entryTypeFilter ? entryTypeFilter.join(',') : undefined,
        },
      };
    },
  },
  getTranscript: {
    build: ({ conversationId, query }) => ({
      method: 'GET',
      path: `/conversation/${conversationId}/transcript`,
      query,
    }),
  },
  registerDevice: {
    build: (request) => ({ method: 'POST', path: '/notification-registration', body: request }),
  },
  unregisterDevice: {
    build: () => ({ method: 'DELETE', path: '/notification-registration' }),
  },
};

/**
 * Capabilities core derives from the active operation set: a capability is provided only if every
 * operation listed for it is supported. (`streaming`, the shared SSE connection, is not an HTTP
 * operation and is always provided.) Maps each capability name to the operations it needs.
 */
export const CORE_CAPABILITY_OPERATIONS: Readonly<Record<string, readonly OperationName[]>> = {
  messaging: ['createConversation', 'sendMessage'],
  session: ['closeConversation', 'endSession'],
  typing: ['addTypingIndicator'],
  fileUpload: ['sendFile'],
  acknowledgements: ['acknowledgeEntries'],
  routingStatus: ['getRoutingStatus'],
  history: ['listConversations', 'listConversationEntries'],
  transcript: ['getTranscript'],
  pushRegistration: ['registerDevice', 'unregisterDevice'],
};
