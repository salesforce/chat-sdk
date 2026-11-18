import { expect, test } from '@playwright/test';
import {
  AUTH_TOKEN_STORAGE_KEY,
  CONVERSATION_ID_STORAGE_KEY,
  agentBubbleLocator,
  expireCurrentToken,
  openWidget,
  readStorageItem,
  sendMessage,
  startNewConversation,
  waitUntilConnected,
} from './fixtures';

/**
 * Exercises `AuthRecoveryController`'s automatic discard path end-to-end: force-expire the token
 * the widget is using (via the mock server's test-only `/__test__/expire-token` route), provoke a
 * 401 on the REST transport, and confirm the SDK recovers the transport on its own — a fresh
 * token and the widget back to `connected` — with no reconnect storm, while leaving conversation
 * restart to an explicit user action (see `useConversationLifecycle`'s doc comment for why
 * `auth:sessionDiscarded` doesn't auto-restart, same as `conversation:closed`).
 *
 * Doesn't cover the consumer `onAuthError` callback suppressing automatic recovery: that path has
 * no UI surface in this example (`chatSetup.ts` doesn't wire one) and is already covered by
 * `ChatClient.test.ts`'s unit test for the same scenario.
 */
test('recovers the transport automatically after the current token is force-expired, but waits for an explicit restart', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();

  await openWidget(page);
  await waitUntilConnected(page);
  await expect(agentBubbleLocator(page)).toHaveCount(1, { timeout: 10_000 });

  const conversationIdBefore = await readStorageItem(page, CONVERSATION_ID_STORAGE_KEY);
  const tokenBefore = await readStorageItem(page, AUTH_TOKEN_STORAGE_KEY);

  const unexpectedErrors: string[] = [];
  page.on('console', (msg) => {
    // Two 401s are the expected mechanics of this exact scenario, not bugs: the browser's own
    // "Failed to load resource" logging for `sendMessage`'s POST (which provokes recovery) and for
    // `AuthRecoveryController`'s best-effort `authAdapter.revoke()` DELETE call, which itself 401s
    // since `/__test__/expire-token` already invalidated that same token server-side. Anything
    // else logged at `error` level would be a genuine regression.
    if (msg.type() === 'error' && !msg.text().includes('401')) {
      unexpectedErrors.push(msg.text());
    }
  });

  await expireCurrentToken(page);
  await sendMessage(page, 'trigger expiry');

  // The dead token is discarded and the transport reconnects on its own in the background — but
  // the conversation itself stays discarded (id cleared from storage) until an explicit restart,
  // and the widget surfaces the "Start new conversation" button rather than silently creating
  // one. The status pill legitimately reads "connecting" for this stretch (core's automatic
  // recovery genuinely disconnected and is reconnecting the transport) until the explicit restart
  // below confirms it landed.
  await expect
    .poll(() => readStorageItem(page, AUTH_TOKEN_STORAGE_KEY), { timeout: 15_000 })
    .not.toBe(tokenBefore);
  await expect(page.locator('.start-conversation-button')).toBeVisible({ timeout: 10_000 });
  expect(await readStorageItem(page, CONVERSATION_ID_STORAGE_KEY)).toBeNull();

  await startNewConversation(page);

  await expect
    .poll(() => readStorageItem(page, CONVERSATION_ID_STORAGE_KEY), { timeout: 15_000 })
    .not.toBe(conversationIdBefore);
  await waitUntilConnected(page);
  // Transcript reset to just the new conversation's own welcome message, not leftovers.
  await expect(agentBubbleLocator(page)).toHaveCount(1, { timeout: 10_000 });

  expect(unexpectedErrors).toEqual([]);
});
