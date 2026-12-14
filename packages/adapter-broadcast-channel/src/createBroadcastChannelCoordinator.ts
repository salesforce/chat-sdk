import {
  DEFAULT_CONVERSATION_ID_KEY,
  type InstanceCoordinator,
  type InstanceCoordinatorHost,
} from '@salesforce/chat-sdk-core';
import {
  createBroadcastChannelSync,
  type BroadcastChannelSyncOptions,
} from './createBroadcastChannelSync';

const DEFAULT_CLAIM_SETTLE_MS = 150;

/** Minimal `Storage` surface used for claim arbitration. */
export type ClaimStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Options for {@link createBroadcastChannelCoordinator}. It takes the options of
 * {@link createBroadcastChannelSync} (`channelName`, `appId`, `maxSeen`) except `dispatch`,
 * because the client supplies `dispatch` when it attaches the coordinator.
 */
export interface BroadcastChannelCoordinatorOptions extends Omit<
  BroadcastChannelSyncOptions,
  'dispatch'
> {
  /** Where the winning conversation id is stored so every instance converges on it. Defaults to
   * `localStorage`; without any storage, `claim` simply returns the candidate. */
  storage?: ClaimStorage;
  /** Key the claimed id is stored under. Defaults to
   * {@link @salesforce/chat-sdk-core!DEFAULT_CONVERSATION_ID_KEY}; include `appId` yourself if
   * you run several apps on one origin. */
  claimKey?: string;
  /** How long an instance that found nothing stored waits before trusting its own candidate, so a
   * racing instance can overwrite it. Defaults to 150ms. */
  claimSettleMs?: number;
}

function defaultStorage(): ClaimStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined; // access can throw (e.g. blocked storage)
  }
}

/**
 * An {@link @salesforce/chat-sdk-core!InstanceCoordinator} for same-origin tabs and iframes over
 * `BroadcastChannel`. `relay` dedupes and syncs events (see `createBroadcastChannelSync`),
 * `hasOtherInstances` is a one-shot presence ping, and `claim` converges racing instances on one
 * conversation id via storage: a caller that finds nothing stored writes its candidate, waits
 * `claimSettleMs`, and re-reads, so whichever instance wrote last wins. A stored id is returned
 * immediately.
 *
 * Pass it as `ChatClientOptions.instanceCoordinator` (the client attaches it, so no
 * `dispatch` wiring is needed) and call `close()` when done.
 *
 * @param options - Optional channel, storage, and timing settings. All fields have defaults.
 * @returns A coordinator. `claim` resolves the winning conversation id, `hasOtherInstances`
 * resolves `true` if another instance answers the presence ping, and `close` closes the channel.
 * @example
 * ```ts
 * const instanceCoordinator = createBroadcastChannelCoordinator({ appId: 'support-widget' });
 * ```
 */
export function createBroadcastChannelCoordinator(
  options: BroadcastChannelCoordinatorOptions = {},
): InstanceCoordinator {
  let host: InstanceCoordinatorHost | undefined;
  const sync = createBroadcastChannelSync({
    ...options,
    dispatch: (event) => host?.dispatch(event),
  });
  const storage = options.storage ?? defaultStorage();
  const claimKey = options.claimKey ?? DEFAULT_CONVERSATION_ID_KEY;
  const settleMs = options.claimSettleMs ?? DEFAULT_CLAIM_SETTLE_MS;

  return {
    attach(attached) {
      host = attached;
    },
    relay: sync.middleware,
    hasOtherInstances: () => sync.hasOtherTabs(),
    async claim(candidateConversationId) {
      if (!storage) {
        return candidateConversationId;
      }
      const stored = storage.getItem(claimKey);
      if (stored) {
        return stored;
      }
      storage.setItem(claimKey, candidateConversationId);
      await new Promise((resolve) => setTimeout(resolve, settleMs));
      return storage.getItem(claimKey) ?? candidateConversationId;
    },
    close: () => sync.close(),
  };
}
