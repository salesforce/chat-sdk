import type { ReactElement, ReactNode } from 'react';
import type { ConnectionStatus as ConnectionStatusValue } from '@salesforce/chat-sdk-core';
import { useConnectionState } from './useConnectionState';

export interface ConnectionStatusProps {
  /** Children-as-function — see {@link MessageList} for the pattern this package uses
   * consistently. */
  children: (status: ConnectionStatusValue) => ReactNode;
}

/** Headless wrapper around {@link useConnectionState}. */
export function ConnectionStatus({ children }: ConnectionStatusProps): ReactElement {
  return <>{children(useConnectionState())}</>;
}
