import { listenForSecondaries } from '@salesforce/chat-sdk-adapter-primary-link';
import { servePrimary } from '@salesforce/chat-sdk-core';
import type { ChatClient, PrimaryHost } from '@salesforce/chat-sdk-core';

/** Marks the catalog iframe, so only it may attach as the secondary. */
export const CATALOG_FRAME_ATTRIBUTE = 'data-catalog-frame';

/** Only the window of the catalog iframe may attach. */
export function isCatalogFrame(source: MessageEventSource | null): boolean {
  // A frame without a window (not loaded yet, or detached) has `contentWindow === null`.
  // Without this guard, a message with a null source would match such a frame.
  if (source === null) {
    return false;
  }
  return Array.from(document.querySelectorAll(`iframe[${CATALOG_FRAME_ATTRIBUTE}]`)).some(
    (frame) => (frame as HTMLIFrameElement).contentWindow === source,
  );
}

/**
 * Makes this page's client the primary and lets the catalog iframe attach to it. The iframe is
 * same-origin here; across origins you would list the iframe's origin instead. The secondary never
 * receives the access token, and everything it sends goes through this client.
 */
export function startPrimaryDemoHost(client: ChatClient): PrimaryHost {
  const host = servePrimary(client);
  listenForSecondaries(host, {
    allowedOrigins: [window.location.origin],
    isAllowedSource: isCatalogFrame,
  });
  return host;
}
