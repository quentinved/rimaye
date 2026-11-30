// The end-to-end tests (e2e/): the built web app and the server, in Chromium. `npm run e2e`.
import { defineConfig, devices } from '@playwright/test';
import { E2E_PORT } from './e2e/place.ts';

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/setup.ts',
  // One server and one database for every test, which only read it.
  workers: 1,
  forbidOnly: !!process.env['CI'],
  reporter: process.env['CI'] ? [['github'], ['list']] : 'list',
  use: { baseURL: `http://127.0.0.1:${E2E_PORT}`, trace: 'retain-on-failure' },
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
