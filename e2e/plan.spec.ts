// Plan as someone meets it: where the day goes, then the ways there from both sites. Only the server under test
// answers, as in mountain.spec.ts.
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
  await context.addInitScript(() => localStorage.setItem('versant.welcome.seen', 'true'));
});

test('a way up a mountain that nobody drew says so plainly on its card', async ({ page }) => {
  await page.goto('/');
  await page.locator('[data-tab="plan"]').click();
  await page.locator('[data-sport="skitour"]').click();
  await page.locator('#ways-to').fill('tete pel');
  await page.locator('#ways-to ~ .plan-suggest button').first().click();
  const card = page.locator('#ways-body .way', { hasText: 'Tête Pelouse : Face S en AR' });
  await expect(card).toContainText('No GPX for this one: nobody has drawn its line on Camptocamp yet.');
});

test('a way with a line becomes a trip that follows it, credited to its site', async ({ page }) => {
  // Drawing the trip on a CI runner's software map takes about the 90 s the others get, and some runs more.
  test.slow();
  await page.goto('/');
  await page.locator('[data-tab="plan"]').click();
  await page.locator('[data-sport="skitour"]').click();
  await page.locator('#ways-to').fill('le buet');
  await page.locator('#ways-to ~ .plan-suggest button').first().click();
  const card = page.locator('#ways-body .way', { hasText: 'Le Buet par le vallon de Bérard' });
  // The first colour of the list, the one its line takes on the map.
  await expect(card.locator('.way-swatch')).toHaveCSS('background-color', 'rgb(59, 130, 246)');
  await card.click();
  await page.locator('[data-trip]').click();
  const trip = page.locator('#plan-points');
  await expect(trip).toContainText('Follow Le Buet par le vallon de Bérard');
  await expect(trip.locator('.plan-leg .src')).toContainText('Skitour');
  await expect(trip.getByRole('button', { name: 'Let Versant draw it' })).toBeVisible();
  await expect(trip.getByRole('button', { name: 'Add the drive there' })).toBeVisible();
});
