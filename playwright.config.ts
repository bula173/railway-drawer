import { defineConfig, devices } from '@playwright/test';

// E2E_PORT selects the dev-server port (default 3000, the Vite default of this repo).
const port = Number(process.env.E2E_PORT ?? 3000);
const baseURL = port === 80 ? 'http://localhost' : `http://localhost:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '*.spec.ts',
  // the app is opened once first, so no test meets a cold dev server (tests/e2e/warmup.ts)
  globalSetup: './tests/e2e/warmup.ts',
  // the dev server runs under the production CSP (public/_headers); any violation fails the run
  globalTeardown: './tests/e2e/csp-teardown.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // Retries absorb infrastructure hiccups, but a test that only passes on a retry is flaky: CI fails
  // on it (failOnFlakyTests) instead of letting it pass silently.
  retries: process.env.CI ? 2 : 0,
  failOnFlakyTests: !!process.env.CI,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? 'list' : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: {
    command: `npx vite --port ${port} --strictPort`,
    // The embed spec frames the app in a sandboxed iframe (vite.config.ts, docs/architecture/embed.md)
    env: { RD_EMBED_DEV: '1' },
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
