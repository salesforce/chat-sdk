import { useCallback, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useSendMessage } from './useSendMessage';

export interface ComposerRenderProps {
  value: string;
  onChange: (value: string) => void;
  /** Sends `value` as a plain-text message to the current conversation, then clears `value`.
   * No-ops (does not clear) if `value` is empty/whitespace-only or a send is already in flight. */
  onSubmit: () => void;
  sending: boolean;
  error: Error | null;
}

export interface ComposerProps {
  /** Children-as-function — see {@link MessageList} for the pattern this package uses
   * consistently. `Composer` never renders an `<input>`/`<form>` itself, so markup stays fully
   * consumer-controlled. */
  children: (props: ComposerRenderProps) => ReactNode;
}

/** Headless message composer: owns the draft `value` state and wires `onSubmit` to
 * `useSendMessage`, but renders no markup of its own. */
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
