import { EventEmitter } from 'node:events';
import type { SseEnvelope } from '@salesforce/chat-sdk-types';
import type { ConversationRecord, StoredFile, TokenRecord } from './types';
import { formatFrameId, parseFrameId } from './utils/frameId';

/** A published SSE frame: the envelope plus the frame `id:` clients echo back as `Last-Event-Id`. */
export interface SseFrame {
  id: string;
  envelope: SseEnvelope;
}

/** Per-subject cap on retained frames for `Last-Event-Id` replay; oldest frames drop first. */
export const MAX_REPLAY_FRAMES_PER_SUBJECT = 10_000;

/**
 * Fixed placeholder Messaging Channel record ID used for every conversation, since the mock
 * doesn't model real channel configuration.
 */
export const MOCK_CHANNEL_ADDRESS_IDENTIFIER = 'mock-channel-address';

/** How long a token may go without an authenticated request before it's treated as expired —
 * mirrors a real server-side session timeout, which this mock otherwise has no way to
 * demonstrate (tokens previously lived forever until explicitly revoked). */
export const IDLE_SESSION_TTL_MS = 60 * 60 * 1000;

/**
 * All in-memory state for a single mock-server instance, plus a pub/sub bus for streaming SSE
 * events to whichever `/eventrouter/v1/sse` connections are scoped to a given participant.
 *
 * Events are published keyed by participant *subject* rather than by conversation ID: an SSE
 * connection may be opened before the conversation it cares about is created (a legitimate
 * ordering for a real client), so subscribing by subject up front — using the same subject the
 * bearer token resolves to — reliably catches every conversation that subject later creates.
 *
 * One store per `createMockServer()` call — never shared/global — so parallel tests don't leak
 * state into each other.
 */
export class MockServerStore {
  readonly tokens = new Map<string, TokenRecord>();
  readonly conversations = new Map<string, ConversationRecord>();
  readonly files = new Map<string, StoredFile>();
  private readonly sseBus = new EventEmitter();
  /** Store-wide monotonic frame sequence; frame ids derive from it so they are strictly increasing. */
  private frameSequence = 0;
  private readonly backlogs = new Map<string, SseFrame[]>();

  constructor() {
    // A mock server may receive many concurrent SSE subscribers (one per connected client);
    // avoid Node's default max-listener warning noise.
    this.sseBus.setMaxListeners(0);
  }

  /** Registers a newly issued (or re-issued, for continuation tokens) bearer token.
   * `lastActivity` defaults to now; tests that need to simulate an already-idle token can pass
   * a backdated value explicitly. */
  issueToken(
    token: string,
    record: Omit<TokenRecord, 'lastActivity'> & { lastActivity?: number },
  ): void {
    this.tokens.set(token, { ...record, lastActivity: record.lastActivity ?? Date.now() });
  }

  /** Removes a token, e.g. on `deleteAuthenticatedAccessToken`. */
  revokeToken(token: string): void {
    this.tokens.delete(token);
  }

  /** Bumps a token's `lastActivity` to now — called by `requireAuth` on every authenticated
   * request that doesn't itself get rejected as expired. */
  touchToken(token: string): void {
    const record = this.tokens.get(token);
    if (record) {
      record.lastActivity = Date.now();
    }
  }

  /** Revokes every token whose `lastActivity` is older than `IDLE_SESSION_TTL_MS`. Idle expiry
   * is primarily enforced lazily on access (see `requireAuth`) — this sweep is a secondary
   * cleanup so tokens that are never touched again don't linger in memory indefinitely. */
  sweepExpiredSessions(now: number = Date.now()): void {
    for (const [token, record] of this.tokens) {
      if (now - record.lastActivity > IDLE_SESSION_TTL_MS) {
        this.tokens.delete(token);
      }
    }
  }

  /** Assigns the next monotonic frame id to an SSE envelope, records it in the subject's replay
   * backlog, and delivers it to every live subscriber for that participant subject. */
  publish(subject: string, envelope: SseEnvelope): SseFrame {
    this.frameSequence += 1;
    const frame: SseFrame = { id: formatFrameId(this.frameSequence), envelope };
    const backlog = this.backlogs.get(subject) ?? [];
    backlog.push(frame);
    if (backlog.length > MAX_REPLAY_FRAMES_PER_SUBJECT) {
      backlog.shift();
    }
    this.backlogs.set(subject, backlog);
    this.sseBus.emit(subject, frame);
    return frame;
  }

  /** Subscribes to SSE frames for a participant subject; returns an unsubscribe function. */
  subscribe(subject: string, listener: (frame: SseFrame) => void): () => void {
    this.sseBus.on(subject, listener);
    return () => this.sseBus.off(subject, listener);
  }

  /** The frame id of the most recently published frame store-wide (`0.0` if none yet). Issued as
   * `lastEventId` on access tokens so a client's first connect resumes "from now". */
  currentCursor(): string {
    return formatFrameId(this.frameSequence);
  }

  /** Returns the subject's retained frames published strictly after `cursor` (a valid frame id),
   * oldest first. */
  framesAfter(subject: string, cursor: string): SseFrame[] {
    const after = parseFrameId(cursor);
    if (after === undefined) {
      return [];
    }
    return (this.backlogs.get(subject) ?? []).filter((frame) => parseFrameId(frame.id)! > after);
  }

  /** Returns every conversation the given participant subject took part in. */
  conversationsForSubject(subject: string): ConversationRecord[] {
    return Array.from(this.conversations.values()).filter((c) => c.subject === subject);
  }
}
