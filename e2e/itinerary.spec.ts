// An itinerary's page as someone meets it: what it says when nobody drew its line, and keeping it in Saved.
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
  await context.addInitScript(() => localStorage.setItem('versant.welcome.seen', 'true'));
});

const TITLE = 'Tête Pelouse, Face S depuis la Giettaz';

test('an itinerary without a line says why, as a fact about its source', async ({ page }) => {
  await page.goto('/?doc=skitour/route/2');
  const detail = page.locator('#detail');
  await expect(detail.getByRole('heading', { name: TITLE })).toBeVisible();
  await expect(
    detail.getByText('Pas de GPX pour celui-ci\u00a0: personne n’a encore tracé sa ligne sur Skitour.'),
  ).toBeVisible();
});

test('a page saved from its Save button is listed in the Saved tab and opens again from there', async ({ page }) => {
  await page.goto('/?doc=skitour/route/2');
  const detail = page.locator('#detail');
  await detail.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(detail.getByRole('button', { name: 'Enregistré', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-tab="saved"]').click();
  const saved = page.locator('#saved-pages');
  await expect(saved.getByText(TITLE)).toBeVisible();
  await saved.getByText(TITLE).click();
  await expect(detail.getByRole('heading', { name: TITLE })).toBeVisible();
});
