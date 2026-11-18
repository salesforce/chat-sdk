import type { Logger } from '../logging/Logger';
import { NOOP_LOGGER } from '../logging/Logger';

/** Why a gated send did not reach the network. */
export type SendGateRejection =
  | 'blocked'
  | 'cancelled'
  | 'aborted'
  | 'timeout'
  | 'conversationClosed'
  | 'sessionDiscarded'
  | 'disconnected';

/** Rejection of a `messages.send` / `sendFile` that was held (or refused) by the {@link SendGate}. */
export class SendGateError extends Error {
  constructor(
    readonly reason: SendGateRejection,
    readonly conversationId: string,
    readonly messageId: string,
  ) {
    super(`Send ${messageId} was not sent: ${reason}.`);
    this.name = 'SendGateError';
  }
}

export interface SendGateRunOptions {
  signal?: AbortSignal;
}

/**
 * Decides when an end-user send may go out. `run` calls `task` once the gate is open for the
 * conversation (possibly immediately) and settles with its result; otherwise it may hold the send
 * or reject with a {@link SendGateError}.
 */
export interface SendGate {
  run<T>(
    conversationId: string,
    messageId: string,
    task: () => Promise<T>,
    options?: SendGateRunOptions,
  ): Promise<T>;
  /** Drops a held send; returns whether one was found. It rejects with reason `cancelled`. */
  cancel(conversationId: string, messageId: string): boolean;
  /** Re-evaluates held sends (call after anything that may have opened the gate). */
  flush(): void;
  /** Rejects held sends for `conversationId`, or every conversation when omitted. */
  rejectPending(reason: SendGateRejection, conversationId?: string): void;
}

/** Builds a gate given the client's "is the conversation open for sending" check. */
export type SendGateFactory = (isOpen: (conversationId: string) => boolean) => SendGate;

/** Never holds anything: restores the pre-gate behaviour of sending immediately. */
export class OpenSendGate implements SendGate {
  run<T>(_c: string, _m: string, task: () => Promise<T>): Promise<T> {
    return task();
  }
  cancel(): boolean {
    return false;
  }
  flush(): void {}
  rejectPending(): void {}
}

/** Rejects a send with reason `blocked` while the gate is closed. */
export class BlockingSendGate implements SendGate {
  constructor(private readonly isOpen: (conversationId: string) => boolean) {}

  run<T>(conversationId: string, messageId: string, task: () => Promise<T>): Promise<T> {
    return this.isOpen(conversationId)
      ? task()
      : Promise.reject(new SendGateError('blocked', conversationId, messageId));
  }
  cancel(): boolean {
    return false;
  }
  flush(): void {}
  rejectPending(): void {}
}

interface Held {
  conversationId: string;
  messageId: string;
  start: () => void;
  reject: (error: SendGateError) => void;
  cleanup: () => void;
}

export interface PendingQueueSendGateOptions {
  /** Rejects a held send with reason `timeout` after this long. Default: wait indefinitely. */
  timeoutMs?: number;
  /** Where held sends (`debug`) and timeouts (`warn`) are reported, by conversation and message
   * id only. Defaults to a no-op; `ChatClient` passes its registered `Logger` to the default gate. */
  logger?: Logger;
}

/**
 * Default gate: holds sends in a per-conversation FIFO queue while the conversation is closed to
 * sending, then releases them in order once it opens. A later send never overtakes an earlier held
 * one in the same conversation.
 */
export class PendingQueueSendGate implements SendGate {
  private readonly queues = new Map<string, Held[]>();

  constructor(
    private readonly isOpen: (conversationId: string) => boolean,
    private readonly options: PendingQueueSendGateOptions = {},
  ) {}

  run<T>(
    conversationId: string,
    messageId: string,
    task: () => Promise<T>,
    options: SendGateRunOptions = {},
  ): Promise<T> {
    const queue = this.queues.get(conversationId);
    if ((!queue || queue.length === 0) && this.isOpen(conversationId)) {
      return task();
    }
    const { signal } = options;
    if (signal?.aborted) {
      return Promise.reject(new SendGateError('aborted', conversationId, messageId));
    }
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = (): void => this.reject(held, 'aborted');
      const held: Held = {
        conversationId,
        messageId,
        start: () => task().then(resolve, reject),
        reject,
        cleanup: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (this.options.timeoutMs !== undefined) {
        timer = setTimeout(() => this.reject(held, 'timeout'), this.options.timeoutMs);
      }
      const list = this.queues.get(conversationId) ?? [];
      list.push(held);
      this.queues.set(conversationId, list);
      this.log('debug', 'Send held until the conversation is open for sending', held, {
        queued: list.length,
      });
    });
  }

  cancel(conversationId: string, messageId: string): boolean {
    const held = this.queues.get(conversationId)?.find((h) => h.messageId === messageId);
    if (!held) {
      return false;
    }
    this.reject(held, 'cancelled');
    return true;
  }

  flush(): void {
    for (const [conversationId, queue] of this.queues) {
      if (queue.length > 0 && this.isOpen(conversationId)) {
        this.queues.delete(conversationId);
        for (const held of queue) {
          held.cleanup();
          held.start();
        }
      }
    }
  }

  rejectPending(reason: SendGateRejection, conversationId?: string): void {
    for (const [id, queue] of [...this.queues]) {
      if (conversationId === undefined || id === conversationId) {
        for (const held of [...queue]) {
          this.reject(held, reason);
        }
      }
    }
  }

  private reject(held: Held, reason: SendGateRejection): void {
    const queue = this.queues.get(held.conversationId);
    const index = queue?.indexOf(held) ?? -1;
    if (index === -1) {
      return;
    }
    queue!.splice(index, 1);
    if (queue!.length === 0) {
      this.queues.delete(held.conversationId);
    }
    held.cleanup();
    if (reason === 'timeout') {
      this.log('warn', 'Held send timed out before the conversation opened for sending', held, {
        timeoutMs: this.options.timeoutMs,
      });
    }
    held.reject(new SendGateError(reason, held.conversationId, held.messageId));
  }

  private log(
    level: 'debug' | 'warn',
    message: string,
    held: Held,
    extra: Record<string, unknown>,
  ): void {
    (this.options.logger ?? NOOP_LOGGER).log({
      level,
      area: 'sendGate',
      message,
      context: { conversationId: held.conversationId, messageId: held.messageId, ...extra },
    });
  }
}
