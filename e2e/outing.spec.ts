// A recording nobody stopped, made into an outing: cut, told, handed to Camptocamp filled, and sent for the owner to
// read. Only the server under test answers.
import { expect, test } from '@playwright/test';
import { toGPX } from '../web/src/geo.ts';
import type { TracePoint } from '../web/src/geo.ts';

/** Two hours up from the valley of Les Confins, half an hour down, then forty minutes of road and an hour at home. */
function leftRunning(): string {
  const start = Date.UTC(2026, 11, 20, 7) / 1000;
  const points = Array.from({ length: 1501 }, (_, i): TracePoint => {
    const high = i <= 720 ? i / 720 : i <= 900 ? 1 - (i - 720) / 180 : 0;
    const road = Math.min(Math.max(i - 900, 0), 240);
    return [6.5 - road * 0.0018, 45.88 + high * 0.03, 1450 + high * 1000 - road * 3, start + i * 10];
  });
  return toGPX('Dimanche', [points]);
}

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) => {
    const { hostname } = new URL(route.request().url());
    if (hostname === '127.0.0.1') return route.continue();
    return hostname === 'www.camptocamp.org' ? route.fulfill({ body: 'the form' }) : route.abort();
  });
  await context.addInitScript(() => localStorage.setItem('versant.welcome.seen', 'true'));
});

test('a recording left running is cut, told, copied and sent', async ({ context, page }) => {
  test.slow();
  await page.goto('/');
  await page.locator('.tabbar [data-tab="saved"]').click();
  const file = { name: 'dimanche.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(leftRunning()) };
  await page.locator('#outing-import').setInputFiles(file);
  const phases = page.locator('.cut-phases');
  // The road and the evening are out: two and a half hours are left of the four.
  await expect(phases).toContainText(/En tout2 h (2[89]|3[01])/);
  await page.locator('[data-cut="whole"]').click();
  await expect(phases).toContainText('En tout4 h 10');
  await page.locator('[data-cut="suggest"]').click();

  const form = page.locator('#outing-form');
  await form.locator('[name="title"]').fill('Tête Pelouse');
  await form.locator('[name="activity"]').selectOption('skitouring');
  await form.locator('[name="grade"]').selectOption('2.2');
  await form.locator('[name="text"]').fill('Belle neige.');
  await form.locator('[name="text"]').blur();
  const opened = context.waitForEvent('page');
  await form.locator('[data-copy="c2c"]').click();
  const camptocamp = new URL((await opened).url());
  expect(camptocamp.pathname).toBe('/outings/add/fr');
  expect(camptocamp.searchParams.get('date_start')).toBe('2026-12-20');
  expect(camptocamp.hash).toContain('#geom=');

  await form.locator('[name="agreed"]').check();
  await form.locator('[type="submit"]').click();
  await expect(form).toContainText('elle est relue avant d’apparaître sur la carte');
  // Kept on this device, with where it stands.
  await page.reload();
  await page.locator('.tabbar [data-tab="saved"]').click();
  await expect(page.locator('#outings-list')).toContainText('En relecture');
});
