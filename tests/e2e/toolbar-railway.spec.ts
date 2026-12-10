/**
 * Toolbar: pointer modes (Select / Pan) and the Railway group (shortcut icons, the Railway dropdown built
 * from the Railway menu, toggles mirrored both ways), and the toolbar fitting narrow windows.
 */
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);
});

test('Railway dropdown has every Railway menu command, check items follow the menu', async ({ page }) => {
  const menuCommands = await page.locator('.menu-dropdown[data-menu="railway"] .menu-dropdown-item[data-action]').evaluateAll((els) => els.map((e) => e.getAttribute('data-action')));
  await page.locator('#btn-railway-menu').click();
  const menu = page.locator('#railway-toolbar-menu');
  await expect(menu).toBeVisible();
  expect(await menu.locator('[data-command]').evaluateAll((els) => els.map((e) => e.getAttribute('data-command')))).toEqual(menuCommands);
  await expect(menu.locator('.rd-toolbar-menu-heading', { hasText: 'Object State › Signal Aspect' })).toHaveCount(1);
  // Snap to Track from the dropdown: the toolbar icon and the menu bar item follow; Esc / click closes
  await menu.locator('[data-command="railwayRoute:toggleSnap"]').click();
  await expect(menu).toBeHidden();
  await expect(page.locator('#btn-snap-track')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.menu-dropdown [data-action="railwayRoute:toggleSnap"]')).toHaveAttribute('aria-checked', 'false');
  await page.locator('#btn-snap-track').click();
  await expect(page.locator('#btn-snap-track')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#railway-toolbar-menu [data-command="railwayRoute:toggleSnap"]')).toHaveAttribute('aria-checked', 'true');
  // the shortcut icons run their commands (Route table opens its dialog)
  await page.locator('#btn-route-table').click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('Pan pointer: a left drag pans, Space keeps it, Esc and Select go back', async ({ page }) => {
  const canvas = page.locator('#graph-container .rd-graph-canvas').first();
  const box = (await canvas.boundingBox())!;
  await canvas.evaluate((el) => {
    el.scrollLeft = 200;
    el.scrollTop = 200;
  });
  await expect(page.locator('#btn-pointer-select')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#btn-pointer-pan').click();
  await expect(page.locator('#btn-pointer-pan')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#btn-pointer-select')).toHaveAttribute('aria-pressed', 'false');
  await expect(canvas).toHaveClass(/rd-pan-mode/);
  await page.mouse.move(box.x + 400, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + 250, { steps: 5 });
  await page.mouse.up();
  expect(await canvas.evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([300, 250]);
  // Space press and release (its own pan mode) leaves the Pan pointer on
  await page.mouse.click(box.x + 500, box.y + 400);
  await page.keyboard.down(' ');
  await page.keyboard.up(' ');
  await expect(canvas).toHaveClass(/rd-pan-mode/);
  await page.keyboard.press('Escape');
  await expect(canvas).not.toHaveClass(/rd-pan-mode/);
  await expect(page.locator('#btn-pointer-select')).toHaveAttribute('aria-pressed', 'true');
  // the Pan button toggles; Select ends it too
  await page.locator('#btn-pointer-pan').click();
  await expect(canvas).toHaveClass(/rd-pan-mode/);
  await page.locator('#btn-pointer-select').click();
  await expect(canvas).not.toHaveClass(/rd-pan-mode/);
});

for (const width of [1100, 900]) {
  test(`the toolbar fits a ${width} px window (Railway shortcuts fold into the dropdown)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const toolbar = page.locator('#toolbar-container');
    expect(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(page.locator('#btn-fullscreen')).toBeInViewport();
    await expect(page.locator('#btn-railway-menu')).toBeVisible();
    await expect(page.locator('#btn-pointer-pan')).toBeVisible();
    await expect(page.locator('#btn-route-table')).toBeHidden();
  });
}
