import { useCallback, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useSendMessage } from './useSendMessage';

/** The values `Composer` passes to its render function. */
export interface ComposerRenderProps {
  /** The current draft text. Starts as an empty string. */
  value: string;
  /** Replaces the draft text. Call it from the input's change handler. */
  onChange: (value: string) => void;
  /** Sends `value` as a plain-text message to the current conversation, then clears `value`.
   * No-ops (does not clear) if `value` is empty/whitespace-only or a send is already in flight.
   * The message is sent with leading and trailing whitespace removed. If the send fails, `value`
   * is kept and the failure is available in `error`. */
  onSubmit: () => void;
  /** `true` while a send is in flight. */
  sending: boolean;
  /** The error from the most recent failed send, or `null`. Cleared on the next send attempt. */
  error: Error | null;
}

/** Props for {@link Composer}. */
export interface ComposerProps {
  /** Children-as-function — see {@link MessageList} for the pattern this package uses
   * consistently. `Composer` never renders an `<input>`/`<form>` itself, so markup stays fully
   * consumer-controlled. */
  children: (props: ComposerRenderProps) => ReactNode;
}

/**
 * Headless message composer: owns the draft `value` state and wires `onSubmit` to
 * `useSendMessage`, but renders no markup of its own. Must be rendered inside a
 * {@link ChatProvider}.
 *
 * @param props - See {@link ComposerProps}.
 * @returns The result of calling `children` with {@link ComposerRenderProps}.
 *
 * @example
 * ```tsx
 * <Composer>
 *   {({ value, onChange, onSubmit, sending }) => (
 *     <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
 *       <input value={value} onChange={(e) => onChange(e.target.value)} />
 *       <button disabled={sending}>Send</button>
 *     </form>
 *   )}
 * </Composer>
 * ```
 */
export function Composer({ children }: ComposerProps): ReactElement {
  const [value, setValue] = useState('');
  const { sendMessage, sending, error } = useSendMessage();

  const onSubmit = useCallback((): void => {
    const trimmed = value.trim();
    if (!trimmed || sending) {
      return;
    }
    sendMessage(trimmed)
      .then(() => setValue(''))
      .catch(() => {
        // Swallowed here — `error` from `useSendMessage` already surfaces the failure to the
        // render prop; the draft is intentionally kept so the consumer doesn't lose it.
      });
  }, [value, sending, sendMessage]);

  return <>{children({ value, onChange: setValue, onSubmit, sending, error })}</>;
}
