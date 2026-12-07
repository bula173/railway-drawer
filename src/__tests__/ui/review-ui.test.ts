/**
 * Comments & approvals UI (src/ui/review): Add Comment (Ctrl/Cmd+Alt+M, no clash) opens the thread
 * popover, a comment adds a thread and a marker at the object's top-left (one undo step), reply /
 * resolve / reopen, Set Review Status ▸ on the selection (one undo step), the Review panel list
 * and filters, View > Show Comments, and the saved .drawio round trip.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cell } from '@maxgraph/core';
import { TabManager } from '../../ui/tabs';
import type { TabData } from '../../ui/tabs';
import { loadAppDom, clearAppDom } from './app-dom';
import { commandRegistry, installCommands, registerAppCommands } from '../../ui/commands';
import { formatShortcut, shortcutSpecFor } from '../../ui/shortcut-keys';
import { installReview, setReviewMarkersOn } from '../../ui/review/install-review';
import { markerPosition } from '../../ui/review/review-ui';
import { buildDataValue } from '../../railway/object-data';
import '../../review/project-section';
import { emit } from '../../core/event-bus';

describe('review shortcuts', () => {
  it('Add Comment is Ctrl/Cmd+Alt+M and clashes with no other binding', () => {
    registerAppCommands();
    const key = (s: { mod?: boolean; shift?: boolean; alt?: boolean; key: string }): string => `${!!s.mod}|${!!s.shift}|${!!s.alt}|${s.key.toUpperCase()}`;
    const spec = shortcutSpecFor('addComment')!;
    expect(formatShortcut(spec, false)).toBe('Ctrl+Alt+M');
    const others = commandRegistry
      .list()
      .filter((c) => c.id !== 'addComment')
      .flatMap((c) => [...(c.shortcut ? [c.shortcut] : []), ...Object.values(c.memberShortcuts ?? {})]);
    expect(others.map(key)).not.toContain(key(spec));
  });

  it('markers sit diagonally outside the top-left corner (problem badges: top-right)', () => {
    expect(markerPosition({ x: 100, y: 50 })).toEqual({ left: 81, top: 31 });
  });
});

describe('review UI on a tab', () => {
  let tabManager: TabManager | null = null;
  let uninstallKeys: (() => void) | null = null;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
    loadAppDom();
    localStorage.clear();
    setReviewMarkersOn(true);
  });

  afterEach(() => {
    document.querySelectorAll('.rd-review-pop, .rd-tpl-modal-overlay').forEach((n) => n.remove());
    uninstallKeys?.();
    uninstallKeys = null;
    tabManager?.destroy();
    tabManager = null;
    clearAppDom();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function start(): { tab: TabData; signal: Cell } {
    tabManager = new TabManager('tabs-container', 'graph-container');
    const tab = tabManager.createTab('Review');
    const manager = tabManager;
    uninstallKeys = installCommands(() => manager.getActiveTab());
    installReview(tabManager);
    let signal!: Cell;
    tab.graph.batchUpdate(() => {
      signal = tab.graph.insertVertex({ parent: tab.graph.getDefaultParent(), value: buildDataValue('', { kind: 'signal', values: { id: 'S2' } }), position: [100, 80], size: [20, 30] });
    });
    tab.graphCommandService.clearHistory();
    return { tab, signal };
  }

  const popover = (): HTMLElement | null => document.querySelector('[data-testid="review-popover"]');

  it('Ctrl+Alt+M comments on the selected signal: thread, marker, reply, resolve, undo', async () => {
    const { tab, signal } = start();
    tab.graph.setSelectionCell(signal);
    const e = new KeyboardEvent('keydown', { code: 'KeyM', key: 'µ', ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    expect(popover()!.querySelector('.rd-review-pop-title')!.textContent).toBe('S2');
    const text = popover()!.querySelector<HTMLTextAreaElement>('[data-testid="review-new-text"]')!;
    text.value = 'Check **aspects**';
    popover()!.querySelector<HTMLButtonElement>('[data-testid="review-post"]')!.click();
    const data = tab.document.review.peek();
    expect(data.threads).toHaveLength(1);
    expect(data.threads[0].target.cellId).toBe(String(signal.getId()));
    expect(data.threads[0].comments[0].author).toBe('Anonymous');
    // sanitized Markdown in the thread
    await vi.waitFor(() => expect(popover()!.querySelector('[data-testid="review-thread"] strong')?.textContent).toBe('aspects'));
    await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="review-marker"]')).toHaveLength(1));
    const marker = document.querySelector<HTMLElement>('[data-testid="review-marker"]')!;
    expect(marker.textContent).toBe('1');
    expect(marker.parentElement!.parentElement).toBe(tab.graph.container);

    const reply = popover()!.querySelector<HTMLTextAreaElement>('[data-testid="review-reply-text"]')!;
    reply.value = 'Done';
    popover()!.querySelector<HTMLButtonElement>('[data-testid="review-reply"]')!.click();
    expect(tab.document.review.peek().threads[0].comments.map((c) => c.text)).toEqual(['Check **aspects**', 'Done']);
    popover()!.querySelector<HTMLButtonElement>('[data-testid="review-resolve"]')!.click();
    expect(tab.document.review.peek().threads[0].status).toBe('resolved');
    await vi.waitFor(() => expect(marker.textContent).toBe('✓'));

    // each edit was one undo step
    tab.graphCommandService.undo();
    expect(tab.document.review.peek().threads[0].status).toBe('open');
    tab.graphCommandService.undo();
    tab.graphCommandService.undo();
    expect(tab.document.review.peek().threads).toHaveLength(0);
    await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="review-marker"]')).toHaveLength(0));
  });

  it('Set Review Status ▸ on the selection and the dialog with a note; the panel lists and filters', async () => {
    const { tab, signal } = start();
    tab.graph.setSelectionCell(signal);
    commandRegistry.run('reviewStatus:needsChange', commandRegistry.context('menu'));
    await vi.waitFor(() => expect(tab.document.review.peek().statuses).toHaveLength(1));
    commandRegistry.run('reviewStatus:dialog', commandRegistry.context('menu'));
    await vi.waitFor(() => expect(document.querySelector('[data-testid="review-status-dialog"]')).not.toBeNull());
    const dialog = document.querySelector<HTMLElement>('[data-testid="review-status-dialog"]')!;
    dialog.querySelector<HTMLInputElement>('input[value="accepted"]')!.checked = true;
    dialog.querySelector<HTMLTextAreaElement>('[data-testid="review-status-note"]')!.value = 'OK after fix';
    dialog.querySelector<HTMLButtonElement>('[data-testid="review-status-ok"]')!.click();
    const history = tab.document.review.peek().statuses[0].history;
    expect(history.map((h) => [h.status, h.note])).toEqual([
      ['needsChange', ''],
      ['accepted', 'OK after fix'],
    ]);
    tab.graphCommandService.undo();
    expect(tab.document.review.peek().statuses[0].history).toHaveLength(1);

    // no selection: the page
    tab.graph.clearSelection();
    commandRegistry.run('reviewStatus:toReview', commandRegistry.context('menu'));
    await vi.waitFor(() => expect(tab.document.review.peek().statuses.some((s) => !s.target.cellId && s.history[0].status === 'toReview')).toBe(true));

    // the right panel switch (scenarios-panel.ts) shows the panel and announces the view
    document.getElementById('review-panel')!.hidden = false;
    emit('right-panel-view', { view: 'review' });
    await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="review-item"]')).toHaveLength(2));
    const titles = Array.from(document.querySelectorAll('.rd-review-item-title')).map((n) => n.textContent);
    expect(titles).toEqual(['Page "Untitled Diagram"', 'S2']);
    const status = document.querySelector<HTMLSelectElement>('[data-testid="review-filter-status"]')!;
    status.value = 'needsChange';
    status.dispatchEvent(new Event('change'));
    expect(Array.from(document.querySelectorAll('.rd-review-item-title')).map((n) => n.textContent)).toEqual(['S2']);
  });

  it('View > Show Comments hides the markers; the review survives a save and reopen', async () => {
    const { tab, signal } = start();
    commandRegistry.run('addComment', commandRegistry.context('contextMenu', { target: { cell: signal, cells: [signal], clientX: 0, clientY: 0 } }));
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    popover()!.querySelector<HTMLTextAreaElement>('[data-testid="review-new-text"]')!.value = 'Persist me';
    popover()!.querySelector<HTMLButtonElement>('[data-testid="review-post"]')!.click();
    await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="review-marker"]')).toHaveLength(1));
    commandRegistry.run('toggleReviewMarkers', commandRegistry.context('menu'));
    await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="review-marker"]')).toHaveLength(0));
    commandRegistry.run('toggleReviewMarkers', commandRegistry.context('menu'));
    await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="review-marker"]')).toHaveLength(1));

    const xml = tab.document.getProjectXml();
    expect(xml).toContain('rdReview=');
    const other = tabManager!.createTab('Reopened');
    other.document.applyParsedProject(await other.document.parseProjectXml(xml));
    expect(other.document.review.peek().threads[0].comments[0].text).toBe('Persist me');
    expect(other.document.openedSnapshot()?.mainXml).toContain('S2');
  });
});
