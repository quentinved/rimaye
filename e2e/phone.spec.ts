// The page on a phone held upright: the search on the map, the sections along the foot of the screen, and between
// them a sheet a finger opens. Only what the layout promises is checked here; the lists are the other files'.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const SCREEN = { width: 390, height: 664 };
test.use({ viewport: SCREEN, hasTouch: true });

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
  await context.addInitScript(() => localStorage.setItem('versant.welcome.seen', 'true'));
});

/** How far down the screen the sheet's top edge is, in pixels. */
const sheetTop = (page: Page): Promise<number> =>
  page.locator('.sheet').evaluate((el) => Math.round(el.getBoundingClientRect().top));
/** The sheet folded shows a line of its list over the sections, no more. */
const FOLDED = SCREEN.height - 130;

test('a phone opens on the map: the search over it, the sections along its foot, the sheet folded', async ({ page }) => {
  await page.goto('/');
  const tabs = await page.locator('.tabbar').boundingBox();
  expect(tabs && Math.round(tabs.y + tabs.height)).toBe(SCREEN.height);
  const search = await page.locator('.search').boundingBox();
  expect(search?.y).toBeLessThan(20);
  expect(await sheetTop(page)).toBeGreaterThan(FOLDED);
  await expect(page.locator('.views')).toHaveJSProperty('inert', true);
});

test('a tap on its handle opens the sheet half way, another folds it', async ({ page }) => {
  await page.goto('/');
  await page.locator('#sheet-grab').tap();
  await expect.poll(() => sheetTop(page)).toBeLessThan(SCREEN.height - 200);
  await expect(page.locator('.views')).toHaveJSProperty('inert', false);
  await page.locator('#sheet-grab').tap();
  await expect.poll(() => sheetTop(page)).toBeGreaterThan(FOLDED);
});

test('Filters, a button on the map, bring the folded sheet up with them', async ({ page }) => {
  await page.goto('/');
  await page.locator('#filters-button').tap();
  await expect(page.locator('#filters')).toBeVisible();
  const row = await page.locator('.chips-row').boundingBox();
  const under = row ? row.y + row.height + 16 : 0;
  await expect.poll(() => sheetTop(page)).toBeLessThan(under);
});

test('the activities stay in sight under the search, while searching too', async ({ page }) => {
  await page.goto('/');
  const ice = page.locator('.acts-row [data-chip="ice"]');
  const all = page.locator('.acts-row [data-sports-all]');
  await ice.tap();
  await expect(ice).toHaveAttribute('aria-pressed', 'true');
  await expect(all).toBeInViewport();
  await page.locator('#search').fill('Aiguille');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'search');
  await expect(ice).toBeInViewport();
  await expect(all).toBeInViewport();
});

test('a tap picks an activity and another lets it go, with Toutes lit while none is picked', async ({ page }) => {
  await page.goto('/');
  const ice = page.locator('.acts-row [data-chip="ice"]');
  const all = page.locator('.acts-row [data-sports-all]');
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(ice).toHaveAttribute('aria-pressed', 'false');
  await ice.tap();
  await expect(ice).toHaveAttribute('aria-pressed', 'true');
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await ice.tap();
  await expect(ice).toHaveAttribute('aria-pressed', 'false');
  await expect(all).toHaveAttribute('aria-pressed', 'true');
});

test('the filters let go when a finger folds the sheet, and open again in working order', async ({ page }) => {
  await page.goto('/');
  await page.locator('#filters-button').tap();
  await page.locator('#sheet-grab').tap();
  await expect(page.locator('#filters')).toBeHidden();
  await expect.poll(() => sheetTop(page)).toBeGreaterThan(FOLDED);
  await page.locator('#filters-button').tap();
  await page.locator('#filters-done').tap();
  await expect(page.locator('#filters')).toBeHidden();
});

test('another section closes the filters: its own lists show, not an empty sheet', async ({ page }) => {
  await page.goto('/');
  await page.locator('#filters-button').tap();
  await page.locator('.tabbar [data-tab="saved"]').tap();
  await expect(page.locator('#filters')).toBeHidden();
  await expect(page.locator('.view[data-view="saved"]')).toBeVisible();
  await expect.poll(() => sheetTop(page)).toBeGreaterThan(200);
});

for (const [menu, button] of [
  ['#layers', '#layers-button'],
  ['#lines-menu', '.tool-dock [data-tool="lines"]'],
] as const)
  test(`the ${menu} menu, a sheet over the map, closes by its own button`, async ({ page }) => {
    await page.goto('/');
    await page.locator(button).tap();
    await expect(page.locator(menu)).toBeVisible();
    await page.locator(`${menu} [data-close]`).tap();
    await expect(page.locator(menu)).toBeHidden();
  });

test('a tap beside a menu closes it and is not a tap on the map', async ({ page }) => {
  await page.goto('/');
  await page
    .locator('.maplibregl-canvas')
    .evaluate((map) => map.addEventListener('click', () => document.body.setAttribute('data-map-tapped', '')));
  await page.locator('.tool-dock [data-tool="lines"]').tap();
  await page.touchscreen.tap(120, 250);
  await expect(page.locator('#lines-menu')).toBeHidden();
  await expect(page.locator('body')).not.toHaveAttribute('data-map-tapped');
  // The menu gone, the map answers again. Elsewhere: the same spot so soon would be a double tap, which zooms.
  await page.touchscreen.tap(200, 420);
  await expect(page.locator('body')).toHaveAttribute('data-map-tapped');
});

test('a field of the sheet goes up with it, clear of the keyboard', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tabbar [data-tab="plan"]').tap();
  await page.locator('#ways-to').tap();
  await expect.poll(() => sheetTop(page)).toBeLessThan(140);
  await expect
    .poll(() => page.locator('#ways-to').evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeLessThan(SCREEN.height / 2 - 60);
});

test('a list item brought into view under the folded sheet moves the list, not the screen', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toHaveClass(/sheet-collapsed/);
  // What a line tapped on the map does to its card (catalog.ts): the browser scrolls every box above it.
  await page.locator('.view[data-view="explore"] > :last-child').evaluate((el) => el.scrollIntoView());
  const tabs = await page.locator('.tabbar').boundingBox();
  expect(tabs && Math.round(tabs.y + tabs.height)).toBe(SCREEN.height);
});

test('a tool switched on folds the sheet, and its button counts it', async ({ page }) => {
  await page.goto('/');
  await page.locator('#sheet-grab').tap();
  await page.locator('.dock-fold').tap();
  await page.locator('.tool-dock [data-tool="relief"]').tap();
  await expect(page.locator('body')).toHaveClass(/sheet-collapsed/);
  await expect(page.locator('.dock-fold')).toHaveAttribute('data-on', '1');
});

test('the sun lights the map at the hour it is, its card folded to one line that says the hour', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 18, 10, 30));
  await page.goto('/');
  await expect(page.locator('#sun-card')).toBeVisible();
  await expect(page.locator('#sun-card')).toHaveJSProperty('open', false);
  await expect(page.locator('#sun-sum')).toHaveText('10:30 · maintenant');
  await page.locator('#sun-card > summary').tap();
  await page.locator('#sun-slider').fill('480');
  await expect(page.locator('#sun-time')).toHaveText('08:00');
  await expect(page.locator('#sun-now')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#sun-now').tap();
  await expect(page.locator('#sun-time')).toHaveText('10:30');
});

test('Parapente, a tool of its own, opens its card and the take-offs, and its button turns it off', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('.dock-fold').tap();
  await page.locator('.tool-dock [data-tool="fly"]').tap();
  await expect(page.locator('#wind-card')).toBeVisible();
  await expect(page.locator('body')).toHaveClass(/sheet-collapsed/);
  // The cards slide as the tools fold away: on CI's slow screen one tap can land where the button was.
  await expect(async () => {
    await page.locator('#wind-card .wind-where').tap();
    await expect.poll(() => sheetTop(page), { timeout: 5_000 }).toBeLessThan(SCREEN.height - 200);
  }).toPass({ timeout: 40_000 });
  await expect(page.locator('.view[data-view="fly"]')).toBeVisible();
  await page.locator('.dock-fold').tap();
  await page.locator('.tool-dock [data-tool="fly"]').tap();
  await expect(page.locator('#wind-card')).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'explore');
});

test.describe('in the iPhone app, which has a tab bar of its own under the page', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Mobile/15E148 VersantApp/1.0' });

  test('the sections ride on the sheet, under its handle', async ({ page }) => {
    await page.goto('/');
    const tabs = await page.locator('.sheet > .tabbar').boundingBox();
    expect(tabs?.y).toBeGreaterThan(await sheetTop(page));
    expect(tabs && Math.round(tabs.y + tabs.height)).toBeLessThanOrEqual(SCREEN.height);
    await page.locator('.tabbar [data-tab="plan"]').tap();
    await expect.poll(() => sheetTop(page)).toBeLessThan(SCREEN.height - 200);
  });
});
