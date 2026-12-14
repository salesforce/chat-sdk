import type { ReactElement, ReactNode } from 'react';
import type { ConnectionStatus as ConnectionStatusValue } from '@salesforce/chat-sdk-core';
import { useConnectionState } from './useConnectionState';

/** Props for {@link ConnectionStatus}. */
export interface ConnectionStatusProps {
  /** Children-as-function — see {@link MessageList} for the pattern this package uses
   * consistently. It receives the current connection status. It re-runs on any `ChatState` change. */
  children: (status: ConnectionStatusValue) => ReactNode;
}

/**
 * Headless wrapper around {@link useConnectionState}. Renders no markup of its own. Must be
 * rendered inside a {@link ChatProvider}.
 *
 * @param props - See {@link ConnectionStatusProps}.
 * @returns The result of calling `children` with the current connection status.
 *
 * @example
 * ```tsx
 * <ConnectionStatus>{(status) => <span>{status}</span>}</ConnectionStatus>
 * ```
 */
export function ConnectionStatus({ children }: ConnectionStatusProps): ReactElement {
  return <>{children(useConnectionState())}</>;
}
