// The end-to-end tests (e2e/): the built web app and the server, in Chromium. `npm run e2e`.
import { defineConfig, devices } from '@playwright/test';
import { E2E_PORT } from './e2e/place.ts';

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/setup.ts',
  // One server and one database for every test: they only read the catalogue.
  workers: 1,
  // A CI runner draws the 3D map without a GPU, on the two cores the server also needs: a page there takes
  // twenty seconds to load where the Mac takes three, and a page's lists can take as long again after it.
  timeout: 90_000,
  expect: { timeout: 40_000 },
  forbidOnly: !!process.env['CI'],
  reporter: process.env['CI'] ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${E2E_PORT}`,
    locale: 'fr-FR',
    trace: 'retain-on-failure',
    // The map jumps where it would fly (MapLibre's own rule): fewer frames to draw in software.
    contextOptions: { reducedMotion: 'reduce' },
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // The map is WebGL: without a GPU, Chromium draws it in software.
        launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
      },
    },
  ],
});
