/** Opt-in live-service behaviors of the scripted conversation flow. */
export interface ConversationConfig {
  /** `undefined` (default): the chatbot is considered present immediately, no `ParticipantChanged`
   * event is emitted, and every message is answered. A number (ms, `0` allowed): the mock emits a
   * `ParticipantChanged` (`add` `Chatbot`) event that many ms after the `RoutingResult` event,
   * sends the welcome message after it, and silently never answers (while still returning 202) any
   * message received before that join, like the live service. */
  participantJoinDelayMs: number | undefined;
}

export const DEFAULT_CONVERSATION_CONFIG: ConversationConfig = {
  participantJoinDelayMs: undefined,
};

/** Accepted by `createMockServer({ conversation })`; every field is independently optional. */
export type ConversationConfigOverrides = Partial<ConversationConfig>;

/** Merges partial overrides onto {@link DEFAULT_CONVERSATION_CONFIG}. */
export function resolveConversationConfig(
  overrides?: ConversationConfigOverrides,
): ConversationConfig {
  return {
    participantJoinDelayMs:
      overrides?.participantJoinDelayMs ?? DEFAULT_CONVERSATION_CONFIG.participantJoinDelayMs,
  };
}
