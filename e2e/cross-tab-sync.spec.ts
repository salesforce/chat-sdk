import { expect, test } from '@playwright/test';
import {
  AUTH_TOKEN_STORAGE_KEY,
  CONVERSATION_ID_STORAGE_KEY,
  agentBubbleLocator,
  endUserBubbleLocator,
  openWidget,
  readStorageItem,
  sendMessage,
  startNewConversation,
  waitForTextToSettle,
  waitUntilConnected,
} from './fixtures';

/**
 * All three cases here share one `BrowserContext` (so `localStorage`/`BroadcastChannel` are
 * genuinely shared, matching two tabs of the same browser profile) and run as ordered steps
 * within a single test rather than three separate `test()`s, because each step's assertions
 * depend on state the previous step established (shared conversation id, an existing transcript
 * to reset).
 */
test('two tabs converge on one conversation, sync live messages, and restart together after end-chat', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const pageA = await context.newPage();
  const pageB = await context.newPage();

  await pageA.goto('/');
  await pageA.evaluate(() => window.localStorage.clear());

  await Promise.all([pageA.reload(), pageB.goto('/')]);
  await Promise.all([openWidget(pageA), openWidget(pageB)]);
  await Promise.all([waitUntilConnected(pageA), waitUntilConnected(pageB)]);

  await test.step('cold-start convergence', async () => {
    const [conversationIdA, conversationIdB] = await Promise.all([
      readStorageItem(pageA, CONVERSATION_ID_STORAGE_KEY),
      readStorageItem(pageB, CONVERSATION_ID_STORAGE_KEY),
    ]);
    const [tokenA, tokenB] = await Promise.all([
      readStorageItem(pageA, AUTH_TOKEN_STORAGE_KEY),
      readStorageItem(pageB, AUTH_TOKEN_STORAGE_KEY),
    ]);

    expect(conversationIdA).not.toBeNull();
    expect(conversationIdA).toBe(conversationIdB);
    expect(tokenA).not.toBeNull();
    expect(tokenA).toBe(tokenB);

    // Both tabs' own SSE connections received the same scripted welcome message. Wait for the
    // stream to fully finish (not just start) before moving on — the welcome message takes
    // several seconds to stream word-by-word, and sending another message while it's still in
    // flight would run two bot replies concurrently and interleave their tokens.
    await expect(agentBubbleLocator(pageA)).toHaveCount(1, { timeout: 10_000 });
    await expect(agentBubbleLocator(pageB)).toHaveCount(1, { timeout: 10_000 });
    await waitForTextToSettle(agentBubbleLocator(pageA).nth(0));
    await waitForTextToSettle(agentBubbleLocator(pageB).nth(0));
  });

  await test.step('live cross-tab sync', async () => {
    await sendMessage(pageA, 'hello from tab A');

    // Tab A's own sent message reaches tab B too — via `adapter-broadcast-channel`, not SSE
    // (the mock server never echoes an end user's own message back to the sender's subject).
    await expect(endUserBubbleLocator(pageA)).toHaveCount(1, { timeout: 10_000 });
    await expect(endUserBubbleLocator(pageB)).toHaveCount(1, { timeout: 10_000 });
    expect(await endUserBubbleLocator(pageB).nth(0).textContent()).toBe('hello from tab A');

    // Tab B never sent anything itself, yet receives the bot's reply to tab A's message over its
    // own independent SSE connection (welcome message + this new reply).
    await expect(agentBubbleLocator(pageA)).toHaveCount(2, { timeout: 10_000 });
    await expect(agentBubbleLocator(pageB)).toHaveCount(2, { timeout: 10_000 });

    const replyTextA = await waitForTextToSettle(agentBubbleLocator(pageA).nth(1));
    const replyTextB = await waitForTextToSettle(agentBubbleLocator(pageB).nth(1));
    // The reply text tab B observed must be exactly the same message tab A's own transcript has —
    // not a coincidentally-equal-count but different delivery.
    expect(replyTextB).toBe(replyTextA);
  });

  await test.step('end-chat does not auto-restart and shows ended', async () => {
    // Both tabs share one subject, so both receive `conversation:closed` over their own SSE
    // connection directly and both land on the "ended" state — not just the tab that sent
    // "goodbye". Neither auto-restarts: the closed conversation's id is cleared from storage
    // (mirroring the pre-existing cleanup so a stale id is never reused), but no *new* id is
    // claimed until an explicit `startNewConversation()` call.
    await sendMessage(pageA, 'goodbye');

    await expect(pageA.locator('.start-conversation-button')).toBeVisible({ timeout: 10_000 });
    await expect(pageB.locator('.start-conversation-button')).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => readStorageItem(pageA, CONVERSATION_ID_STORAGE_KEY), { timeout: 10_000 })
      .toBeNull();

    // The pill reflects the lifecycle status ("ended"), not "disconnected" — the SSE connection
    // itself is never torn down for `conversation:closed` (unlike `auth:sessionDiscarded`).
    await expect(pageA.locator('.chat-status')).toHaveText(/ended/);
    await expect(pageB.locator('.chat-status')).toHaveText(/ended/);
  });

  await test.step('explicit restart converges both tabs on one new conversation', async () => {
    const conversationIdBefore = await readStorageItem(pageA, CONVERSATION_ID_STORAGE_KEY);

    // Click in ONE tab only. The tab that claims the new conversation writes its id to shared
    // storage, which makes the sibling tab leave `ended` by itself (`onSiblingClaim` in
    // `ConversationLifecycleController`) and unmounts its "Start new conversation" button. Clicking
    // both tabs concurrently races that unmount: the losing tab's click retries on a detached
    // button and times out.
    await startNewConversation(pageA);
    await expect(pageB.locator('.start-conversation-button')).toHaveCount(0, { timeout: 10_000 });

    await expect
      .poll(() => readStorageItem(pageA, CONVERSATION_ID_STORAGE_KEY), { timeout: 15_000 })
      .not.toBe(conversationIdBefore);

    const [conversationIdA, conversationIdB] = await Promise.all([
      readStorageItem(pageA, CONVERSATION_ID_STORAGE_KEY),
      readStorageItem(pageB, CONVERSATION_ID_STORAGE_KEY),
    ]);
    expect(conversationIdA).toBe(conversationIdB);

    // Both tabs reset (`ReduxStateAdapter.resetConversation()`) and land on the new
    // conversation's own welcome message, not leftover messages from the one that just closed.
    await expect(agentBubbleLocator(pageA)).toHaveCount(1, { timeout: 10_000 });
    await expect(agentBubbleLocator(pageB)).toHaveCount(1, { timeout: 10_000 });
  });

  await context.close();
});
