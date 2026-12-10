/**
 * Railway > Migrate Open Diagrams to Latest Version (src/railway/migrate.ts): routes drawn over their tracks
 * by an older version are redrawn beside them in every open tab, one undo step per tab; up-to-date tabs are
 * left alone. And a library balise renamed in place (double-click) shows its new ID below itself.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clickMenuItem, openLeftTab } from './menu-helpers';

async function inGraph<T>(page: Page, body: string): Promise<T> {
  return page.evaluate(async (body) => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const graph = registry.ServiceRegistry.getTabManager().getActiveTab().graph;
    return new Function('graph', body)(graph);
  }, body) as Promise<T>;
}

/** The first route's start point y and its track's y there (the route's entry signal's track). */
const ROUTE_Y = `const layer = graph.getDataModel().getCell('rd-routes'); const r = layer.getChildAt(0); return r.getGeometry().sourcePoint.y;`;

async function fresh(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);
}

test('migrates the routes of every open diagram, one undo step each', async ({ page }) => {
  await fresh(page);
  await openLeftTab(page, 'templates');
  const open = async (name: RegExp): Promise<void> => {
    const tabs = await page.locator('#tabs-container .tab-button').count();
    await page.locator('#templates-panel [data-section="builtin-1"] .rd-tpl-tile').filter({ has: page.locator('.rd-tpl-name', { hasText: name }) }).click();
    await page.locator('.rd-tpl-popover [data-action="open"]').click();
    await expect(page.locator('#tabs-container .tab-button')).toHaveCount(tabs + 1);
    await expect.poll(() => inGraph<number>(page, `return graph.getDataModel().getCell('rd-routes')?.getChildCount() ?? 0;`)).toBeGreaterThan(0);
  };
  // two drawings of an older version: their routes over the tracks (moved back up by the offset)
  const current: number[] = [];
  for (const name of [/Entry into Full Supervision$/, /Entry into On Sight$/]) {
    await open(name);
    current.push(await inGraph<number>(page, ROUTE_Y));
    await inGraph(page, `
      const model = graph.getDataModel();
      const layer = model.getCell('rd-routes');
      model.beginUpdate();
      try {
        for (let i = 0; i < layer.getChildCount(); i++) {
          const r = layer.getChildAt(i);
          const g = r.getGeometry().clone();
          g.sourcePoint.y -= 46; g.targetPoint.y -= 46;
          for (const p of g.points ?? []) p.y -= 46;
          model.setGeometry(r, g);
        }
      } finally { model.endUpdate(); }`);
    expect(await inGraph<number>(page, ROUTE_Y)).toBe(current[current.length - 1] - 46);
  }
  await clickMenuItem(page, 'railway', 'railwayRoute:migrateAll');
  await expect(page.locator('.notification', { hasText: /Migrated 2 of 3 open diagrams/ })).toBeVisible();
  expect(await inGraph<number>(page, ROUTE_Y)).toBe(current[1]);
  // one undo step in this tab takes it back; the other tab was migrated too
  await page.locator('#btn-undo').click();
  expect(await inGraph<number>(page, ROUTE_Y)).toBe(current[1] - 46);
  await page.locator('#tabs-container .tab-button').nth(1).click();
  expect(await inGraph<number>(page, ROUTE_Y)).toBe(current[0]);
  // up to date now: nothing more to do in that tab
  await page.locator('#tabs-container .tab-button').nth(2).click();
  await page.locator('#btn-redo').click();
  await clickMenuItem(page, 'railway', 'railwayRoute:migrateAll');
  await expect(page.locator('.notification', { hasText: /All 3 open diagrams are up to date/ })).toBeVisible();
});

test('a library balise renamed in place shows its ID below itself', async ({ page }) => {
  await fresh(page);
  await page.locator('#drawio-palette-container section[data-palette-id="ertms"] .rd-dp-item[title="Single Balise Right"]').click();
  await expect.poll(() => inGraph<number>(page, 'return graph.getSelectionCount();')).toBe(1);
  const at = await inGraph<{ x: number; y: number; id: string }>(page, `
    const c = graph.getSelectionCell(); const s = graph.view.getState(c); const r = graph.container.getBoundingClientRect();
    return { id: c.id, x: r.left + s.x + s.width / 2 - graph.container.scrollLeft, y: r.top + s.y + s.height / 2 - graph.container.scrollTop };`);
  await page.mouse.dblclick(at.x, at.y);
  const editor = page.getByTestId('rd-id-editor');
  await expect(editor).toBeVisible();
  await editor.fill('BG2');
  await editor.press('Enter');
  await expect(editor).toHaveCount(0);
  const shown = await inGraph<{ label: string; below: boolean; textBelow: boolean }>(page, `
    const c = graph.getDataModel().getCell('${at.id}'); const s = graph.view.getState(c);
    const box = s.text?.boundingBox;
    return { label: graph.getLabel(c), below: c.getStyle().verticalLabelPosition === 'bottom', textBelow: !!box && box.y >= s.y + s.height - 1 };`);
  expect(shown).toEqual({ label: 'BG2', below: true, textBelow: true });
  // one undo step takes the ID and the label back
  await page.locator('#btn-undo').click();
  expect(await inGraph<string>(page, `return graph.getLabel(graph.getDataModel().getCell('${at.id}'));`)).toBe('');
});
