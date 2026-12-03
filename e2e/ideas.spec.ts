// Ideas as someone meets it: the tab opens on places to go around the map, and a card opens its page wherever it
// is tapped. Only the server under test answers, as in plan.spec.ts.
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
  await context.addInitScript(() => localStorage.setItem('versant.welcome.seen', 'true'));
});

test('the Ideas tab opens on ideas around the map, and a whole card opens its page', async ({ page }) => {
  await page.goto('/#12/45.905/6.51');
  await page.locator('.tabbar [data-tab="ideas"]').click();
  await page.locator('[data-act="ski"]').click();
  const card = page.locator('.ideas-pick', { hasText: 'Tête Pelouse : Face S en AR' });
  await expect(card).toBeVisible();
  // Its middle, not its title: the card is one button.
  await card.click();
  await expect(page.locator('#detail')).toContainText('Tête Pelouse : Face S en AR');
});
