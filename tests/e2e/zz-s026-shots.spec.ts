import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { openLeftTab } from './menu-helpers';

const OUT = process.env.S026_SHOTS ?? '/private/tmp/claude-502/s/255537826744/scratchpad/s026-templates/shots';
const ONLY = process.env.S026_SHOT_ONLY ? new RegExp(process.env.S026_SHOT_ONLY) : null;

test('s026 shots', async ({ page }) => {
  test.setTimeout(1_800_000);
  mkdirSync(OUT, { recursive: true });
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await openLeftTab(page, 'templates');
  const section = process.env.S026_SECTION ?? 'builtin-1';
  const tiles = page.locator(`#templates-panel [data-section="${section}"] .rd-tpl-tile`);
  await expect(tiles.first()).toBeVisible({ timeout: 30_000 });
  const n = await tiles.count();
  const report: string[] = [`${n} tiles`];
  for (let i = 0; i < n; i++) {
    const name = (await tiles.nth(i).locator('.rd-tpl-name').textContent()) ?? `t${i}`;
    if (ONLY && !ONLY.test(name)) continue;
    await openLeftTab(page, 'templates');
    await tiles.nth(i).scrollIntoViewIfNeeded();
    await tiles.nth(i).click();
    await page.locator('.rd-tpl-popover [data-action="open"]').click();
    await expect(page.locator('#tabs-container .tab-button.active')).toContainText(name.slice(0, 12), { timeout: 20_000 });
    await page.waitForTimeout(2500);
    await page.keyboard.press('ControlOrMeta+Shift+H');
    await page.waitForTimeout(1500);
    const badges = await page.locator('[data-testid="problem-badge"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-cell-id')} ${e.className}`));
    const scen = await page.evaluate(() => document.body.innerText.match(/\d+ steps?/g)?.slice(0, 3).join(',') ?? '');
    const file = `${String(i + 1).padStart(2, '0')}-${name.replace(/[^\w.]+/g, '_')}`;
    await page.locator('#graph-container').screenshot({ path: `${OUT}/${file}.png` });
    report.push(`${file}: badges ${badges.length} ${badges.join('; ')} ${scen}`);
    writeFileSync(`${OUT}/report.txt`, report.join('\n') + '\n');
  }
});
