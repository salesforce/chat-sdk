import type {
  CreateConversationRequest,
  ListConversationsResponse,
} from '@salesforce/chat-sdk-types';
import type { InstanceCoordinator } from '../adapters/InstanceCoordinator';
import type { ConnectionStatus } from '../adapters/StateAdapter';
import type { DomainEvent } from '../events/DomainEvent';
import { buildConversationStartedEvent } from '../events/conversationStarted';
import { ApiError } from '../http/ApiError';
import type { ChatClient } from '../ChatClient';
import type { ConversationIdStorage } from './ConversationIdStorage';
import { createLocalConversationIdStorage } from './ConversationIdStorage';
import type { ConversationResumeOptions, ConversationResumeResult } from './conversationResume';
import { ConversationResumeError, selectResumableConversation } from './conversationResume';

/**
 * - `idle`: nothing has connected or claimed a conversation yet (the bootstrap waits for the
 *   first `setOpen(true)` or `start()`).
 * - `connecting`: the initial bootstrap, or a `start()` restart, is in flight.
 * - `ready`: a conversation is active and usable.
 * - `ended`: the conversation closed (`conversation:closed`) or was discarded
 *   (`auth:sessionDiscarded`); nothing auto-restarts it, `start()` is required.
 * - `error`: the bootstrap or a restart failed.
 */
export type LifecycleStatus = 'idle' | 'connecting' | 'ready' | 'ended' | 'error';

/** The state of a {@link ConversationLifecycleController} at one moment. */
export interface ConversationLifecycleSnapshot {
  /** Where the controller is in its lifecycle. */
  status: LifecycleStatus;
  /** The active (or most recently active) conversation id; stale while `ended`. Until the claim
   * settles, it is the stored id or a generated placeholder, not the id from the `conversationId`
   * option. */
  conversationId: string;
  /** Why the bootstrap or restart failed. `null` unless `status` is `'error'`. */
  error: Error | null;
  /** What the server-side resume decided on the initial bootstrap. `null` until it has run, and
   * always `null` without the `resume` option. */
  resume: ConversationResumeResult | null;
}

/** What the controller needs from a continuity adapter (`adapter-webstorage` satisfies it). */
export interface LifecycleContinuity {
  /** Rehydrates local state by feeding stored events to `dispatch`. */
  replay(dispatch: (event: DomainEvent) => void): Promise<void> | void;
  /** Forgets the stored events of the conversation that just ended. */
  clear(): Promise<void> | void;
}

/**
 * Connection bookkeeping the client only does for its own default `InMemoryStateAdapter`. Supply
 * this when you inject a `stateAdapter` (`ReduxStateAdapter` already has both methods).
 */
export interface LifecycleStateHooks {
  /** Sets `ChatState.connectionStatus`. */
  setConnectionStatus(status: ConnectionStatus): void;
  /** Clears the transcript and conversation state when a conversation ends. */
  resetConversation(): void;
}

/** Options for {@link ConversationLifecycleController}. Only `client` is required. */
export interface ConversationLifecycleControllerOptions {
  /** The client whose conversation this controller manages. */
  client: ChatClient;
  /** Replayed once before the first connect, and cleared when a conversation ends. */
  continuity?: LifecycleContinuity;
  /** Connection bookkeeping hooks for an injected `stateAdapter` (see {@link LifecycleStateHooks}).
   * Omit when the client uses its default state adapter. */
  stateAdapter?: LifecycleStateHooks;
  /** Where the claimed conversation id lives. Defaults to `localStorage` (see
   * {@link createLocalConversationIdStorage}); the client's `instanceCoordinator.claim` must write
   * to the same place. */
  storage?: ConversationIdStorage;
  /** Called when a sibling instance claims a conversation while this one is minimized, so the host
   * can open the widget; the controller never owns the open state. */
  requestOpen?: () => void;
  /** Opts in to resuming from the server on the initial bootstrap: continuation, then a list of
   * open conversations, so a stored id the server closed is never resumed and a session started
   * by another client is picked up. See {@link ConversationResumeOptions}. Omitted =
   * the stored or claimed id is trusted as is. */
  resume?: ConversationResumeOptions;
  /** Supplies the create parameters (`routingAttributes`, `language`, `conversationModes`) each
   * time a new conversation is created. Called at create time, after any `deferCreate` hold and
   * only when this instance actually creates (not when resuming or when a sibling won the claim),
   * so values such as prechat answers can be read late. Omitted = `create({ conversationId })`. */
  createParams?: () => ConversationCreateParams | Promise<ConversationCreateParams>;
  /** Supplies the id for each new conversation this instance creates, instead of a generated one,
   * e.g. to correlate it with a consumer-side session. Called at create time, after any
   * `deferCreate` hold (like `createParams`), and only when it could win: never when resuming, and
   * never when a stored or sibling-claimed id already exists. Precedence: resumed > stored or
   * claimed > supplied > generated (`crypto.randomUUID()`). If a sibling claims an id while this
   * runs, the sibling's wins and a warning is logged. Ids are expected to be UUIDs (the SDK's own
   * are); only a non-empty string is required, and a warning is logged when the value is not
   * UUID-shaped. Return a fresh id every time: when a conversation closes its stored id is
   * cleared, so returning the closed id again would try to create it again. A rejection or an
   * empty string fails the bootstrap (status `error`) like a rejecting `createParams` does.
   * Omitted = a generated id. */
  conversationId?: () => string | Promise<string>;
  /** Holds each new (non-resumed) conversation's create until
   * {@link ConversationLifecycleController.releaseCreate} is called, e.g. after the prechat form
   * is submitted. The bootstrap stays `connecting` meanwhile. A
   * resumed conversation, or one a sibling already claimed, never waits, and a sibling's claim ends
   * a wait in progress: this instance joins that conversation instead of creating one. Each release
   * covers one create, so a restart after the conversation ends waits again. Default `false`:
   * create immediately. */
  deferCreate?: boolean;
}

/** The create parameters a consumer can supply. The id is not one of them: it comes from the
 * `conversationId` option (or is generated), because it must be settled before the claim. */
export type ConversationCreateParams = Omit<
  CreateConversationRequest,
  'conversationId' | 'esDeveloperName'
>;

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Caps how many recent entries a sole-instance reconciliation fetches. */
const RECONCILE_ENTRY_LIMIT = 50;

/**
 * Framework-agnostic conversation lifecycle: the one-time `replay()` -> `client.connect()` ->
 * claim/create bootstrap, refresh recovery, cross-instance claim arbitration (through the client's
 * `InstanceCoordinator`), sole-instance reconciliation, and restart handling.
 *
 * It never connects while closed: the bootstrap runs on the first `setOpen(true)`, and again on a
 * later closed -> open transition if the conversation `ended` meanwhile (opening is the explicit
 * action that justifies one auto-start). Restarting while already open needs an explicit
 * `start()`. A conversation that ends (`conversation:closed`, `auth:sessionDiscarded`) is never
 * restarted automatically.
 *
 * By default a stored or claimed id is trusted without asking the server. With the `resume` option
 * the initial bootstrap first runs a continuation exchange and lists the open conversations, and
 * resumes only an id the server reports as open (see {@link ConversationResumeOptions}).
 *
 * Once the bootstrap settles on a conversation, the controller dispatches `conversation:started`
 * through `client.dispatch`, so `ChatState.conversationId` is set before any message arrives. It
 * does so when the instance resumed or joined a conversation, and when the create answered 409.
 * After a successful create, `client.conversations.create` dispatches it instead. The new id is
 * the one from the `conversationId` option when it is set and nothing with higher precedence
 * (a resumed, stored, or sibling-claimed id) applies, and a generated UUID otherwise.
 *
 * Subscribe-style API (`getSnapshot`/`subscribe`) so any framework can bind to it. Call
 * `activate()` to start listening for client events and sibling claims; it is idempotent-safe to
 * pair with the returned deactivate function (e.g. an effect cleanup).
 *
 * @example
 * ```ts
 * const controller = new ConversationLifecycleController({ client });
 * const deactivate = controller.activate();
 * controller.setOpen(true);
 * controller.subscribe(() => console.log(controller.getSnapshot().status));
 * // Later: deactivate();
 * ```
 */
export class ConversationLifecycleController {
  private readonly client: ChatClient;
  private readonly coordinator: InstanceCoordinator;
  private readonly continuity: LifecycleContinuity | undefined;
  private readonly stateAdapter: LifecycleStateHooks | undefined;
  private readonly storage: ConversationIdStorage;
  private readonly requestOpen: () => void;
  private readonly resume: ConversationResumeOptions | undefined;
  private readonly createParams: ConversationLifecycleControllerOptions['createParams'];
  private readonly conversationIdSupplier: ConversationLifecycleControllerOptions['conversationId'];
  private readonly deferCreate: boolean;
  private readonly listeners = new Set<() => void>();
  /** Set by `releaseCreate()`; consumed by the next held create. */
  private createReleased = false;
  /** The create currently held by `deferCreate`, waiting on `releaseCreate()`. Settled `true` by a
   * release, or `false` by a sibling's claim when `joinable` (the bootstrap then joins that
   * conversation instead of creating one). */
  private heldCreate: { resolve: (released: boolean) => void; joinable: boolean } | null = null;

  private snapshot: ConversationLifecycleSnapshot;
  private isOpen = false;
  private bootstrapped = false;
  /** Whether a restart must also confirm the connection came back (`'discarded'`) or can leave it
   * alone because the transport was never disconnected (`'closed'`). */
  private endedReason: 'closed' | 'discarded' | null = null;
  private activations = 0;
  private teardown: (() => void) | undefined;

  /**
   * Reads the stored conversation id (or makes a new one) for the first snapshot. It does not
   * connect: that starts with `setOpen(true)` or `start()`.
   *
   * @param options - The client and optional hooks.
   */
  constructor(options: ConversationLifecycleControllerOptions) {
    this.client = options.client;
    this.coordinator = options.client.instanceCoordinator;
    this.continuity = options.continuity;
    this.stateAdapter = options.stateAdapter;
    this.storage = options.storage ?? createLocalConversationIdStorage();
    this.requestOpen = options.requestOpen ?? (() => {});
    this.resume = options.resume;
    this.createParams = options.createParams;
    this.conversationIdSupplier = options.conversationId;
    this.deferCreate = options.deferCreate ?? false;
    this.snapshot = {
      status: 'idle',
      conversationId: this.storage.get() ?? crypto.randomUUID(),
      error: null,
      resume: null,
    };
  }

  /** Returns the current snapshot. It is the same object until the state changes. */
  readonly getSnapshot = (): ConversationLifecycleSnapshot => this.snapshot;

  /**
   * Registers `listener` to run after every snapshot change.
   *
   * @param listener - Called with no arguments. Read the new state with `getSnapshot`.
   * @returns A function that removes the listener.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Starts listening for `conversation:closed`, `auth:sessionDiscarded` and sibling claims.
   * Reference counted, so paired activate/deactivate calls (e.g. React StrictMode's double mount)
   * leave exactly one set of listeners. Returns the matching deactivate. */
  activate(): () => void {
    if (this.activations++ === 0) {
      const offs = [
        this.client.addEventListener('conversation:closed', (event) => this.onClosed(event)),
        this.client.addEventListener('auth:sessionDiscarded', () => this.onDiscarded()),
        this.storage.subscribe((id) => this.onSiblingClaim(id)),
      ];
      this.teardown = () => offs.forEach((off) => off());
    }
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      if (--this.activations === 0) {
        this.teardown?.();
        this.teardown = undefined;
      }
    };
  }

  /** Tells the controller whether the host UI is open. Bootstraps on the first open, and restarts
   * on a later closed -> open transition if the conversation ended in the meantime.
   *
   * @param isOpen - Whether the host UI is open now. */
  setOpen(isOpen: boolean): void {
    this.isOpen = isOpen;
    if (isOpen && (this.snapshot.status === 'idle' || this.snapshot.status === 'ended')) {
      this.start();
    }
  }

  /** Lets the held create proceed with the `createParams` value read at that moment (see
   * `deferCreate`). Calling it before the bootstrap holds a create is fine: the release is
   * remembered for the next create. No effect without `deferCreate`. */
  releaseCreate(): void {
    this.createReleased = true;
    const held = this.heldCreate;
    this.heldCreate = null;
    held?.resolve(true);
  }

  /** Runs the initial bootstrap, or claims a fresh conversation after one ended. No-op while a
   * start is already in flight. */
  start(): void {
    if (this.snapshot.status === 'connecting') {
      return;
    }
    this.update({ status: 'connecting', error: null });
    this.run().catch((caught: unknown) => {
      this.client.logger.log({
        level: 'error',
        area: 'lifecycle.start',
        message: 'Conversation bootstrap failed',
        context: { conversationId: this.snapshot.conversationId },
        error: caught,
      });
      // A failed bootstrap (e.g. the token read rejecting before any stream opened) leaves the
      // connection status at 'connecting' otherwise; the client's own state adapter is reset too.
      this.client.disconnect();
      this.stateAdapter?.setConnectionStatus('disconnected');
      this.update({
        status: 'error',
        error: caught instanceof Error ? caught : new Error(String(caught)),
      });
    });
  }

  private async run(): Promise<void> {
    const isInitialBootstrap = !this.bootstrapped;
    let resumeId: string | null = null;
    if (isInitialBootstrap) {
      // Before the replay, so a rejected stored id's events are cleared rather than replayed.
      resumeId = this.resume ? await this.resolveResume(this.resume) : null;
      await this.continuity?.replay((event) => this.client.dispatch(event));
      this.stateAdapter?.setConnectionStatus('connecting');
      await this.client.connect();
      this.stateAdapter?.setConnectionStatus('connected');
      this.bootstrapped = true;
    }
    const conversationId = await this.claimAndCreate(resumeId);
    if (isInitialBootstrap) {
      // Only worth doing once, when the replayed transcript is as fresh as this instance can make
      // it on its own; a restart always starts from an empty transcript.
      await this.reconcileIfSole(conversationId);
    }
    if (this.endedReason === 'discarded') {
      // Confirms the reconnect AuthRecoveryController kicked off succeeded: this only gets here if
      // the fresh token actually worked.
      this.stateAdapter?.setConnectionStatus('connected');
    }
    this.endedReason = null;
    this.update({ status: 'ready' });
  }

  /**
   * The opt-in server-side resume (see {@link ConversationResumeOptions}). Resolves the open
   * conversation to resume, or `null` to create a new one. A stored id the server does not report
   * as open is removed (so the coordinator's `claim` cannot hand it back) and its stored events
   * cleared, and the decision is published as `snapshot.resume`. A list failure rejects with a
   * {@link ConversationResumeError}, failing the bootstrap; resuming blind could revive a closed id.
   */
  private async resolveResume(resume: ConversationResumeOptions): Promise<string | null> {
    let continuationError: Error | null = null;
    try {
      await resume.continuation?.();
    } catch (caught) {
      continuationError = caught instanceof Error ? caught : new Error(String(caught));
    }
    let response: ListConversationsResponse;
    try {
      response = await (resume.list?.() ??
        this.client.conversations.list({ inclClosedConvs: false }));
    } catch (caught) {
      throw new ConversationResumeError(caught);
    }
    const { conversationId, rejectedConversationId } = selectResumableConversation(
      response,
      this.storage.get(),
    );
    if (rejectedConversationId) {
      this.storage.remove();
      await this.continuity?.clear();
    }
    if (continuationError) {
      this.client.logger.log({
        level: 'warn',
        area: 'lifecycle.resume',
        message: 'Continuation before resume failed; resuming with the current token',
        error: continuationError,
      });
    }
    this.client.logger.log({
      level: 'info',
      area: 'lifecycle.resume',
      message: conversationId
        ? 'Resuming an open conversation'
        : 'No open conversation to resume; creating a new one',
      context: {
        conversationId,
        rejectedConversationId,
        openConversationsFound: response.openConversationsFound,
      },
    });
    this.update({ resume: { conversationId, rejectedConversationId, continuationError } });
    return conversationId;
  }

  /** The id this instance puts forward for the claim: the resumed one, else the consumer-supplied
   * one, else a generated one. A stored id always wins the claim, so the supplier is not called
   * (it may have side effects) and a generated placeholder stands in. `supplied` reports whether
   * the consumer's id is the candidate. */
  private async pickCandidate(
    resumeId: string | null,
  ): Promise<{ candidate: string; supplied: boolean }> {
    if (resumeId) {
      return { candidate: resumeId, supplied: false };
    }
    if (!this.conversationIdSupplier || this.storage.get()) {
      return { candidate: crypto.randomUUID(), supplied: false };
    }
    const candidate = await this.conversationIdSupplier();
    if (typeof candidate !== 'string' || candidate.trim() === '') {
      throw new Error('The conversationId option must return a non-empty string');
    }
    if (!UUID_SHAPE.test(candidate)) {
      this.client.logger.log({
        level: 'warn',
        area: 'lifecycle.claim',
        message: 'The supplied conversation id is not UUID-shaped; using it anyway',
        context: { suppliedConversationId: candidate },
      });
    }
    return { candidate, supplied: true };
  }

  /** `create()` is only called by the instance whose candidate won the claim. A stored id, a
   * resumed id or a lost race names a conversation that already exists, and creating it again
   * would 409 every time (noisy in the browser console even when caught). */
  private async claimAndCreate(resumeId: string | null): Promise<string> {
    // A resumed conversation already exists on the server, so it never waits for prechat; nor does
    // one a sibling has claimed (before or during the wait), which the claim below joins.
    const holdsCreate = !resumeId && this.deferCreate;
    const released = holdsCreate && (await this.awaitCreateRelease(true));
    // After the hold, so a supplied id is read as late as `createParams`.
    const { candidate, supplied } = await this.pickCandidate(resumeId);
    const conversationId = await this.coordinator.claim(candidate);
    this.update({ conversationId });
    const creates = !resumeId && conversationId === candidate;
    this.client.logger.log({
      level: 'info',
      area: 'lifecycle.claim',
      message: resumeId
        ? 'Claimed the resumed conversation'
        : creates
          ? 'Claimed a new conversation; creating it'
          : 'Joined a conversation that already exists (stored or claimed by another instance)',
      context: { conversationId, outcome: resumeId ? 'resumed' : creates ? 'created' : 'joined' },
    });
    if (supplied && conversationId !== candidate) {
      this.client.logger.log({
        level: 'warn',
        area: 'lifecycle.claim',
        message:
          'Another instance claimed a conversation first; ignoring the id from the conversationId option',
        context: { conversationId, suppliedConversationId: candidate },
      });
    }
    if (creates) {
      if (holdsCreate && !released) {
        // The hold was skipped to join, but the claim came back as this instance's own (e.g. the
        // sibling's conversation ended in between): it is new after all, so it needs prechat.
        await this.awaitCreateRelease(false);
      }
      const params = (await this.createParams?.()) ?? {};
      try {
        await this.client.conversations.create({ ...params, conversationId });
      } catch (caught) {
        if (!(caught instanceof ApiError) || caught.status !== 409) {
          throw caught;
        }
        this.client.logger.log({
          level: 'debug',
          area: 'lifecycle.claim',
          message: 'Conversation already existed on create (409); continuing',
          context: { conversationId },
        });
        this.client.dispatch(buildConversationStartedEvent(conversationId));
      }
    } else {
      this.client.dispatch(buildConversationStartedEvent(conversationId));
    }
    // A successful create needs no dispatch here: `conversations.create` announces it itself.
    return conversationId;
  }

  /** Holds until `releaseCreate()`, which is consumed by this one create, and resolves `true`. When
   * `joinable`, resolves `false` without consuming a release once a claimed conversation exists to
   * join: already stored, or claimed by a sibling during the wait. */
  private async awaitCreateRelease(joinable: boolean): Promise<boolean> {
    if (!this.createReleased) {
      if (joinable && this.storage.get()) {
        return false;
      }
      const released = await new Promise<boolean>((resolve) => {
        this.heldCreate = { resolve, joinable };
      });
      if (!released) {
        return false;
      }
    }
    this.createReleased = false;
    return true;
  }

  /** After a reload the replayed transcript may be stale. If no other instance is keeping the
   * conversation fresh, best-effort fetch its latest entries and dispatch them like live ones
   * (de-duplicated downstream). Errors are swallowed: this only ever improves on replayed state. */
  private async reconcileIfSole(conversationId: string): Promise<void> {
    try {
      if (await this.coordinator.hasOtherInstances()) {
        return;
      }
      const { conversationEntries } = await this.client.conversations.listEntries(conversationId, {
        direction: 'FromEnd',
        limit: RECONCILE_ENTRY_LIMIT,
      });
      for (const entry of conversationEntries) {
        // Through the client so plugin-modeled entry types (`ClientPlugin.entries`) re-derive
        // their state too, rather than replaying as `unknown`.
        for (const event of this.client.normalizeEntry(conversationId, entry)) {
          this.client.dispatch(event);
        }
      }
    } catch (error) {
      // Best-effort.
      this.client.logger.log({
        level: 'debug',
        area: 'lifecycle.reconcile',
        message: 'Reconciling recent entries after reload failed; keeping replayed state',
        context: { conversationId },
        error,
      });
    }
  }

  private onClosed(event: DomainEvent): void {
    if (event.type !== 'conversation:closed') {
      return;
    }
    if (event.conversationId !== this.snapshot.conversationId) {
      return; // stale/duplicate delivery for a conversation we've moved on from
    }
    // `clear()` is best-effort and nothing downstream waits on it.
    void this.continuity?.clear();
    this.stateAdapter?.resetConversation();
    if (this.storage.get() === event.conversationId) {
      this.storage.remove();
    }
    // The adapter's own `conversation:closed` handling marks the connection `disconnected`, but
    // the stream was never torn down for this event; correct it straight back.
    this.stateAdapter?.setConnectionStatus('connected');
    this.endedReason = 'closed';
    this.client.logger.log({
      level: 'info',
      area: 'lifecycle.ended',
      message: 'Conversation ended (closed)',
      context: { conversationId: event.conversationId, reason: 'closed' },
    });
    this.update({ status: 'ended' });
  }

  // AuthRecoveryController has already revoked the token, disconnected and is reconnecting; this
  // only clears local bookkeeping and waits for an explicit restart.
  private onDiscarded(): void {
    void this.continuity?.clear();
    this.storage.remove();
    this.stateAdapter?.setConnectionStatus('connecting');
    this.endedReason = 'discarded';
    this.client.logger.log({
      level: 'info',
      area: 'lifecycle.ended',
      message: 'Conversation ended (session discarded after an auth failure)',
      context: { conversationId: this.snapshot.conversationId, reason: 'discarded' },
    });
    this.update({ status: 'ended' });
  }

  /** A sibling claimed a conversation: pull an idle/ended instance out of that state, or let one
   * whose create `deferCreate` is holding join it, now instead of waiting for the user to act. Removals
   * (`null`) are ignored. */
  private onSiblingClaim(id: string | null): void {
    if (!id) {
      return;
    }
    if (this.heldCreate?.joinable) {
      const { resolve } = this.heldCreate;
      this.heldCreate = null;
      resolve(false);
      return;
    }
    if (this.snapshot.status !== 'idle' && this.snapshot.status !== 'ended') {
      return;
    }
    if (this.isOpen) {
      this.start();
    } else {
      this.requestOpen();
    }
  }

  private update(patch: Partial<ConversationLifecycleSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }
}
