/**
 * @file track-sections.spec.ts
 * @brief Railway > Auto-split Tracks into Sections (default on) and Split Tracks into Sections, with
 *        a real mouse: a track T1 with two TC joints inserted in one edit -> three sections TS1..TS3
 *        between the joints and the track ends, drawn on the track, the joints naming their two
 *        sections; dragging J1 along the track moves the boundary (IDs kept) and ONE Ctrl+Z undoes
 *        the drag and the split together; Delete on J2 merges its two sections. Switched off for the
 *        diagram (menu checkbox -> root attribute rdAutoSections="0") a drag changes no section; the context menu of the track then offers
 *        "Split into Sections", which brings them up to date (toast). Screenshot in
 *        test-results/track-sections/. Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clickMenuItem } from './menu-helpers';

const SHOT_DIR = 'test-results/track-sections';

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

const joint = (id: string, x: number, y: number): string =>
  `<object label="" id="${id.toLowerCase()}" rdKind="insulatedJoint" rdId="${id}"><mxCell style="rounded=0;fillColor=#000000;" vertex="1" parent="1"><mxGeometry x="${x - 5}" y="${y - 6}" width="10" height="12" as="geometry"/></mxCell></object>`;
const LAYOUT = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
<object label="" id="t1" rdKind="track" rdId="T1" rdKmStart="1" rdKmEnd="1.6"><mxCell style="endArrow=none;strokeWidth=6;strokeColor=#e00000;" edge="1" parent="1"><mxGeometry relative="1" as="geometry"><mxPoint x="100" y="200" as="sourcePoint"/><mxPoint x="700" y="200" as="targetPoint"/></mxGeometry></mxCell></object>
${joint('J1', 300, 200)}${joint('J2', 500, 200)}
</root></mxGraphModel>`;

/** Sections of the diagram: [id, x1, x2] sorted by x, plus the joints' `sections`. */
const sections = (page: Page): Promise<Array<[string, number, number]>> =>
  inGraph(page, `${FIND}
    return all.filter((c) => c.value?.getAttribute?.('rdKind') === 'trackSection').map((c) => {
      const g = c.getGeometry(); const a = g.sourcePoint.x, b = g.targetPoint.x;
      return [c.value.getAttribute('rdId'), Math.round(Math.min(a, b)), Math.round(Math.max(a, b))];
    }).sort((p, q) => p[1] - q[1]);`);
const refs = (page: Page, id: string): Promise<string> => inGraph(page, `${FIND} return byId(arg).value.getAttribute('rdSections') ?? '';`, id);

/** Client point of a model point. */
const client = (page: Page, x: number, y: number): Promise<{ x: number; y: number }> =>
  inGraph(page, `const s = graph.view.scale, t = graph.view.translate, c = graph.container, r = c.getBoundingClientRect();
    return { x: r.left + (arg.x + t.x) * s - c.scrollLeft, y: r.top + (arg.y + t.y) * s - c.scrollTop };`, { x, y });

async function drag(page: Page, from: { x: number; y: number }, dx: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y, { steps: 3 });
  await page.mouse.move(from.x + dx, from.y, { steps: 12 });
  await page.mouse.up();
}

async function openApp(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1, { timeout: 30_000 });
}

/** Inserts the layout (track + joints) in one edit, as a paste would. */
async function insertLayout(page: Page): Promise<void> {
  await page.evaluate(async (xml) => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const { importDrawioXmlIntoModel } = await import('/src/services/drawio-xml.ts' as string);
    const graph = registry.ServiceRegistry.getTabManager().getActiveTab().graph;
    const tmp = new (graph.getDataModel().constructor)();
    importDrawioXmlIntoModel(xml, tmp);
    graph.importCells(tmp.getCell('1').children.slice(), 0, 0, graph.getDefaultParent());
    graph.clearSelection();
  }, LAYOUT);
}

test('TC joints split their track into sections automatically, one undo step with the edit', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openApp(page);
  await insertLayout(page);
  await expect.poll(() => sections(page)).toEqual([
    ['TS1', 100, 300],
    ['TS2', 300, 500],
    ['TS3', 500, 700],
  ]);
  expect(await refs(page, 'J1')).toBe('TS1, TS2');
  expect(await refs(page, 'J2')).toBe('TS2, TS3');
  // drawn: the section lines are rendered on top of the track
  expect(await inGraph<number>(page, `${FIND} return all.filter((c) => c.value?.getAttribute?.('rdKind') === 'trackSection' && graph.view.getState(c)?.shape).length;`)).toBe(3);
  await page.screenshot({ path: `${SHOT_DIR}/split.png` });

  // drag J1 60 to the right (grid: its box to x 360, centre 365): TS1 / TS2 follow, IDs kept
  await drag(page, await client(page, 300, 200), 60);
  await expect.poll(() => sections(page)).toEqual([
    ['TS1', 100, 365],
    ['TS2', 365, 500],
    ['TS3', 500, 700],
  ]);
  // one Ctrl+Z: J1 back and the sections as before
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => sections(page)).toEqual([
    ['TS1', 100, 300],
    ['TS2', 300, 500],
    ['TS3', 500, 700],
  ]);
  expect(await inGraph<number>(page, `${FIND} return byId('J1').getGeometry().x;`)).toBe(295);

  // Delete J2: its two sections become one (the one it overlaps most keeps its ID; a tie: the first)
  await inGraph(page, `${FIND} graph.setSelectionCells([byId('J2')]);`);
  await page.locator('#graph-container').focus();
  await page.keyboard.press('Delete');
  await expect.poll(() => sections(page)).toEqual([
    ['TS1', 100, 300],
    ['TS2', 300, 700],
  ]);
  expect(await refs(page, 'J1')).toBe('TS1, TS2');
  expect(errors).toEqual([]);
});

test('switched off: a drag changes no section; Split into Sections (context menu) brings them up to date', async ({ page }) => {
  await openApp(page);
  await insertLayout(page);
  await expect.poll(async () => (await sections(page)).length).toBe(3);

  await page.locator('.menu-item[data-menu="railway"]').click();
  const item = page.locator('.menu-dropdown[data-menu="railway"] [data-action="toggleAutoSections"]');
  await expect(item).toHaveAttribute('aria-checked', 'true');
  await item.click();
  // per diagram: stored on the root cell (saved with the file)
  expect(await inGraph<string>(page, `return graph.getDataModel().getRoot().value?.getAttribute?.('rdAutoSections') ?? '';`)).toBe('0');
  await page.keyboard.press('Escape');

  await drag(page, await client(page, 300, 200), 60);
  await expect.poll(() => inGraph<number>(page, `${FIND} return byId('J1').getGeometry().x;`)).toBe(360);
  expect((await sections(page))[0]).toEqual(['TS1', 100, 300]);

  // right-click the track (its section line lies on top): Split into Sections
  await inGraph(page, 'graph.clearSelection();');
  const at = await client(page, 650, 200);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const split = page.locator('#context-menu [data-action="railwayRoute:splitSections"]');
  await expect(split).toBeVisible();
  await split.click();
  await expect(page.locator('.notification', { hasText: 'Split T1' })).toBeVisible();
  expect(await sections(page)).toEqual([
    ['TS1', 100, 365],
    ['TS2', 365, 500],
    ['TS3', 500, 700],
  ]);

  // Railway menu: nothing left to do
  await clickMenuItem(page, 'railway', 'railwayRoute:splitSections');
  await expect(page.locator('.notification', { hasText: 'Track sections are up to date' })).toBeVisible();

  await page.locator('.menu-item[data-menu="railway"]').click();
  await expect(item).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');

  // the Data panel with nothing selected shows the diagram's setting
  await inGraph(page, 'graph.clearSelection();');
  await page.locator('.right-panel-switch-btn[data-right-panel="data"]').click();
  const setting = page.locator('[data-testid="railway-diagram-settings"] input[data-setting="rdAutoSections"]');
  await expect(setting).not.toBeChecked();
  // another diagram keeps its own setting (on)
  await page.evaluate(async () => {
    const registry = await import('/src/services/service-registry.ts' as string);
    registry.ServiceRegistry.getTabManager().openNewTab();
  });
  await expect(setting).toBeChecked();
  await page.locator('.menu-item[data-menu="railway"]').click();
  await expect(item).toHaveAttribute('aria-checked', 'true');
});
