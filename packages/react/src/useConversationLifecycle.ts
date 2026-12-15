import { useEffect, useRef, useSyncExternalStore } from 'react';
import { ConversationLifecycleController } from '@salesforce/chat-sdk-core';
import type {
  ConversationLifecycleControllerOptions,
  ConversationLifecycleSnapshot,
} from '@salesforce/chat-sdk-core';
import { useChatClient } from './useChatClient';

/**
 * Options for {@link useConversationLifecycle}: every `ConversationLifecycleControllerOptions`
 * field except `client` (taken from the nearest `ChatProvider`), plus `isOpen`.
 */
export type UseConversationLifecycleOptions = Omit<
  ConversationLifecycleControllerOptions,
  'client'
> & {
  /** Whether the chat UI is open. Nothing connects while `false`; the first `true` bootstraps, and
   * a later closed -> open transition restarts a conversation that ended meanwhile. */
  isOpen: boolean;
};

/**
 * The value returned by {@link useConversationLifecycle}: the controller snapshot (`status`,
 * `conversationId`, `error`, `resume`) plus two actions.
 */
export interface ConversationLifecycle extends ConversationLifecycleSnapshot {
  /** Bootstraps or restarts the conversation. Needed to restart while already open, e.g. from a
   * "Start new conversation" button after `status` becomes `'ended'`. */
  startConversation(): void;
  /** Releases a create held by `deferCreate`, e.g. after the pre-chat form is submitted. */
  releaseCreate(): void;
}

/**
 * Drives the conversation lifecycle (refresh recovery, cross-tab claim, sole-instance
 * reconciliation, restart) for the nearest `ChatProvider`'s client. A thin wrapper over
 * core's `ConversationLifecycleController`; see it for the full behavior. Pair it with
 * `<ChatProvider autoConnect={false}>` since the controller owns `connect()`.
 *
 * `continuity`, `stateAdapter`, `storage`, `resume`, `createParams`, `conversationId` and
 * `deferCreate` are read once, when the controller is created, so pass stable instances
 * (module-level or memoized). `requestOpen` alone may change between renders: the latest one is
 * always used. A new controller is created only when the client changes.
 *
 * @param options - See {@link UseConversationLifecycleOptions}.
 * @returns The current {@link ConversationLifecycle} snapshot and its `startConversation` and
 * `releaseCreate` actions. The caller re-renders when the snapshot changes.
 * @throws Error if called outside a `ChatProvider`.
 *
 * @example
 * ```tsx
 * // Render under <ChatProvider client={client} autoConnect={false}>.
 * const { status, startConversation } = useConversationLifecycle({ isOpen });
 * ```
 */
export function useConversationLifecycle(
  options: UseConversationLifecycleOptions,
): ConversationLifecycle {
  const client = useChatClient();
  const { isOpen, requestOpen, ...rest } = options;
  const requestOpenRef = useRef(requestOpen);
  requestOpenRef.current = requestOpen;

  const controllerRef = useRef<{
    client: typeof client;
    controller: ConversationLifecycleController;
  } | null>(null);
  if (controllerRef.current?.client !== client) {
    controllerRef.current = {
      client,
      controller: new ConversationLifecycleController({
        ...rest,
        client,
        requestOpen: () => requestOpenRef.current?.(),
      }),
    };
  }
  const { controller } = controllerRef.current;

  useEffect(() => controller.activate(), [controller]);
  useEffect(() => controller.setOpen(isOpen), [controller, isOpen]);

  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  return {
    ...snapshot,
    startConversation: () => controller.start(),
    releaseCreate: () => controller.releaseCreate(),
  };
}
