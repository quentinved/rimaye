// A mountain as someone meets it in the browser: found by name, its page, the ways up it from both sites and
// the itineraries around. Only the server under test answers: no tiles, fonts or forecasts from outside, so
// what passes or fails is Versant's own.
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { SUMMIT } from './place.ts';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
  await context.addInitScript(() => localStorage.setItem('versant.welcome.seen', 'true'));
});

/** The section of the place page under this heading. */
const section = (page: Page, heading: RegExp): Locator =>
  page.locator('#place section').filter({ has: page.getByRole('heading', { name: heading }) });

/** The site of each card, in the order shown ("c2c", "skitour"). */
const sources = async (cards: Locator): Promise<string[]> =>
  (await cards.evaluateAll((all) => all.map((c) => c.getAttribute('data-doc') ?? ''))).map((d) => d.split('/')[0] ?? '');

test("a mountain's page lists Camptocamp's and Skitour's ways up it", async ({ page }) => {
  await page.goto(`/?place=c2c/${SUMMIT}`);
  await expect(page.locator('#place').getByRole('heading', { name: 'Tête Pelouse', exact: true })).toBeVisible();
  const ways = section(page, /voies vers tête pelouse/i);
  await expect(ways.getByText('Tête Pelouse : Face S en AR')).toBeVisible();
  await expect(ways.getByText('Tête Pelouse, Face S depuis la Giettaz')).toBeVisible();
  await expect(page.locator('#place')).toContainText('2 itinéraires');
});

test('the itineraries around a mountain take each site in turn', async ({ page }) => {
  await page.goto(`/?place=c2c/${SUMMIT}`);
  const around = section(page, /autres itinéraires à proximité/i).locator('.card');
  await expect(around).toHaveCount(2);
  expect(await sources(around)).toEqual(['c2c', 'skitour']);
  await expect(around.first()).toContainText('Paré de Joux : Aravicimes');
});

test("a mountain's page shows the latest trip reports around it", async ({ page }) => {
  await page.goto(`/?place=c2c/${SUMMIT}`);
  await expect(section(page, /dernières sorties à proximité/i).getByText('Tête Pelouse au soleil')).toBeVisible();
});

test('a summit is found by part of its name, accents left out', async ({ page }) => {
  await page.goto('/');
  await page.locator('#search').fill('tete pel');
  await page.locator(`.place-hit[data-place-id="c2c/${SUMMIT}"]`).click();
  await expect(page.locator('#place').getByRole('heading', { name: 'Tête Pelouse', exact: true })).toBeVisible();
});
