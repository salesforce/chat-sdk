import { createLocalConversationIdStorage } from '@salesforce/chat-sdk-core';

/** Exported so `App.tsx` can check for an already-persisted conversation to decide the widget's
 * initial `isOpen` state on mount, and so `chatSetup.ts` can point the coordinator's `claim` at
 * the same key the lifecycle controller reads. */
export const CONVERSATION_ID_STORAGE_KEY = 'chat:example:conversationId';

/** Shared by the lifecycle controller (reads/removes/observes the id) and, by key, the
 * BroadcastChannel coordinator (which writes it when claiming). */
export const conversationIdStorage = createLocalConversationIdStorage(CONVERSATION_ID_STORAGE_KEY);
