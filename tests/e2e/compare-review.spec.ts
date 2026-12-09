/**
 * @file compare-review.spec.ts
 * @brief Version comparison and review end to end:
 *        - a station file opened (File > Open), edited (S2 aspects, S1 moved, TC2 removed, a new
 *          balise group) -> File > Compare… "with the last saved version" (the drawing as opened)
 *          -> compare view with highlights, the change list in railway wording, filters, zoom,
 *          Export ▾ CSV -> Esc back to the unchanged live drawing;
 *        - a comment on signal S2 (Ctrl/Cmd+Alt+M): marker at the top-left (problem badges are
 *          top-right), reply, resolve, the review survives a reload (autosave) and a .drawio save;
 *        - Edit > Set Review Status ▸ Accepted -> Review panel (status chip, filters) -> record CSV;
 *        - a fake remote file with stored versions: "last saved version" lists them, "between two
 *          GitLab commits" compares two of them.
 *        Any port (dev server).
 */
import { test, expect } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { clickMenuItem } from './menu-helpers';

const obj = (id: string, attrs: string, style: string, geo: string, edge = false): string =>
  `<object label="" id="${id}" ${attrs}><mxCell style="${style}" ${edge ? 'edge="1"' : 'vertex="1"'} parent="1">${geo}</mxCell></object>`;
const line = (x1: number, y1: number, x2: number, y2: number): string =>
  `<mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry>`;
const box = (x: number, y: number): string => `<mxGeometry x="${x}" y="${y}" width="20" height="20" as="geometry"/>`;
const TRACK = 'endArrow=none;html=1;strokeWidth=4;';
const SIGNAL = 'triangle;whiteSpace=wrap;html=1;fillColor=#000000;';
// rdAutoRoutes="0": no routes made by the edits (moving S1 would add S1 > S2), the counts stay the edits'
const STATION_MODEL = `<mxGraphModel><root><object label="" rdAutoRoutes="0" id="0"><mxCell/></object><mxCell id="1" parent="0"/>
${obj('tc1', 'rdKind="trackSection" rdId="TC1"', TRACK, line(40, 200, 340, 200), true)}
${obj('tc2', 'rdKind="trackSection" rdId="TC2"', TRACK, line(340, 200, 640, 200), true)}
${obj('s1', 'rdKind="signal" rdId="S1" rdAspects="3" rdDirection="nominal"', SIGNAL, box(60, 210))}
${obj('s2', 'rdKind="signal" rdId="S2" rdAspects="3" rdDirection="nominal"', SIGNAL, box(360, 210))}
</root></mxGraphModel>`;
const STATION_FILE = `<mxfile host="test"><diagram id="main" name="Station">${STATION_MODEL}</diagram></mxfile>`;

async function freshApp(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);
}

async function openFile(page: Page, name: string, text: string): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await clickMenuItem(page, 'file', 'open');
  await (await chooser).setFiles({ name, mimeType: 'application/xml', buffer: Buffer.from(text) });
  await expect.poll(() => inGraph<boolean>(page, `return !!graph.getDataModel().getCell('s2');`)).toBe(true);
}

/** Runs `body` with the active tab's graph and tab (dev server module graph). */
async function inGraph<T>(page: Page, body: string, arg?: unknown): Promise<T> {
  return page.evaluate(
    async ({ body, arg }) => {
      const registry = await import('/src/services/service-registry.ts' as string);
      const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
      return new Function('graph', 'tab', 'arg', body)(tab.graph, tab, arg);
    },
    { body, arg }
  ) as Promise<T>;
}

async function downloadText(download: Download): Promise<string> {
  const chunks = await (await download.createReadStream()).toArray();
  return Buffer.concat(chunks).toString('utf8');
}

const select = (rdId: string): string =>
  `const cell = Object.values(graph.getDataModel().cells).find((c) => c.value && c.value.nodeType === 1 && c.value.getAttribute('rdId') === '${rdId}'); graph.setSelectionCell(cell); return cell.id;`;

/** Edits the opened station: S2 4 aspects, S1 moved, TC2 removed, a new balise group BG9. */
async function editStation(page: Page): Promise<void> {
  await inGraph(
    page,
    `const m = graph.getDataModel();
     const s2 = m.getCell('s2'); const v = s2.value.cloneNode(true); v.setAttribute('rdAspects', '4');
     graph.batchUpdate(() => {
       m.setValue(s2, v);
       graph.moveCells([m.getCell('s1')], 40, 0);
       graph.removeCells([m.getCell('tc2')]);
       const doc = document.implementation.createDocument(null, 'object', null);
       const bg = doc.documentElement; bg.setAttribute('label', ''); bg.setAttribute('rdKind', 'baliseGroup'); bg.setAttribute('rdId', 'BG9');
       graph.insertVertex({ parent: graph.getDefaultParent(), id: 'bg9', value: bg, position: [200, 190], size: [20, 20], style: { rounded: 1 } });
     });`
  );
}

async function openComparison(page: Page): Promise<void> {
  await clickMenuItem(page, 'file', 'compare');
  const dialog = page.getByTestId('compare-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('compare-mode-saved')).toBeChecked();
  await dialog.getByTestId('compare-run').click();
  await expect(page.getByTestId('compare-view')).toBeVisible();
}

test.describe('compare and review', () => {
  test('compare with the opened version: highlights, change list, filters, CSV, Esc', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    await freshApp(page);
    await openFile(page, 'Station.drawio', STATION_FILE);
    await editStation(page);
    await openComparison(page);

    const view = page.getByTestId('compare-view');
    await expect(page.getByTestId('compare-counts')).toHaveText('1 added, 1 removed, 1 moved, 1 changed');
    await expect(page.locator('body')).toHaveClass(/rd-compare-viewing/);
    const rows = page.getByTestId('compare-change');
    await expect(rows).toHaveCount(4);
    const texts = await rows.evaluateAll((els) => els.map((e) => e.textContent ?? ''));
    expect(texts.join('\n')).toContain('S2');
    expect(texts.join('\n')).toContain('aspects 3 → 4');
    expect(texts.join('\n')).toContain('TC2');
    expect(texts.join('\n')).toContain('BG9');
    // highlight cells on the view graph: one per change
    const kinds = await page.evaluate(async () => {
      const m = await import('/src/ui/compare/compare-dialog.ts' as string);
      const cells = Object.values(m.compareView().getGraph().getDataModel().cells) as Array<{ style: Record<string, unknown> }>;
      return cells.map((c) => String(c.style?.rdDiff ?? '')).filter(Boolean).sort();
    });
    expect(kinds).toEqual(['added', 'changed', 'moved', 'removed']);
    // zoom to the removed section, filter the signals
    await rows.filter({ hasText: 'TC2' }).click();
    await expect(view.locator('.rd-cmp-focus')).toBeVisible();
    await view.getByTestId('compare-filter-kind').selectOption('signal');
    await expect(rows).toHaveCount(2);
    await view.getByTestId('compare-filter-kind').selectOption('all');
    // CSV of the change list
    await view.getByTestId('compare-export').click();
    const [download] = await Promise.all([page.waitForEvent('download'), view.locator('.rd-cmp-export-item[data-format="csv"]').click()]);
    expect(download.suggestedFilename()).toBe('Station-changes.csv');
    const csv = await downloadText(download);
    expect(csv).toContain('No.,Page,Object,Kind,Change,Details');
    expect(csv).toMatch(/S2,Signal,Changed,.*aspects 3 → 4/);
    expect(csv).toContain('TC2,Track section,Removed');
    // Esc: the live drawing again, unchanged by the view
    await page.keyboard.press('Escape');
    await expect(view).toBeHidden();
    await expect(page.locator('body')).not.toHaveClass(/rd-compare-viewing/);
    expect(await inGraph<boolean>(page, `return !!graph.getDataModel().getCell('bg9') && !graph.getDataModel().getCell('tc2');`)).toBe(true);
    expect(errors).toEqual([]);
  });

  test('comment on a signal: marker top-left, reply, resolve, persists; review status -> panel -> CSV', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    await freshApp(page);
    await openFile(page, 'Station.drawio', STATION_FILE);
    const cellId = await inGraph<string>(page, select('S2'));
    await page.locator('#graph-container').hover();
    await page.keyboard.press('ControlOrMeta+Alt+KeyM');
    const pop = page.getByTestId('review-popover');
    await expect(pop).toBeVisible();
    await expect(pop.locator('.rd-review-pop-title')).toHaveText('S2');
    await pop.getByTestId('review-new-text').fill('Is **4 aspects** right here?');
    await pop.getByTestId('review-post').click();
    await expect(pop.getByTestId('review-thread')).toHaveCount(1);
    await expect(pop.locator('[data-testid="review-thread"] strong')).toHaveText('4 aspects');
    const marker = page.locator(`[data-testid="review-marker"][data-cell-id="${cellId}"]`);
    await expect(marker).toHaveText('1');
    // top-left of the signal, outside it
    const cellBox = await inGraph<{ x: number; y: number }>(
      page,
      `const s = graph.view.getState(graph.getDataModel().getCell(arg)); const r = graph.container.getBoundingClientRect();
       return { x: r.left + s.x - graph.container.scrollLeft, y: r.top + s.y - graph.container.scrollTop };`,
      cellId
    );
    const mb = (await marker.boundingBox())!;
    expect(mb.x + mb.width).toBeLessThanOrEqual(cellBox.x + 1);
    expect(mb.y + mb.height).toBeLessThanOrEqual(cellBox.y + 1);
    // reply and resolve
    await pop.getByTestId('review-reply-text').fill('Yes, see SRS-12.');
    await pop.getByTestId('review-reply').click();
    await expect(pop.locator('.rd-review-comment')).toHaveCount(2);
    await pop.getByTestId('review-resolve').click();
    await expect(pop.getByTestId('review-reopen')).toBeVisible();
    await expect(marker).toHaveText('✓');
    await page.keyboard.press('Escape');
    await expect(pop).toHaveCount(0);

    // review status from the Edit menu
    await inGraph(page, select('S2'));
    await clickMenuItem(page, 'edit', 'reviewStatus:accepted');
    await expect(page.locator('.notification', { hasText: 'Review status Accepted: S2' })).toBeVisible();

    // reload: the autosave keeps the review (rdReview of the tab)
    await page.reload();
    await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);
    await expect(page.locator(`[data-testid="review-marker"][data-cell-id="${cellId}"]`)).toHaveText('✓');

    // Review panel: the item with its status; filters; record CSV
    await page.locator('.right-panel-switch-btn[data-right-panel="review"]').click();
    const panel = page.getByTestId('review-panel');
    const item = panel.getByTestId('review-item').filter({ hasText: 'S2' });
    await expect(item).toHaveCount(1);
    await expect(item.getByTestId('review-item-status')).toHaveText('Accepted');
    await expect(item.getByTestId('review-item-threads')).toHaveText('1 resolved');
    await panel.getByTestId('review-filter-threads').selectOption('open');
    await expect(panel.getByTestId('review-item')).toHaveCount(0);
    await panel.getByTestId('review-filter-threads').selectOption('all');
    await panel.getByTestId('review-export').click();
    const [download] = await Promise.all([page.waitForEvent('download'), panel.locator('.rd-review-export-item[data-format="csv"]').click()]);
    expect(download.suggestedFilename()).toBe('Station-review.csv');
    const csv = await downloadText(download);
    expect(csv).toContain('Status,,Accepted,Anonymous');
    expect(csv).toContain('Is **4 aspects** right here?');
    expect(csv).toContain('Resolved by Anonymous');
    // jump from the panel opens the thread
    await item.getByTestId('review-item-jump').click();
    await expect(page.getByTestId('review-popover')).toBeVisible();
    await page.keyboard.press('Escape');

    // .drawio download keeps the review on the main page's <diagram>
    const [file] = await Promise.all([page.waitForEvent('download'), clickMenuItem(page, 'file', 'export')]);
    const xml = await downloadText(file);
    expect(xml).toMatch(/<diagram [^>]*rdReview="/);
    expect(errors).toEqual([]);
  });

  test('remote file: the stored versions and two commits', async ({ page }) => {
    const v = (label: string): string => STATION_FILE.replace('rdId="S2" rdAspects="3"', `rdId="S2" rdAspects="${label}"`);
    await page.goto('/');
    await page.evaluate(
      ({ files }) => {
        localStorage.clear();
        sessionStorage.clear();
        localStorage.setItem('rd.fakeRemote', '1');
        localStorage.setItem('rd.fakeRemote.files', JSON.stringify(files));
        sessionStorage.setItem('rd.fakeRemote.account', '1');
      },
      { files: { 'Station.drawio': { xml: v('5'), version: 'v3', history: [{ version: 'v1', xml: v('2') }, { version: 'v2', xml: v('3') }] } } }
    );
    await page.goto('/');
    await expect(page.locator('#file-menu-remote-items [data-provider="fake-remote"][data-remote-action="open"]')).toHaveCount(1);
    await page.locator('.menu-item[data-menu="file"]').click();
    await page.locator('#file-menu-remote-items .menu-dropdown-item[data-provider="fake-remote"][data-remote-action="open"]').click();
    const open = page.locator('[data-testid="remote-open-dialog"]');
    await open.locator('.rd-share-entry', { hasText: 'Test repo' }).click();
    await open.locator('.rd-share-entry[data-kind="file"]', { hasText: 'Station.drawio' }).click();
    await open.locator('[data-testid="remote-open-confirm"]').click();
    await expect(page.locator('#tabs-container .tab-button.active .tab-label')).toHaveText('Station');

    await clickMenuItem(page, 'file', 'compare');
    const dialog = page.getByTestId('compare-dialog');
    await expect(dialog.getByTestId('compare-version').locator('option')).toHaveCount(3);
    await expect(dialog.getByTestId('compare-version')).toHaveValue('v3');
    await dialog.getByTestId('compare-mode-commits').check();
    await dialog.getByTestId('compare-commit-older').selectOption('v1');
    await dialog.getByTestId('compare-commit-newer').selectOption('v3');
    await dialog.getByTestId('compare-run').click();
    await expect(page.getByTestId('compare-view')).toBeVisible();
    await expect(page.getByTestId('compare-title')).toContainText('v1');
    await expect(page.getByTestId('compare-change')).toHaveCount(1);
    await expect(page.getByTestId('compare-change')).toContainText('aspects 2 → 5');
    await page.getByTestId('compare-close').click();
    await expect(page.getByTestId('compare-view')).toBeHidden();
  });
});
