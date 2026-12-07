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
  await expect.poll(() => sheetTop(page)).toBeLessThan(140);
});

test('a tool switched on folds the sheet, and its button counts it', async ({ page }) => {
  await page.goto('/');
  await page.locator('#sheet-grab').tap();
  await page.locator('.dock-fold').tap();
  await page.locator('.tool-dock [data-tool="terrain"]').tap();
  await expect(page.locator('body')).toHaveClass(/sheet-collapsed/);
  await expect(page.locator('.dock-fold')).toHaveAttribute('data-on', '1');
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
