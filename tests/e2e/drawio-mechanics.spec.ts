/**
 * @file drawio-mechanics.spec.ts
 * @brief The canvas mouse / keyboard mechanics match draw.io (docs/architecture/interaction.md),
 *        with real input (page.mouse / keyboard): a plain drag on the background draws the rubber
 *        band (Shift / Ctrl/Cmd+drag adds, Alt+drag starts it over a shape); a right-drag pans (also
 *        over a shape) and a right click opens the context menu; Space+drag pans; Alt+wheel and
 *        Ctrl/Cmd+wheel zoom, a wheel scrolls; Shift / Ctrl/Cmd+click toggles; group first, then its
 *        child; Ctrl/Cmd+drag clones; Enter / F2 edit the label (Space does not); arrows move (1 px,
 *        Shift: grid), Ctrl/Cmd+arrows resize (1 px, Shift: grid); Ctrl/Cmd+Enter duplicates;
 *        Ctrl/Cmd+Shift+U ungroups, Ctrl/Cmd+Shift+G toggles the grid, Ctrl/Cmd+Shift+H fits.
 *
 * Reads the graph through the dev server's module graph (like canvas-scroll.spec.ts). Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const MODEL_XML = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="A" value="Alpha" style="rounded=0;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="100" y="100" width="120" height="60" as="geometry"/></mxCell>
<mxCell id="B" value="Bravo" style="rounded=0;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="320" y="100" width="120" height="60" as="geometry"/></mxCell>
<mxCell id="C" value="Charlie" style="rounded=0;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="100" y="260" width="120" height="60" as="geometry"/></mxCell>
</root></mxGraphModel>`;

async function freshApp(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);
}

/** Runs `body` (function body text) with `tab` = the active tab, `graph` and `arg`. */
async function inTab<T>(page: Page, body: string, arg?: unknown): Promise<T> {
  return page.evaluate(async ({ body, arg }) => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
    return new Function('tab', 'graph', 'arg', body)(tab, tab.graph, arg);
  }, { body, arg }) as Promise<T>;
}

async function load(page: Page): Promise<void> {
  await freshApp(page);
  await inTab(page, 'tab.document.load(arg); graph.clearSelection(); graph.zoomTo(1);', MODEL_XML);
}

const selected = (page: Page) => inTab<string[]>(page, 'return graph.getSelectionCells().map((c) => c.id).sort();');
const vertexCount = (page: Page) => inTab<number>(page, 'return graph.getChildVertices(graph.getDefaultParent()).length;');
const geo = (page: Page, id: string) => inTab<number[]>(page, 'const g = graph.getDataModel().getCell(arg).getGeometry(); return [g.x, g.y, g.width, g.height];', id);
const scroll = (page: Page) => inTab<number[]>(page, 'return [graph.container.scrollLeft, graph.container.scrollTop];');

/** Page point of graph (model) point (x, y). */
function pagePt(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return inTab(page, `const c = graph.container, r = c.getBoundingClientRect(), s = graph.view.scale, t = graph.view.translate;
    return { x: r.left + c.clientLeft + (arg.x + t.x) * s - c.scrollLeft, y: r.top + c.clientTop + (arg.y + t.y) * s - c.scrollTop };`, { x, y });
}

async function dragPts(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, button: 'left' | 'right' | 'middle' = 'left'): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up({ button });
}

async function clickCell(page: Page, id: string, modifiers: Array<'Shift' | 'ControlOrMeta' | 'Alt'> = []): Promise<void> {
  // the state's centre (a grouped cell's geometry is relative to its group)
  const p = await inTab<{ x: number; y: number }>(page, `const s = graph.view.getState(graph.getDataModel().getCell(arg)), c = graph.container, r = c.getBoundingClientRect();
    return { x: r.left + c.clientLeft + s.getCenterX() - c.scrollLeft, y: r.top + c.clientTop + s.getCenterY() - c.scrollTop };`, id);
  await page.mouse.move(p.x, p.y);
  for (const m of modifiers) await page.keyboard.down(m);
  await page.mouse.down();
  await page.mouse.up();
  for (const m of modifiers) await page.keyboard.up(m);
}

test.describe('draw.io mouse mechanics', () => {
  test('rubber band, right-drag pan, context menu, Space pan, wheel zoom', async ({ page }) => {
    await load(page);
    const menu = page.locator('#context-menu:visible');
    // plain drag on the background: rubber band around A and B (C stays out), nothing scrolls
    const s0 = await scroll(page);
    await dragPts(page, await pagePt(page, 80, 80), await pagePt(page, 460, 180));
    expect(await selected(page)).toEqual(['A', 'B']);
    expect(await scroll(page)).toEqual(s0);
    // Shift+drag adds C; a click on the background clears
    await page.keyboard.down('Shift');
    await dragPts(page, await pagePt(page, 80, 240), await pagePt(page, 240, 340));
    await page.keyboard.up('Shift');
    expect(await selected(page)).toEqual(['A', 'B', 'C']);
    const empty = await pagePt(page, 600, 400);
    await page.mouse.click(empty.x, empty.y);
    expect(await selected(page)).toEqual([]);
    // Alt+drag starting on a shape draws the rubber band (the shape does not move)
    const a0 = await geo(page, 'A');
    const onA = await pagePt(page, 200, 150);
    await page.mouse.move(onA.x, onA.y);
    await page.keyboard.down('Alt');
    await page.mouse.down();
    await page.mouse.move(onA.x + 120, onA.y + 100, { steps: 4 });
    expect(await page.locator('.mxRubberband:visible').count()).toBe(1);
    await page.mouse.move(onA.x + 260, onA.y + 200, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    expect(await geo(page, 'A')).toEqual(a0);
    await inTab(page, "graph.setSelectionCell(graph.getDataModel().getCell('B'));");

    // right-drag pans (no selection change, no menu); a right click opens the menu
    await dragPts(page, empty, { x: empty.x - 100, y: empty.y - 50 }, 'right');
    const s1 = await scroll(page);
    expect(Math.abs(s1[0] - (s0[0] + 100))).toBeLessThanOrEqual(2);
    expect(Math.abs(s1[1] - (s0[1] + 50))).toBeLessThanOrEqual(2);
    expect(await selected(page)).toEqual(['B']);
    await expect(menu).toHaveCount(0);
    await page.mouse.click(empty.x, empty.y, { button: 'right' });
    await expect(menu).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    // Space+drag pans, also over a shape (which neither moves nor gets selected)
    await inTab(page, 'graph.clearSelection();');
    const c = await pagePt(page, 160, 290);
    await page.keyboard.down('Space');
    await dragPts(page, c, { x: c.x + 60, y: c.y + 30 });
    await page.keyboard.up('Space');
    const s2 = await scroll(page);
    expect(Math.abs(s2[0] - (s1[0] - 60))).toBeLessThanOrEqual(2);
    expect(await selected(page)).toEqual([]);
    expect(await geo(page, 'C')).toEqual([100, 260, 120, 60]);

    // Alt+wheel and Ctrl/Cmd+wheel zoom; a plain wheel scrolls
    await page.mouse.move(empty.x, empty.y);
    await page.keyboard.down('Alt');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Alt');
    await expect.poll(() => inTab<number>(page, 'return graph.view.scale;')).toBeGreaterThan(1);
    const z1 = await inTab<number>(page, 'return graph.view.scale;');
    await page.keyboard.down('ControlOrMeta');
    await page.mouse.wheel(0, 100);
    await page.keyboard.up('ControlOrMeta');
    await expect.poll(() => inTab<number>(page, 'return graph.view.scale;')).toBeLessThan(z1);
    const sy = (await scroll(page))[1];
    await page.mouse.wheel(0, 120);
    await expect.poll(async () => (await scroll(page))[1]).toBeGreaterThan(sy);
  });

  test('click toggles, group then child, Ctrl/Cmd+drag clones', async ({ page }) => {
    await load(page);
    await clickCell(page, 'A');
    await clickCell(page, 'B', ['Shift']);
    expect(await selected(page)).toEqual(['A', 'B']);
    await clickCell(page, 'A', ['ControlOrMeta']);
    expect(await selected(page)).toEqual(['B']);
    // group A and B (Ctrl/Cmd+G): the first click selects the group, the second the child
    await clickCell(page, 'A', ['Shift']);
    await page.keyboard.press('ControlOrMeta+g');
    const group = await inTab<string>(page, "return graph.getDataModel().getCell('A').getParent().id;");
    expect(group).not.toBe('1');
    await inTab(page, 'graph.clearSelection();');
    await clickCell(page, 'A');
    expect(await selected(page)).toEqual([group]);
    await clickCell(page, 'A');
    expect(await selected(page)).toEqual(['A']);
    // Ctrl/Cmd+Shift+U ungroups
    await inTab(page, 'graph.setSelectionCell(graph.getDataModel().getCell(arg));', group);
    await page.keyboard.press('ControlOrMeta+Shift+U');
    expect(await inTab<string>(page, "return graph.getDataModel().getCell('A').getParent().id;")).toBe('1');
    // Ctrl/Cmd+drag on C clones it; C stays
    await inTab(page, 'graph.clearSelection();');
    const n = await vertexCount(page);
    const c = await geo(page, 'C');
    const from = await pagePt(page, c[0] + 60, c[1] + 30);
    await page.keyboard.down('ControlOrMeta');
    await dragPts(page, from, { x: from.x + 200, y: from.y });
    await page.keyboard.up('ControlOrMeta');
    expect(await vertexCount(page)).toBe(n + 1);
    expect(await geo(page, 'C')).toEqual(c);
  });
});

test.describe('draw.io keyboard mechanics', () => {
  test('Enter / F2 edit (not Space), arrows move, Ctrl/Cmd+arrows resize, Ctrl/Cmd+Enter duplicates, grid and fit keys', async ({ page }) => {
    await load(page);
    const editing = () => inTab<boolean>(page, 'return tab.textEditorController.isEditing() || graph.isEditing();');
    await clickCell(page, 'A');
    // Space: pan mode, no label editor
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    expect(await editing()).toBe(false);
    await page.keyboard.press('F2');
    await expect.poll(editing).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(editing).toBe(false);
    await page.keyboard.press('Enter');
    await expect.poll(editing).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(editing).toBe(false);
    expect(await selected(page)).toEqual(['A']);

    // arrows move (1 px; Shift: the grid size), Ctrl/Cmd+arrows resize (1 px; Shift: the grid size)
    const grid = await inTab<number>(page, 'return graph.getGridSize();');
    await page.keyboard.press('ArrowRight');
    expect(await geo(page, 'A')).toEqual([101, 100, 120, 60]);
    await page.keyboard.press('Shift+ArrowDown');
    expect(await geo(page, 'A')).toEqual([101, 100 + grid, 120, 60]);
    await page.keyboard.press('ControlOrMeta+ArrowRight');
    expect(await geo(page, 'A')).toEqual([101, 100 + grid, 121, 60]);
    await page.keyboard.press('ControlOrMeta+Shift+ArrowUp');
    expect(await geo(page, 'A')).toEqual([101, 100 + grid, 121, 60 - grid]);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await geo(page, 'A')).toEqual([101, 100 + grid, 121, 60]);

    // Ctrl/Cmd+Enter duplicates
    const n = await vertexCount(page);
    await page.keyboard.press('ControlOrMeta+Enter');
    expect(await vertexCount(page)).toBe(n + 1);

    // Ctrl/Cmd+Shift+G toggles the grid; Ctrl/Cmd+Shift+H fits the drawing in the window
    const g0 = await inTab<boolean>(page, 'return graph.gridEnabled;');
    await page.keyboard.press('ControlOrMeta+Shift+G');
    expect(await inTab<boolean>(page, 'return graph.gridEnabled;')).toBe(!g0);
    await page.keyboard.press('ControlOrMeta+Shift+G');
    expect(await inTab<boolean>(page, 'return graph.gridEnabled;')).toBe(g0);
    await page.keyboard.press('ControlOrMeta+Shift+H');
    await expect.poll(() => inTab<number>(page, 'return graph.view.scale;')).not.toBe(1);
  });
});
