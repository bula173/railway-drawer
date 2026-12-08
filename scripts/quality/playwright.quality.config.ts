/**
 * Playwright config of the drawing quality visual review (render.qspec.ts); not part of the CI e2e
 * list. E2E_PORT selects the dev-server port (default 3700), QUALITY_WORKERS the parallel pages.
 */
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 3700);
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: '.',
  testMatch: 'render.qspec.ts',
  fullyParallel: true,
  retries: 0,
  workers: Number(process.env.QUALITY_WORKERS ?? 4),
  reporter: 'dot',
  use: { baseURL, ...devices['Desktop Chrome'] },
  webServer: {
    command: `npx vite --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: true,
    cwd: '../..',
  },
});
