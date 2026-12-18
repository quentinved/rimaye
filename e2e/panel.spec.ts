// The side panel closed for the map alone, and what brings it back.
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
  await context.addInitScript(() => localStorage.setItem('versant.welcome.seen', 'true'));
});

test('the panel slides off for the map alone and comes back from its tab or the search key', async ({ page }) => {
  await page.goto('/');
  const panel = page.locator('#sidebar');
  await expect(panel).toBeVisible();

  await page.getByRole('button', { name: 'Masquer le panneau' }).click();
  await expect(panel).toBeHidden();
  await page.getByRole('button', { name: 'Afficher le panneau' }).click();
  await expect(panel).toBeVisible();

  await page.getByRole('button', { name: 'Masquer le panneau' }).click();
  await expect(panel).toBeHidden();
  await page.keyboard.press('/');
  await expect(panel).toBeVisible();
  await expect(page.locator('#search')).toBeFocused();
});
