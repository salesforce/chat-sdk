import { useCallback } from 'react';

/** How far from the bottom (px) still counts as "following" the conversation. */
const FOLLOW_THRESHOLD_PX = 40;

/**
 * Returns a ref callback for a scrolling message list. It keeps the newest content in view:
 * once on attach, then whenever the list's content changes, but at most once per `intervalMs`
 * (streaming changes it on every token). The last change in a burst always gets a trailing
 * scroll, so a finished message ends in view and the scrolling stops. If the reader has scrolled
 * up, it leaves them alone until they return to the bottom.
 */
export function useAutoScroll(intervalMs = 1000): (node: HTMLElement | null) => void {
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node) {
        return undefined;
      }
      let following = true;
      let lastScrollAt = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const scrollNow = (): void => {
        timer = undefined;
        lastScrollAt = Date.now();
        if (following) {
          node.scrollTop = node.scrollHeight;
        }
      };
      const request = (): void => {
        if (timer !== undefined) {
          return;
        }
        const wait = lastScrollAt + intervalMs - Date.now();
        if (wait <= 0) {
          scrollNow();
        } else {
          timer = setTimeout(scrollNow, wait);
        }
      };
      const onScroll = (): void => {
        following = node.scrollHeight - node.scrollTop - node.clientHeight < FOLLOW_THRESHOLD_PX;
      };

      const observer = new MutationObserver(request);
      observer.observe(node, { childList: true, subtree: true, characterData: true });
      node.addEventListener('scroll', onScroll);
      scrollNow();

      return () => {
        observer.disconnect();
        node.removeEventListener('scroll', onScroll);
        clearTimeout(timer);
      };
    },
    [intervalMs],
  ) as (node: HTMLElement | null) => void;
}
