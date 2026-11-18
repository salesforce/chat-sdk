import { expect, test } from '@playwright/test';
import { E2E_DEMO_URL } from './ports';
import {
  agentBubbleLocator,
  endUserBubbleLocator,
  openWidget,
  waitUntilConnected,
} from './fixtures';

/** The opt-in product-catalog demo: the page's chat is the primary and the catalog iframe is the
 * one secondary, driving every product's mini chat through it. */
test('the catalog iframe shares the main chat conversation through the primary', async ({
  page,
}) => {
  await page.goto(E2E_DEMO_URL);
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();

  await expect(page.locator('iframe[data-catalog-frame]')).toHaveCount(1);
  const frame = page.frameLocator('iframe[data-catalog-frame]');
  const input = frame.getByLabel('Ask about Trail Backpack');
  const activate = frame.getByRole('button', { name: /^chat about trail backpack/i });

  // Nothing to do until the main chat has a conversation.
  await expect(
    frame.getByText('Start the main chat to ask about this product.').first(),
  ).toBeVisible();
  await expect(activate).toBeDisabled();

  await openWidget(page);
  await waitUntilConnected(page);
  await expect(activate).toBeEnabled();
  await activate.click();
  await expect(input).toBeVisible();

  await input.fill('Is it waterproof?');
  await frame.getByRole('button', { name: 'Ask' }).click();

  // It went out through the primary, so the main chat shows it as the end user's message...
  await expect(endUserBubbleLocator(page).filter({ hasText: 'Is it waterproof?' })).toBeVisible();
  // ...and the bot's reply reaches both the main chat and the secondary.
  await expect(agentBubbleLocator(page).last()).toBeVisible();
  await expect(frame.locator('.secondary-line--them').last()).toBeVisible();

  // Activating another tile replaces this one, and its mini session is gone.
  await frame.getByRole('button', { name: /^chat about camp stove/i }).click();
  await expect(frame.getByLabel('Ask about Camp Stove')).toBeVisible();
  await expect(frame.getByRole('button', { name: /^chat about trail backpack/i })).toBeVisible();
});
