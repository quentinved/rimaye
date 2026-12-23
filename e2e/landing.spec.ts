// A route's own page, as someone meets it from a search engine and as the search engine itself reads it.
import { expect, test } from '@playwright/test';

const PAGE = '/itineraire/skitour-6/le-buet-par-le-vallon-de-berard';
const TITLE = 'Le Buet par le vallon de Bérard';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
});

test('a first visit from a search engine opens the route, with no guide over it', async ({ page }) => {
  await page.goto(PAGE);
  const detail = page.locator('#detail');
  await expect(detail.getByRole('button', { name: 'Enregistrer', exact: true })).toBeVisible();
  await expect(detail.getByRole('heading', { name: TITLE })).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page).toHaveURL(/\/\?doc=skitour%2Froute%2F6/);
});

test('without the API, which search engines may not read, the page keeps what the server wrote', async ({ page }) => {
  await page.route('**/api/**', (route) => route.abort());
  await page.goto(PAGE);
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  const detail = page.locator('#detail');
  await expect(detail.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  await expect(detail).toContainText('Dénivelé');
});

test.describe('with no script at all', () => {
  test.use({ javaScriptEnabled: false });

  test('the lists lead to every route, and a route to the ones beside it', async ({ page }) => {
    await page.goto('/itineraires');
    await page.getByRole('link', { name: 'Ski de rando', exact: true }).first().click();
    await page.getByRole('link', { name: 'Ailleurs' }).first().click();
    await page.getByRole('link', { name: TITLE }).click();
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(page.locator('.served-more').getByRole('link').first()).toBeVisible();
  });
});

test('an address that leads nowhere says so', async ({ page }) => {
  expect((await page.goto('/nulle-part'))?.status()).toBe(404);
  await expect(page.getByRole('link', { name: 'Ouvrir la carte 3D' })).toBeVisible();
});
