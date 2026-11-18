import { expect, test } from '@playwright/test';
import {
  agentBubbleLocator,
  openWidget,
  sendMessage,
  waitForTextToSettle,
  waitUntilConnected,
} from './fixtures';

test('transcript survives a page reload via adapter-webstorage replay', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();

  await openWidget(page);
  await waitUntilConnected(page);
  // The scripted welcome message on conversation creation.
  await expect(agentBubbleLocator(page)).toHaveCount(1, { timeout: 10_000 });

  await sendMessage(page, 'hello before reload');
  // Wait for the reply to arrive alongside the welcome message.
  await expect(agentBubbleLocator(page)).toHaveCount(2, { timeout: 10_000 });
  // Let the reply finish streaming so the reloaded transcript has stable, final text to compare.
  const replyBeforeReload = await waitForTextToSettle(agentBubbleLocator(page).nth(1));

  await page.reload();
  await openWidget(page);
  await waitUntilConnected(page);

  // Rehydrated from `adapter-webstorage`'s persisted log before any live SSE event can arrive —
  // if replay didn't run (or ran after a fresh `conversations.create()`), this would show just
  // a new welcome message instead of the prior conversation's two-message transcript.
  await expect(agentBubbleLocator(page)).toHaveCount(2);
  const bubblesAfterReload = await agentBubbleLocator(page).allTextContents();
  expect(bubblesAfterReload[1]).toBe(replyBeforeReload);
});
