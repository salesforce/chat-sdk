import { STREAMING_CAPABILITIES_VERSION } from './capabilities';

/** Controls how the scripted bot responder in `routes/conversations.ts` delivers its replies. */
export interface StreamingConfig {
  /** When `true`, replies are delivered as a sequence of `StreamingToken` SSE events (one per
   * word) followed by a final persisted `Message` entry, mimicking a bot "speaking" its reply.
   * Like the live service, this only applies to conversations whose token was issued with
   * `capabilitiesVersion` `65`; other versions always get the full reply only. When `false`, every
   * reply is delivered as a single `Message` entry with no streaming (the live service lets orgs
   * disable streaming). */
  enabled: boolean;
  /** Inclusive delay range (ms) injected between each streamed word. */
  wordDelayMs: { min: number; max: number };
}

export const DEFAULT_STREAMING_CONFIG: StreamingConfig = {
  enabled: true,
  wordDelayMs: { min: 300, max: 400 },
};

/** Accepted by `createMockServer({ streaming })`; both fields, and `wordDelayMs`'s own `min`/
 * `max`, are independently optional and fall back to {@link DEFAULT_STREAMING_CONFIG}. */
export interface StreamingConfigOverrides {
  enabled?: boolean;
  wordDelayMs?: Partial<StreamingConfig['wordDelayMs']>;
}

/** Whether a conversation created under `capabilitiesVersion` receives token streaming. */
export function shouldStream(config: StreamingConfig, capabilitiesVersion: string): boolean {
  return config.enabled && capabilitiesVersion === STREAMING_CAPABILITIES_VERSION;
}

/** Merges partial overrides (e.g. from `createMockServer({ streaming })`) onto the defaults. */
export function resolveStreamingConfig(overrides?: StreamingConfigOverrides): StreamingConfig {
  return {
    enabled: overrides?.enabled ?? DEFAULT_STREAMING_CONFIG.enabled,
    wordDelayMs: { ...DEFAULT_STREAMING_CONFIG.wordDelayMs, ...overrides?.wordDelayMs },
  };
}
