/**
 * @file smart-suggestions.spec.ts
 * @brief Smart suggestions (src/ui/smart-suggestions*.ts, src/railway/suggestions) with real mouse
 *        input: resting on a signal shows the bar below it (outside the hover arrows); "Next signal"
 *        adds S2 ahead (nominal, km filled, selected; one undo step); resting on the track below the
 *        line offers a balise group at that km; on a balise group a train before it; on a train the
 *        MA curve (group with rdMaCurve); a suggestion previews a ghost; keyboard (focus, ←/→, Enter);
 *        Esc hides; View > Smart Suggestions off (persisted) shows none. Screenshots of every bar and
 *        result in light and dark go to test-results/smart-suggestions/ (SUG_SHOTS overrides). Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clickMenuItem } from './menu-helpers';

const SHOT_DIR = process.env.SUG_SHOTS || 'test-results/smart-suggestions';

async function inGraph<T>(page: Page, body: string, arg?: unknown): Promise<T> {
  return page.evaluate(async ({ body, arg }) => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
    return new Function('graph', 'tab', 'arg', body)(tab.graph, tab, arg);
  }, { body, arg }) as Promise<T>;
}

const obj = (id: string, attrs: string, style: string, geo: string, edge = false): string =>
  `<object label="" id="${id}" ${attrs}><mxCell style="${style}" ${edge ? 'edge="1"' : 'vertex="1"'} parent="1">${geo}</mxCell></object>`;
const line = (x1: number, y1: number, x2: number, y2: number): string =>
  `<mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry>`;
const box = (x: number, y: number, w: number, h: number): string => `<mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/>`;
const TRACK = 'edgeStyle=none;startArrow=none;endArrow=none;strokeColor=light-dark(#e00000, #5f5f5f);html=1;rounded=0;strokeWidth=6;';
const SIGNAL = 'triangle;whiteSpace=wrap;html=1;fillColor=#000000;';

/**
 *  TR1>   BG1   S1>                                       T1 y = 200, x 60..1060, km 0.000 - 1.000
 *  [==]   [::]  |
 *  ================================================
 */
const LAYOUT = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
${obj('t1', 'rdKind="track" rdId="T1" rdKmStart="0" rdKmEnd="1"', TRACK, line(60, 200, 1060, 200), true)}
${obj('s1', 'rdKind="signal" rdId="S1" rdSignalType="main" rdDirection="nominal" rdTrackId="T1"', SIGNAL, box(350, 204, 20, 20))}
${obj('bg1', 'rdKind="baliseGroup" rdId="BG1" rdDirection="nominal" rdTrackId="T1"', 'rounded=1;whiteSpace=wrap;html=1;fillColor=none;dashed=1;strokeColor=#404040;', box(250, 188, 40, 24))}
${obj('tr1', 'rdKind="train" rdId="TR1" rdEtcsLevel="2"', 'shape=ertms-train;whiteSpace=wrap;html=1;fillColor=#f5f5f5;strokeColor=#404040;', box(90, 168, 50, 20))}
</root></mxGraphModel>`;

async function openApp(page: Page, theme: 'light' | 'dark' = 'light', suggestions = true): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.evaluate(({ theme, suggestions }) => {
    localStorage.clear();
    localStorage.setItem('rd.theme', theme);
    if (!suggestions) localStorage.setItem('rd.smartSuggestions', '0');
  }, { theme, suggestions });
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1, { timeout: 30_000 });
  await inGraph(page, 'tab.document.load(arg); tab.graphCommandService.clearHistory(); graph.clearSelection();', LAYOUT);
}

/** Page coordinates of a model point (graph units). */
async function screenPoint(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return inGraph(page, `
    const r = graph.container.getBoundingClientRect();
    const s = graph.view.scale; const t = graph.view.translate;
    return { x: r.left + (arg.x + t.x) * s - graph.container.scrollLeft, y: r.top + (arg.y + t.y) * s - graph.container.scrollTop };`, { x, y });
}

async function cellCentre(page: Page, rdId: string): Promise<{ x: number; y: number }> {
  const c = await inGraph<{ x: number; y: number }>(page, `
    const cell = Object.values(graph.getDataModel().cells).find((c) => c.value && c.value.nodeType === 1 && c.value.getAttribute('rdId') === arg && c.value.getAttribute('rdKind'));
    const st = graph.view.getState(cell);
    const s = graph.view.scale; const t = graph.view.translate;
    return { x: st.getCenterX() / s - t.x, y: st.getCenterY() / s - t.y };`, rdId);
  return screenPoint(page, c.x, c.y);
}

/** Rests the pointer at a page point (two moves: the watcher needs a move over the cell). */
async function rest(page: Page, p: { x: number; y: number }): Promise<void> {
  await page.mouse.move(p.x - 30, p.y - 60);
  await page.mouse.move(p.x - 2, p.y - 1, { steps: 4 });
  await page.mouse.move(p.x, p.y, { steps: 2 });
}

const bar = (page: Page) => page.getByTestId('smart-suggestions');

interface Obj { id: string; kind: string; dir: string; km: string; x: number; y: number }
const objects = (page: Page): Promise<Obj[]> => inGraph(page, `
  return Object.values(graph.getDataModel().cells).filter((c) => c.value && c.value.nodeType === 1 && c.value.getAttribute('rdKind')).map((c) => {
    const g = c.getGeometry();
    return { id: c.value.getAttribute('rdId') || '', kind: c.value.getAttribute('rdKind'), dir: c.value.getAttribute('rdDirection') || '', km: c.value.getAttribute('rdKm') || '', x: g ? g.x + g.width / 2 : 0, y: g ? g.y + g.height / 2 : 0 };
  });`);

const selectedIds = (page: Page): Promise<string[]> => inGraph(page, 'return graph.getSelectionCells().map((c) => (c.value && c.value.getAttribute ? c.value.getAttribute("rdId") || c.value.getAttribute("rdMaCurve") || "" : ""));');

async function shot(page: Page, name: string): Promise<void> {
  await page.locator('#graph-container').screenshot({ path: `${SHOT_DIR}/${name}.png` });
}

test.describe('smart suggestions', () => {
  test('signal: bar below it, ghost preview, Next signal ahead with id / direction / km, one undo step', async ({ page }) => {
    await openApp(page);
    await rest(page, await cellCentre(page, 'S1'));
    await expect(bar(page)).toBeVisible();
    await expect(bar(page)).toHaveAttribute('aria-label', /signal S1/);
    const rules = await bar(page).locator('.rd-suggest-btn').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rule));
    expect(rules).toEqual(expect.arrayContaining(['next-signal', 'marker-board', 'tc-joint-at-signal']));
    // below the signal, outside its south hover arrow
    const sig = await cellCentre(page, 'S1');
    const barBox = (await bar(page).boundingBox())!;
    expect(barBox.y).toBeGreaterThan(sig.y + 10 + 26);
    const next = bar(page).locator('[data-rule="next-signal"]');
    await next.hover();
    await expect(page.locator('.rd-suggest-ghosts .rd-suggest-ghost')).toHaveCount(1);
    await shot(page, 'signal-bar');
    await next.click();
    await expect(bar(page)).toHaveCount(0);
    const s2 = (await objects(page)).find((o) => o.id === 'S2')!;
    expect(s2).toMatchObject({ kind: 'signal', dir: 'nominal' });
    expect(s2.x).toBeGreaterThan(360 + 150);
    expect(s2.y).toBeGreaterThan(200);
    expect(Number(s2.km)).toBeGreaterThan(0.4);
    expect(await selectedIds(page)).toEqual(['S2']);
    await shot(page, 'signal-result');
    await inGraph(page, 'tab.graphCommandService.undo();');
    expect((await objects(page)).some((o) => o.id === 'S2')).toBe(false);
  });

  test('track: balise group at the hovered km (below = nominal); balise group: train before it', async ({ page }) => {
    await openApp(page);
    await rest(page, await screenPoint(page, 700, 202));
    await expect(bar(page)).toBeVisible();
    await expect(bar(page)).toHaveAttribute('aria-label', /track T1 at km 0\+64\d/);
    await shot(page, 'track-bar');
    await bar(page).locator('[data-rule="track-balise-group"]').click();
    const bg = (await objects(page)).find((o) => o.kind === 'baliseGroup' && o.id !== 'BG1')!;
    expect(bg.dir).toBe('nominal');
    expect(Number(bg.km)).toBeCloseTo(0.64, 1);
    expect((await objects(page)).filter((o) => o.kind === 'balise' && o.id.startsWith(`${bg.id}-`))).toHaveLength(2);
    await shot(page, 'track-result');

    await page.mouse.move(10, 10);
    await rest(page, await cellCentre(page, 'BG1'));
    await expect(bar(page)).toBeVisible();
    await shot(page, 'balise-bar');
    await bar(page).locator('[data-rule="train-before-bg"]').click();
    const trains = (await objects(page)).filter((o) => o.kind === 'train');
    const added = trains.find((o) => o.id !== 'TR1')!;
    expect(added.dir).toBe('nominal');
    expect(added.x).toBeLessThan(270);
    expect(added.y).toBeLessThan(200);
    await shot(page, 'balise-result');
  });

  test('train: MA curve drawn to the EoA; keyboard; Esc hides', async ({ page }) => {
    await openApp(page);
    await rest(page, await cellCentre(page, 'TR1'));
    await expect(bar(page)).toBeVisible();
    await shot(page, 'train-bar');
    // keyboard: focus the first suggestion, move with the arrows, Enter applies
    const buttons = bar(page).locator('.rd-suggest-btn');
    await buttons.first().focus();
    expect(await buttons.first().getAttribute('data-rule')).toBe('ma-curve');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await expect(buttons.first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(bar(page)).toHaveCount(0);
    const ma = await inGraph<{ eoa: string; children: number }>(page, `
      const g = Object.values(graph.getDataModel().cells).find((c) => c.value && c.value.getAttribute && c.value.getAttribute('rdMaCurve') === 'TR1');
      return g ? { eoa: g.value.getAttribute('rdEoa'), children: g.getChildCount() } : { eoa: '', children: 0 };`);
    expect(ma.eoa).toBe('S1');
    expect(ma.children).toBeGreaterThanOrEqual(4);
    await shot(page, 'train-result');

    // Esc hides the bar
    await page.mouse.move(10, 10);
    await rest(page, await cellCentre(page, 'S1'));
    await expect(bar(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(bar(page)).toHaveCount(0);
  });

  test('View > Smart Suggestions off (persisted): no bar', async ({ page }) => {
    await openApp(page);
    await clickMenuItem(page, 'view', 'toggleSmartSuggestions');
    expect(await page.evaluate(() => localStorage.getItem('rd.smartSuggestions'))).toBe('0');
    await expect(page.locator('[data-action="toggleSmartSuggestions"]')).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await rest(page, await cellCentre(page, 'S1'));
    await page.waitForTimeout(900);
    await expect(bar(page)).toHaveCount(0);
    await page.reload();
    await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator('[data-action="toggleSmartSuggestions"]')).toHaveAttribute('aria-checked', 'false');
  });

  test('dark theme: bars for every kind (screenshots)', async ({ page }) => {
    await openApp(page, 'dark');
    for (const [id, name] of [['S1', 'signal'], ['BG1', 'balise'], ['TR1', 'train']] as const) {
      await page.mouse.move(10, 10);
      await rest(page, await cellCentre(page, id));
      await expect(bar(page)).toBeVisible();
      await bar(page).locator('.rd-suggest-btn').first().hover();
      await shot(page, `dark-${name}-bar`);
    }
    await page.mouse.move(10, 10);
    await rest(page, await screenPoint(page, 700, 198));
    await expect(bar(page)).toBeVisible();
    await expect(bar(page)).toHaveAttribute('aria-label', /track T1/);
    await shot(page, 'dark-track-bar-above');
    await bar(page).locator('[data-rule="track-signal"]').click();
    const added = (await objects(page)).find((o) => o.kind === 'signal' && o.id !== 'S1')!;
    // above the line = reverse, drawn above a left-to-right track
    expect(added.dir).toBe('reverse');
    expect(added.y).toBeLessThan(200);
    await shot(page, 'dark-track-result');
  });
});
