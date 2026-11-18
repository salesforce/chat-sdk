import type { Locator, Page } from '@playwright/test';
import { E2E_MOCK_SERVER_URL } from './ports';

export const CONVERSATION_ID_STORAGE_KEY = 'chat:example:conversationId';
export const AUTH_TOKEN_STORAGE_KEY = 'chat:example:authToken';

const MOCK_SERVER_URL = E2E_MOCK_SERVER_URL;

/** Opens the widget if it isn't already. After a reload with a persisted conversation the widget
 * opens by itself (`hasPersistedConversation()` in the example's `App.tsx`), so an unconditional
 * launcher click would toggle it closed again. */
export async function openWidget(page: Page): Promise<void> {
  const launcher = page.locator('.launcher-button');
  await launcher.waitFor({ state: 'visible' });
  if ((await launcher.getAttribute('aria-label')) === 'Open chat') {
    await launcher.click();
  }
  await page.locator('.chat-window').waitFor({ state: 'visible' });
}

export async function waitUntilConnected(page: Page): Promise<void> {
  // Exact match: "disconnected" contains "connected" as a substring, so a substring match would
  // also (wrongly) resolve while still disconnected.
  await page.locator('.chat-status').getByText('connected', { exact: true }).waitFor({
    state: 'visible',
  });
}

export async function sendMessage(page: Page, text: string): Promise<void> {
  await page.fill('.composer-input', text);
  await page.click('.composer-send');
}

/** Clicks the "Start new conversation" button shown once a conversation has ended (bot-closed via
 * "stop"/"goodbye", or the session was discarded after a token expiry) — see
 * `useConversationLifecycle`'s doc comment for why restarting is an explicit action, not automatic. */
export async function startNewConversation(page: Page): Promise<void> {
  await page.click('.start-conversation-button');
}

export function bubbleLocator(page: Page) {
  return page.locator('.message-bubble');
}

/**
 * Bot/agent-originated messages only — see {@link endUserBubbleLocator} for the end user's own
 * sent messages.
 */
export function agentBubbleLocator(page: Page) {
  return page.locator('.message-row--agent .message-bubble');
}

/**
 * The end user's own sent messages. `MessagesFacade.send()` synthesizes a `MessageDomainEvent`
 * (using the server's ack id as the entry identifier) and dispatches it through the same
 * middleware chain a real SSE-delivered message takes, so these flow through
 * `adapter-broadcast-channel`/`adapter-webstorage` and `ReduxStateAdapter` exactly like
 * agent-originated ones — the mock server itself never echoes an end user's own message back
 * over SSE to the same subject that sent it.
 */
export function endUserBubbleLocator(page: Page) {
  return page.locator('.message-row--end-user .message-bubble');
}

export async function readStorageItem(page: Page, key: string): Promise<string | null> {
  return page.evaluate((storageKey) => window.localStorage.getItem(storageKey), key);
}

/**
 * Forces the mock server to revoke the auth token this tab is currently using, so its very next
 * authenticated request 401s — reproducing real token expiry on demand instead of waiting for it.
 * Reads the bearer straight out of `localStorage` (where `chatSetup.ts`'s `createAuthAdapter`
 * caches it) and calls the route from within the page context (rather than Playwright's own
 * `request` fixture) so it shares the page's origin/CORS path exactly like the SDK's own requests.
 */
export async function expireCurrentToken(page: Page): Promise<void> {
  const token = await readStorageItem(page, AUTH_TOKEN_STORAGE_KEY);
  if (!token) {
    throw new Error(`expireCurrentToken: no token found under "${AUTH_TOKEN_STORAGE_KEY}"`);
  }
  const status = await page.evaluate(
    async ({ mockServerUrl, bearerToken }) => {
      const res = await fetch(`${mockServerUrl}/iamessage/api/v2/__test__/expire-token`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      return res.status;
    },
    { mockServerUrl: MOCK_SERVER_URL, bearerToken: token },
  );
  if (status !== 204) {
    throw new Error(`expireCurrentToken: expected 204, got ${status}`);
  }
}

/**
 * The mock server streams a bot reply word-by-word with a random delay between each (see
 * `packages/mock-server/src/streaming.ts`), so a fixed `waitForTimeout` races the stream's actual
 * length. This instead polls the given bubble's text until it stops changing, which is true once
 * the reply's final `Message` entry has replaced the in-progress streamed placeholder.
 */
export async function waitForTextToSettle(bubble: Locator, timeoutMs = 15_000): Promise<string> {
  let previous: string | null = null;
  let stableSince: number | null = null;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const current = await bubble.textContent();
    if (current !== null && current === previous) {
      if (stableSince === null) {
        stableSince = Date.now();
      } else if (Date.now() - stableSince > 500) {
        return current;
      }
    } else {
      stableSince = null;
    }
    previous = current;
    await bubble.page().waitForTimeout(100);
  }

  throw new Error(`Text on locator did not settle within ${timeoutMs}ms (last seen: ${previous})`);
}
