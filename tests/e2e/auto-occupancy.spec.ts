/**
 * @file auto-occupancy.spec.ts
 * @brief Railway > Object State > Auto-occupy Under Trains (default on) with a real mouse: the
 *        built-in template "MA length and speed" is inserted (its train TR1 stands on TC3: kept as
 *        drawn, like a file opened), TR1 is dragged onto TC4 -> TC4 occupied (rendered red); ONE
 *        Ctrl+Z undoes the drag and the occupancy together, Ctrl+Y redoes both; dragged back onto
 *        TC3 -> TC3 occupied, TC4 back to its drawn look. Switched off (menu checkbox, persisted), a drag changes no state. Dark theme: the
 *        occupied section is drawn in the same red. Screenshots before / after the drag (light,
 *        dark) in test-results/auto-occupancy/. Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openLeftTab } from './menu-helpers';

const SHOT_DIR = 'test-results/auto-occupancy';

async function inGraph<T>(page: Page, body: string, arg?: unknown): Promise<T> {
  return page.evaluate(async ({ body, arg }) => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
    return new Function('graph', 'tab', 'arg', body)(tab.graph, tab, arg);
  }, { body, arg }) as Promise<T>;
}

/** Shared lookup (in the page): the cell of a railway object id. */
const FIND = `
  const all = []; const walk = (c) => { for (const k of c.children ?? []) { all.push(k); walk(k); } };
  walk(graph.getDataModel().getRoot());
  const byId = (id) => all.find((c) => c.value?.getAttribute?.('rdId') === id);`;

/** rdState / rdAutoOccupied / rdBaseStyle (remembered drawn look) of a section and the stroke the view draws for it. */
const section = (page: Page, id: string): Promise<{ state: string; marker: string; stroke: string; base: string }> =>
  inGraph(page, `${FIND}
    const cell = byId(arg);
    const node = graph.view.getState(cell)?.shape?.node;
    const els = node ? [node, ...node.querySelectorAll('path')].filter((e) => e.getAttribute('visibility') !== 'hidden') : [];
    const strokeEl = els.find((e) => { const v = e.getAttribute('stroke'); return v && !['white', 'transparent', 'none'].includes(v.toLowerCase()); });
    return { state: cell.value.getAttribute('rdState') ?? '', marker: cell.value.getAttribute('rdAutoOccupied') ?? '', base: cell.value.getAttribute('rdBaseStyle') ?? '', stroke: (strokeEl?.getAttribute('stroke') ?? '').toLowerCase() };`, id);

/** Client points: the centre of the train and the point above the middle of a section at the train's height. */
const dragPoints = (page: Page, trainId: string, sectionId: string): Promise<{ from: { x: number; y: number }; to: { x: number; y: number } }> =>
  inGraph(page, `${FIND}
    const s = graph.view.scale, t = graph.view.translate, c = graph.container, r = c.getBoundingClientRect();
    const client = (x, y) => ({ x: r.left + (x + t.x) * s - c.scrollLeft, y: r.top + (y + t.y) * s - c.scrollTop });
    const abs = (cell) => { const g = cell.getGeometry(); let x = g.x, y = g.y; for (let p = cell.getParent(); p && p.getGeometry(); p = p.getParent()) { x += p.getGeometry().x; y += p.getGeometry().y; } return { x, y, w: g.width, h: g.height }; };
    const tr = abs(byId(arg.trainId));
    const sec = graph.view.getState(byId(arg.sectionId));
    const pts = sec.absolutePoints;
    const midX = (pts[0].x + pts[pts.length - 1].x) / 2 / s - t.x;
    return { from: client(tr.x + tr.w / 2, tr.y + tr.h / 2), to: client(midX, tr.y + tr.h / 2) };`, { trainId, sectionId });

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

async function openApp(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.evaluate((t) => {
    localStorage.clear();
    localStorage.setItem('rd.theme', t);
  }, theme);
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1, { timeout: 30_000 });
}

async function insertTemplate(page: Page, name: string): Promise<void> {
  await openLeftTab(page, 'templates');
  const tile = page.locator('#templates-panel [data-section="builtin"] .rd-tpl-tile').filter({ has: page.locator('.rd-tpl-name', { hasText: new RegExp(`^${name}$`) }) });
  await tile.click();
  await page.locator('.rd-tpl-popover [data-action="insert"]').click();
  await expect.poll(() => inGraph<boolean>(page, `${FIND} return !!byId('TR1');`)).toBe(true);
  // deselect, so the drag starts on the train and not on a selection handle
  await page.keyboard.press('Escape');
  await inGraph(page, 'graph.clearSelection();');
}

const RED = '#ff0000';

for (const theme of ['light', 'dark'] as const) {
  test(`drag a train: sections follow it, one undo step (${theme})`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openApp(page, theme);
    await insertTemplate(page, 'MA length and speed');

    // inserted with its sections: kept as drawn (TR1 stands on TC3, which the template draws red)
    expect(await section(page, 'TC3')).toMatchObject({ state: '', marker: '', base: '' });
    expect(await section(page, 'TC4')).toMatchObject({ state: '', marker: '', base: '' });
    const tc4Drawn = (await section(page, 'TC4')).stroke;
    expect(tc4Drawn).not.toBe(RED);
    await page.screenshot({ path: `${SHOT_DIR}/before-${theme}.png` });

    let { from, to } = await dragPoints(page, 'TR1', 'TC4');
    await drag(page, from, to);
    await expect.poll(async () => (await section(page, 'TC4')).state).toBe('occupied');
    expect(await section(page, 'TC4')).toMatchObject({ marker: 'none', stroke: RED });
    expect((await section(page, 'TC3')).state).toBe('');
    await page.screenshot({ path: `${SHOT_DIR}/after-${theme}.png` });

    // one Ctrl+Z: train back, TC4 as drawn; Ctrl+Y: moved and occupied again
    await page.keyboard.press('ControlOrMeta+z');
    expect(await section(page, 'TC4')).toMatchObject({ state: '', marker: '', base: '', stroke: tc4Drawn });
    await page.keyboard.press('ControlOrMeta+y');
    expect((await section(page, 'TC4')).state).toBe('occupied');

    // back onto TC3: TC3 occupied by the train, TC4 gets its drawn look back
    await inGraph(page, 'graph.clearSelection();');
    ({ from, to } = await dragPoints(page, 'TR1', 'TC3'));
    await drag(page, from, to);
    await expect.poll(async () => (await section(page, 'TC3')).state).toBe('occupied');
    expect(await section(page, 'TC3')).toMatchObject({ marker: 'none', stroke: RED });
    expect(await section(page, 'TC4')).toMatchObject({ state: '', marker: '', base: '', stroke: tc4Drawn });
    expect(errors).toEqual([]);
  });
}

test('Auto-occupy Under Trains switched off: a drag changes no state', async ({ page }) => {
  await openApp(page, 'light');
  await page.locator('.menu-item[data-menu="railway"]').click();
  const item = page.locator('.menu-dropdown[data-menu="railway"] [data-action="toggleAutoOccupancy"]');
  await page.locator('.menu-submenu[data-submenu="railwayState"] > .menu-submenu-title').hover();
  await expect(item).toHaveAttribute('aria-checked', 'true');
  await item.click();
  expect(await page.evaluate(() => localStorage.getItem('rd.railway.autoOccupancy'))).toBe('0');
  await page.keyboard.press('Escape');
  await expect(page.locator('.menu-dropdown[data-menu="railway"]')).toBeHidden();

  await insertTemplate(page, 'MA length and speed');
  expect((await section(page, 'TC3')).state).toBe('');
  const trainX = (): Promise<number> => inGraph<number>(page, `${FIND} return byId('TR1').getGeometry().x;`);
  const x0 = await trainX();
  const { from, to } = await dragPoints(page, 'TR1', 'TC4');
  await drag(page, from, to);
  await expect.poll(trainX).not.toBe(x0);
  expect((await section(page, 'TC4')).state).toBe('');
  expect((await section(page, 'TC3')).state).toBe('');

  await page.locator('.menu-item[data-menu="railway"]').click();
  await page.locator('.menu-submenu[data-submenu="railwayState"] > .menu-submenu-title').hover();
  await expect(item).toHaveAttribute('aria-checked', 'false');
});
