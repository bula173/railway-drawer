/**
 * @file auto-routes.spec.ts
 * @brief Railway > Auto-create Routes (default on) and Railway > Create Routes: a station (T1 with
 *        points W1 to T2, signals S1, S4, S2 on T1 and S3 on T2, all nominal) inserted in one edit ->
 *        routes S1>S4 (W1 normal), S1>S3 (W1 reverse), S4>S2 on the Routes layer, rendered, marked
 *        auto; Delete on S4 (real key) -> S1>S2 instead, ONE Ctrl+Z gives S4 and its routes back;
 *        dragging S2 moves the end of its route. Switched off for the diagram (menu checkbox -> root attribute rdAutoRoutes="0") a deleted
 *        signal (Edit > Delete) leaves its routes dead until Railway > Create Routes (toast) removes them and adds
 *        S1>S2; the Data panel checkbox switches it back on. Screenshot in test-results/auto-routes/. Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clickMenuItem } from './menu-helpers';

const SHOT_DIR = 'test-results/auto-routes';

async function inGraph<T>(page: Page, body: string, arg?: unknown): Promise<T> {
  return page.evaluate(async ({ body, arg }) => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
    return new Function('graph', 'tab', 'arg', body)(tab.graph, tab, arg);
  }, { body, arg }) as Promise<T>;
}

const FIND = `
  const all = []; const walk = (c) => { for (const k of c.children ?? []) { all.push(k); walk(k); } };
  walk(graph.getDataModel().getRoot());
  const byId = (id) => all.find((c) => c.value?.getAttribute?.('rdId') === id);`;

const edge = (kind: string, id: string, x1: number, y1: number, x2: number, y2: number): string =>
  `<object label="" id="${id.toLowerCase()}" rdKind="${kind}" rdId="${id}"><mxCell style="endArrow=none;strokeWidth=4;" edge="1" parent="1"><mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry></mxCell></object>`;
const signal = (id: string, cx: number, cy: number): string =>
  `<object label="${id}" id="${id.toLowerCase()}" rdKind="signal" rdId="${id}" rdDirection="nominal" rdSignalType="main"><mxCell style="rounded=0;fillColor=#ffffff;" vertex="1" parent="1"><mxGeometry x="${cx - 10}" y="${cy - 10}" width="20" height="20" as="geometry"/></mxCell></object>`;
const STATION = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
${edge('track', 'T1', 100, 200, 700, 200)}${edge('track', 'T2', 400, 300, 900, 300)}${edge('points', 'W1', 300, 200, 400, 300)}
${signal('S1', 150, 220)}${signal('S4', 550, 220)}${signal('S2', 650, 220)}${signal('S3', 800, 320)}
</root></mxGraphModel>`;

/** Routes as `entry>exit points` (sorted) with the auto marker. */
const routes = (page: Page): Promise<string[]> =>
  inGraph(page, `${FIND}
    return all.filter((c) => c.value?.getAttribute?.('rdKind') === 'route').map((c) => {
      const v = c.value, p = v.getAttribute('rdPoints') ?? '';
      return v.getAttribute('rdEntrySignal') + '>' + v.getAttribute('rdExitSignal') + (p ? ' ' + p : '') + (v.getAttribute('rdAutoRoute') === '1' ? '' : ' (hand)');
    }).sort();`);

const client = (page: Page, x: number, y: number): Promise<{ x: number; y: number }> =>
  inGraph(page, `const s = graph.view.scale, t = graph.view.translate, c = graph.container, r = c.getBoundingClientRect();
    return { x: r.left + (arg.x + t.x) * s - c.scrollLeft, y: r.top + (arg.y + t.y) * s - c.scrollTop };`, { x, y });

async function openApp(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1, { timeout: 30_000 });
}

async function insertStation(page: Page): Promise<void> {
  await page.evaluate(async (xml) => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const { importDrawioXmlIntoModel } = await import('/src/services/drawio-xml.ts' as string);
    const graph = registry.ServiceRegistry.getTabManager().getActiveTab().graph;
    const tmp = new (graph.getDataModel().constructor)();
    importDrawioXmlIntoModel(xml, tmp);
    graph.importCells(tmp.getCell('1').children.slice(), 0, 0, graph.getDefaultParent());
    graph.clearSelection();
  }, STATION);
}

async function pressDelete(page: Page, id: string): Promise<void> {
  await inGraph(page, `${FIND} graph.setSelectionCells([byId(arg)]);`, id);
  await page.locator('#graph-container').focus();
  await page.keyboard.press('Delete');
}

test('signals get routes to the next signal facing the same way, one undo step with the edit', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openApp(page);
  await insertStation(page);
  await expect.poll(() => routes(page)).toEqual(['S1>S3 W1:reverse', 'S1>S4 W1:normal', 'S4>S2']);
  // on the Routes layer, rendered; the entry signal lists its routes
  expect(await inGraph<number>(page, `${FIND} return all.filter((c) => c.value?.getAttribute?.('rdKind') === 'route' && c.getParent().getId() === 'rd-routes' && graph.view.getState(c)?.shape).length;`)).toBe(3);
  expect(await inGraph<string>(page, `${FIND} return byId('S1').value.getAttribute('rdRoutes');`)).toMatch(/^R\d, R\d$/);
  await page.screenshot({ path: `${SHOT_DIR}/routes.png` });

  // Delete S4: its routes go, S1 > S2 comes; one Ctrl+Z gives everything back
  await pressDelete(page, 'S4');
  await expect.poll(() => routes(page)).toEqual(['S1>S2 W1:normal', 'S1>S3 W1:reverse']);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => routes(page)).toEqual(['S1>S3 W1:reverse', 'S1>S4 W1:normal', 'S4>S2']);

  // drag S2 50 to the right: the end of S4 > S2 follows
  await inGraph(page, 'graph.clearSelection();');
  const from = await client(page, 650, 220);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y, { steps: 3 });
  await page.mouse.move(from.x + 50, from.y, { steps: 10 });
  await page.mouse.up();
  await expect
    .poll(() => inGraph<number>(page, `${FIND} const r = all.find((c) => c.value?.getAttribute?.('rdExitSignal') === 'S2'); return Math.round(r.getGeometry().targetPoint.x);`))
    .toBe(700);
  expect(errors).toEqual([]);
});

test('switched off: routes stay as they are until Railway > Create Routes', async ({ page }) => {
  await openApp(page);
  await insertStation(page);
  await expect.poll(async () => (await routes(page)).length).toBe(3);

  await page.locator('.menu-item[data-menu="railway"]').click();
  const item = page.locator('.menu-dropdown[data-menu="railway"] [data-action="toggleAutoRoutes"]');
  await expect(item).toHaveAttribute('aria-checked', 'true');
  await item.click();
  // per diagram: stored on the root cell (saved with the file)
  expect(await inGraph<string>(page, `return graph.getDataModel().getRoot().value?.getAttribute?.('rdAutoRoutes') ?? '';`)).toBe('0');
  await page.keyboard.press('Escape');

  await inGraph(page, `${FIND} graph.setSelectionCells([byId('S4')]);`);
  await clickMenuItem(page, 'edit', 'delete');
  await expect.poll(() => inGraph<boolean>(page, `${FIND} return !byId('S4');`)).toBe(true);
  expect(await routes(page)).toEqual(['S1>S3 W1:reverse', 'S1>S4 W1:normal', 'S4>S2']);

  await clickMenuItem(page, 'railway', 'railwayRoute:createRoutes');
  await expect(page.locator('.notification', { hasText: /Routes: 1 created .*, 2 removed/ })).toBeVisible();
  expect(await routes(page)).toEqual(['S1>S2 W1:normal', 'S1>S3 W1:reverse']);

  await clickMenuItem(page, 'railway', 'railwayRoute:createRoutes');
  await expect(page.locator('.notification', { hasText: 'Routes are up to date' })).toBeVisible();
  await page.locator('.menu-item[data-menu="railway"]').click();
  await expect(item).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  // the Data panel checkbox switches it back on (one undo step)
  await inGraph(page, 'graph.clearSelection();');
  await page.locator('.right-panel-switch-btn[data-right-panel="data"]').click();
  const setting = page.locator('[data-testid="railway-diagram-settings"] input[data-setting="rdAutoRoutes"]');
  await expect(setting).not.toBeChecked();
  await setting.check();
  expect(await inGraph<string | null>(page, `return graph.getDataModel().getRoot().value?.getAttribute?.('rdAutoRoutes') ?? null;`)).toBeNull();
  await page.locator('.menu-item[data-menu="railway"]').click();
  await expect(item).toHaveAttribute('aria-checked', 'true');
});
