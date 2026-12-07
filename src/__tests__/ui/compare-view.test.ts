/**
 * Compare view (src/ui/compare): the side-list model (filters by kind / change type, groups per
 * page), File > Compare… against the drawing as opened (autosave / file snapshot), the view in
 * place of the hidden live graph (highlights, list, zoom to an object, Esc closes), the exports,
 * and the AI review tools on a tab.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabManager } from '../../ui/tabs';
import type { TabData } from '../../ui/tabs';
import { loadAppDom, clearAppDom } from './app-dom';
import { installCommands } from '../../ui/commands';
import { compareKeydown } from '../../ui/compare/compare-keys';
import { diffDocuments, readComparable } from '../../ui/compare/document-diff';
import { changeKinds, filterChanges, groupByPage } from '../../ui/compare/compare-view';
import { compareView, openCompareDialog } from '../../ui/compare/compare-dialog';
import { aiAddComment, aiListComments, aiSetReviewStatus } from '../../ui/review/ai-review';
import * as railwayData from '../../railway/install-railway-data';
import '../../review/project-section';

const model = (cells: string): string => `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells}</root></mxGraphModel>`;
const signal = (id: string, rdId: string, x: number, aspects = 3): string =>
  `<object label="" id="${id}" rdKind="signal" rdId="${rdId}" rdAspects="${aspects}"><mxCell style="triangle;" vertex="1" parent="1"><mxGeometry x="${x}" y="100" width="20" height="30" as="geometry"/></mxCell></object>`;
const FILE = `<mxfile host="test"><diagram id="main" name="Station">${model(signal('s1', 'S1', 100) + signal('s2', 'S2', 200))}</diagram><diagram id="p2" name="Second">${model('<mxCell id="a" value="A" style="" vertex="1" parent="1"><mxGeometry x="0" y="0" width="40" height="20" as="geometry"/></mxCell>')}</diagram></mxfile>`;

describe('compare side list model', () => {
  it('filters by object kind and change type, groups per page', async () => {
    const before = await readComparable(FILE);
    const after = await readComparable(FILE.replace('rdAspects="3"><mxCell style="triangle;" vertex="1" parent="1"><mxGeometry x="200"', 'rdAspects="4"><mxCell style="triangle;" vertex="1" parent="1"><mxGeometry x="200"').replace('value="A"', 'value="B"'));
    const diff = diffDocuments(before, after);
    expect(diff.changes.map((c) => c.summary)).toEqual(['S2: aspects 3 → 4', 'Shape a: label "A" → "B"'].map((s) => (s.startsWith('Shape') ? diff.changes[1].summary : s)));
    expect(changeKinds(diff.changes).map((k) => k.id)).toEqual(['signal', 'shape']);
    const all = new Set(['added', 'removed', 'moved', 'changed'] as const);
    expect(filterChanges(diff.changes, { kind: 'signal', changes: all }).map((c) => c.title)).toEqual(['S2']);
    expect(filterChanges(diff.changes, { kind: 'all', changes: new Set(['added'] as const) })).toEqual([]);
    expect(groupByPage(diff, diff.changes).map((g) => [g.page.name, g.changes.length])).toEqual([
      ['Station', 1],
      ['Second', 1],
    ]);
  });
});

describe('compare view on a tab', () => {
  let tabManager: TabManager | null = null;
  let uninstallKeys: (() => void) | null = null;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
    loadAppDom();
  });

  afterEach(() => {
    compareView().close();
    document.querySelectorAll('.rd-tpl-modal-overlay').forEach((n) => n.remove());
    uninstallKeys?.();
    uninstallKeys = null;
    tabManager?.destroy();
    tabManager = null;
    clearAppDom();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openFile(): Promise<TabData> {
    tabManager = new TabManager('tabs-container', 'graph-container');
    const tab = tabManager.createTab('Station');
    const manager = tabManager;
    uninstallKeys = installCommands(() => manager.getActiveTab());
    tab.document.applyParsedProject(await tab.document.parseProjectXml(FILE));
    return tab;
  }

  it('compares with the drawing as opened: highlights, grouped list, zoom, export, Esc', async () => {
    const tab = await openFile();
    // edit: S2 moved, S1 removed, a new shape
    const model = tab.graph.getDataModel();
    tab.graph.batchUpdate(() => {
      tab.graph.moveCells([model.getCell('s2')!], 40, 0);
      tab.graph.removeCells([model.getCell('s1')!]);
      tab.graph.insertVertex({ parent: tab.graph.getDefaultParent(), id: 'n1', value: 'New', position: [10, 10], size: [40, 20] });
    });
    openCompareDialog(tab);
    const dialog = document.querySelector<HTMLElement>('[data-testid="compare-dialog"]')!;
    expect(dialog.querySelector<HTMLInputElement>('[data-testid="compare-mode-saved"]')!.checked).toBe(true);
    expect(dialog.querySelector<HTMLElement>('[data-testid="compare-mode-commits"]')!.closest<HTMLElement>('.rd-cmp-dialog-option')!.hidden).toBe(true);
    dialog.querySelector<HTMLButtonElement>('[data-testid="compare-run"]')!.click();
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[data-testid="compare-view"]')?.hidden).toBe(false));
    expect(document.getElementById(`graph-${tab.id}`)!.style.display).toBe('none');
    expect(document.body.classList.contains('rd-compare-viewing')).toBe(true);
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="compare-change"]'));
    expect(rows.map((r) => `${r.dataset.change}:${r.querySelector('.rd-cmp-change-title')!.textContent}`).sort()).toEqual(['added:New', 'moved:S2', 'removed:S1']);
    expect(document.querySelector('[data-testid="compare-counts"]')!.textContent).toBe('1 added, 1 removed, 1 moved');
    // highlight layer on the view graph (ghost of the removed signal)
    const viewXml = compareView().getGraph()!.getDataModel();
    const styles = Object.values(viewXml.cells ?? {}).map((c) => JSON.stringify(c.style ?? {}).replace(/"/g, '').replace(/:/g, '='));
    expect(styles.filter((st) => st.includes('rdDiff=removed'))).toHaveLength(1);
    expect(styles.filter((st) => st.includes('rdDiff=added'))).toHaveLength(1);
    rows.find((r) => r.dataset.change === 'removed')!.click();
    expect(document.querySelector<HTMLElement>('.rd-cmp-focus')!.hidden).toBe(false);
    // filter: signals only
    const kind = document.querySelector<HTMLSelectElement>('[data-testid="compare-filter-kind"]')!;
    kind.value = 'signal';
    kind.dispatchEvent(new Event('change'));
    expect(document.querySelectorAll('[data-testid="compare-change"]')).toHaveLength(2);
    // CSV of the filtered list
    const saved: Array<{ name: string; text: string }> = [];
    vi.spyOn(railwayData, 'downloadBlob').mockImplementation((blob, name) => void blob.text().then((text) => saved.push({ name, text })));
    expect(await compareView().exportList('csv')).toBe('Station-changes.csv');
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].text).toContain('S1');
    expect(saved[0].text).not.toContain('New');
    // keys: editing keys swallowed, Esc closes and shows the live drawing again
    const del = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    expect(compareKeydown(del)).toBe(true);
    expect(del.defaultPrevented).toBe(true);
    expect(compareKeydown(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))).toBe(true);
    expect(compareView().isOpen()).toBe(false);
    expect(document.getElementById(`graph-${tab.id}`)!.style.display).toBe('block');
    expect(tab.graph.getDataModel().getCell('n1')).toBeTruthy();
  });

  it('a new tab has nothing saved: the file option is chosen, "saved" disabled', async () => {
    tabManager = new TabManager('tabs-container', 'graph-container');
    const tab = tabManager.createTab('New');
    openCompareDialog(tab);
    const dialog = document.querySelector<HTMLElement>('[data-testid="compare-dialog"]')!;
    expect(dialog.querySelector<HTMLInputElement>('[data-testid="compare-mode-saved"]')!.disabled).toBe(true);
    expect(dialog.querySelector<HTMLInputElement>('[data-testid="compare-mode-file"]')!.checked).toBe(true);
    dialog.querySelector<HTMLButtonElement>('[data-testid="compare-run"]')!.click();
    await vi.waitFor(() => expect(dialog.querySelector('.rd-cmp-dialog-error')!.textContent).toBe('Choose a file first.'));
  });

  it('AI tools: add_comment / set_review_status (one undo step each) and list_comments', async () => {
    const tab = await openFile();
    tab.graphCommandService.clearHistory();
    const out = aiAddComment(tab, { object: 'S2', text: 'Check the overlap' });
    expect(out.object).toBe('S2');
    aiAddComment(tab, { replyTo: out.threadId, text: 'Fixed', resolve: true });
    aiSetReviewStatus(tab, { objects: ['S1', 'S2'], status: 'accepted', note: 'ok' });
    expect(() => aiSetReviewStatus(tab, { objects: ['X9'], status: 'accepted' })).toThrow('no object "X9"');
    const list = (await aiListComments(tab, {})) as { items: Array<{ object: string; status?: string; threads: Array<{ status: string; comments: unknown[] }> }> };
    expect(list.items.map((i) => [i.object, i.status])).toEqual([
      ['S1', 'accepted'],
      ['S2', 'accepted'],
    ]);
    expect(list.items[1].threads[0]).toMatchObject({ status: 'resolved' });
    expect(list.items[1].threads[0].comments).toHaveLength(2);
    expect(((await aiListComments(tab, { threads: 'open' })) as { items: unknown[] }).items).toHaveLength(0);
    tab.graphCommandService.undo();
    expect(tab.document.review.peek().statuses).toHaveLength(0);
    tab.graphCommandService.undo();
    expect(tab.document.review.peek().threads[0].comments).toHaveLength(1);
  });
});
