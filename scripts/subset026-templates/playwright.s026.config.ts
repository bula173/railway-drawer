/**
 * Playwright config of the SUBSET-026 template generator (build.s026.ts); not part of the CI e2e list.
 * E2E_PORT selects the dev-server port (default 3700).
 */
import { defineConfig, devices } from '@playwright/test';
const port = Number(process.env.E2E_PORT ?? 3700);
const baseURL = `http://localhost:${port}`;
export default defineConfig({
  testDir: '.',
  testMatch: 'build.s026.ts',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: 'line',
  use: { baseURL, ...devices['Desktop Chrome'] },
  webServer: {
    command: `npx vite --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: true,
    cwd: '../..',
  },
});
