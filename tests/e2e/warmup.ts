/**
 * Global setup: opens the app once before the first test. Vite's dev server transforms the modules on the first
 * request, which on a cold CI runner took longer than a test's 5 s expect timeout: the first spec (alphabetically
 * access-identity) failed once and passed on its retry, and CI fails on flaky tests. Playwright starts the webServer
 * before global setup, so the modules are transformed (and cached) here instead.
 */
import { chromium } from '@playwright/test';
import type { FullConfig } from '@playwright/test';

export default async function warmup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) return;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(baseURL);
    await page.locator('#tabs-container .tab-button.active').waitFor({ timeout: 120_000 });
  } finally {
    await browser.close();
  }
}
