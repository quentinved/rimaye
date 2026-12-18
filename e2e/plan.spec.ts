// Plan as someone meets it: where the day goes, then the ways there from both sites. Only the server under test
// answers, as in mountain.spec.ts.
import { expect, test } from '@playwright/test';
import type { Map as MapLibreMap } from 'maplibre-gl';

type MapLibre = typeof import('maplibre-gl');
type Kept = Window & { keptMap?: MapLibreMap };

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
  await expect(card).toContainText('Pas de GPX pour celui-ci\u00a0: personne n’a encore tracé sa ligne sur Camptocamp.');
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
  await expect(trip).toContainText('Suis Le Buet par le vallon de Bérard');
  await expect(trip.locator('.plan-leg .src')).toContainText('Skitour');
  await expect(trip.getByRole('button', { name: 'Laisser Rimaye la tracer' })).toBeVisible();
  await expect(trip.getByRole('button', { name: 'Ajouter la route pour y aller' })).toBeVisible();
});

test('with the start still to place, a tap on a line drawn to the goal places the start', async ({
  context,
  page,
}) => {
  test.slow();
  // Keeps the map the app makes, to find where Plan drew its line on screen.
  await context.addInitScript(() => {
    let lib: MapLibre | undefined;
    Object.defineProperty(window, 'maplibregl', {
      get: () => lib,
      set(ns: MapLibre) {
        class KeptMap extends ns.Map {
          constructor(...args: ConstructorParameters<MapLibre['Map']>) {
            super(...args);
            (window as Kept).keptMap = this;
          }
        }
        lib = { ...ns, Map: KeptMap };
      },
    });
  });
  await page.goto('/');
  await page.locator('[data-tab="plan"]').click();
  await page.locator('[data-sport="skitour"]').click();
  await page.locator('#ways-to').fill('le buet');
  await page.locator('#ways-to ~ .plan-suggest button').first().click();
  // A bend of seed.sql's line up Le Buet, once drawn and in sight.
  const onLine = (): Promise<{ x: number; y: number } | null> =>
    page.evaluate(() => {
      const map = (window as Kept).keptMap;
      if (!map?.getLayer('plan-found')) return null;
      const { x, y } = map.project([6.88, 46.012]);
      const near = map.queryRenderedFeatures(
        [
          [x - 3, y - 3],
          [x + 3, y + 3],
        ],
        { layers: ['plan-found'] },
      );
      const canvas = map.getCanvas();
      const { left, top } = canvas.getBoundingClientRect();
      const seen = document.elementFromPoint(left + x, top + y) === canvas;
      return near.length && seen ? { x: left + x, y: top + y } : null;
    });
  await expect.poll(onLine, { timeout: 60_000 }).not.toBeNull();
  const at = await onLine();
  if (!at) throw new Error('the line went out of sight');
  await page.mouse.click(at.x, at.y);
  await expect(page.locator('.ways-end[data-end="from"] b')).toBeVisible();
  await expect(page.locator('[data-trip]')).toHaveCount(0);
});

test('from where the person is, a way up a mountain a drive away opens on the day: the road first', async ({
  context,
  page,
}) => {
  // Annecy, some 60 km from where seed.sql's line up Le Buet starts.
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ longitude: 6.129, latitude: 45.899 });
  // OSRM as it answers a drive: 61 km in an hour and a quarter.
  await context.route('https://routing.openstreetmap.de/**', (route) =>
    route.fulfill({
      json: {
        code: 'Ok',
        routes: [{ distance: 61000, duration: 4500, geometry: { coordinates: [[6.129, 45.899], [6.9195, 46.0188]] } }],
      },
    }),
  );
  await page.goto('/');
  await page.locator('[data-tab="plan"]').click();
  await page.locator('[data-sport="skitour"]').click();
  await page.getByRole('button', { name: 'Là où je suis' }).click();
  await expect(page.locator('.ways-end[data-end="from"] b')).toHaveText('ta position');
  await page.locator('#ways-to').fill('le buet');
  await page.locator('#ways-to ~ .plan-suggest button').first().click();
  const list = page.locator('#ways-body');
  await expect(list).toContainText('ta position → Le Buet');
  await list.locator('.way', { hasText: 'Le Buet par le vallon de Bérard' }).click();
  const drive = page.locator('#way-day .trip-leg.drive');
  await expect(drive).toContainText('61 km depuis ta position');
  await expect(drive.locator('.trip-time')).toHaveText('1 h 15');
  await expect(drive.getByRole('link', { name: 'Google Maps' })).toHaveAttribute('href', /origin=45\.89900,6\.12900/);
  await expect(page.locator('#way-day .trip-stop').first()).toContainText('Là où commence la ligne');
});

test('Tracer, on the map, opens a line of your own: a click on the map is its start', async ({ page }) => {
  await page.goto('/');
  await page.locator('[data-tool="draw"]').click();
  await expect(page.locator('.tabbar [data-tab="plan"]')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#plan-editor-head')).toHaveText('Ta ligne');
  await expect(page.locator('#plan-banner')).toHaveText('Clique sur la carte pour placer ton départ');
  // Right of the panel, below the map's cards.
  await page.mouse.click(800, 450);
  await expect(page.locator('#plan-points')).toContainText('Départ');
  await expect(page.locator('#plan-banner')).toHaveText('Clique là où tu vas');
});
