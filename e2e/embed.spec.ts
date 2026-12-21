// A route's map on another site: the one page others may frame, for a route with its own line.
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
});

test('only the embed page may be framed by another site', async ({ request }) => {
  expect((await request.get('/embed/?doc=skitour/route/6')).headers()['x-frame-options']).toBeUndefined();
  for (const page of ['/', '/admin/', '/?doc=skitour/route/6', '/api/embed/skitour/6'])
    expect((await request.get(page)).headers()['x-frame-options'], page).toBe('SAMEORIGIN');
});

test('an embed names its route, credits its source and links to its page', async ({ page }) => {
  await page.goto('/embed/?doc=skitour/route/6');
  const facts = page.locator('#facts');
  await expect(facts).toContainText('Le Buet par le vallon de Bérard');
  await expect(facts).toContainText('contributeurs Skitour');
  await expect(facts.getByRole('link', { name: 'Ouvrir sur Rimaye' })).toHaveAttribute(
    'href',
    /\/\?doc=skitour\/route\/6$/,
  );
  await expect(page.locator('#map canvas')).toBeVisible();
});

test('a route without a line of its own has no embed', async ({ page }) => {
  await page.goto('/embed/?doc=skitour/route/2');
  await expect(page.locator('#facts')).toContainText('Cette carte ne s’affiche pas');
});
