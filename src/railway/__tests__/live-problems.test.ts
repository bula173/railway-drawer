/** live-problems.ts / live-problems-overlay.ts: aggregation per cell, badge placement, viewport culling, toggle persistence, F8 order. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Graph } from '@maxgraph/core';
import type { Cell } from '@maxgraph/core';
import { emit } from '../../core/event-bus';
import { readItem, removeItem } from '../../core/safe-storage';
import { setRailwayData } from '../object-data';
import type { Issue } from '../validation';
import type { RuleNote } from '../rule-checks';
import {
  CANVAS_PROBLEMS_KEY,
  installLiveProblems,
  isCanvasProblemsOn,
  nextProblemCell,
  problemCells,
  resetCanvasProblemsCache,
  setCanvasProblemsOn,
} from '../live-problems';
import type { ProblemsRenderer } from '../live-problems';
import { BADGE_SIZE, ProblemsOverlay, aggregateProblems, badgePosition, createProblemsRenderer, intersectsViewport } from '../live-problems-overlay';

const issue = (cellId: string, severity: 'error' | 'warning', message: string, rule = 'required'): Issue => ({ cellId, severity, message, rule: rule as Issue['rule'] });

afterEach(() => {
  removeItem(CANVAS_PROBLEMS_KEY);
  resetCanvasProblemsCache();
  document.body.replaceChildren();
});

describe('aggregateProblems', () => {
  it('one entry per cell, highest severity, errors first, notes as info, duplicates once', () => {
    const notes: RuleNote[] = [{ rule: 'signal-spacing', message: 'skipped for S1', cellIds: ['a', 'c'] }, { rule: 'bg-signal-distance', message: 'no balise groups' }];
    const map = aggregateProblems([issue('a', 'warning', 'w1'), issue('a', 'error', 'e1'), issue('b', 'warning', 'w2'), issue('b', 'warning', 'w2')], notes);
    expect([...map.keys()]).toEqual(['a', 'b', 'c']);
    expect(map.get('a')).toMatchObject({ severity: 'error', items: [{ severity: 'error' }, { severity: 'warning' }, { severity: 'info' }] });
    expect(map.get('b')!.items).toHaveLength(1);
    expect(map.get('c')).toMatchObject({ severity: 'info' });
  });
});

describe('badge placement and culling', () => {
  it('badge centred on the top-right corner, nudged outwards', () => {
    expect(badgePosition({ x: 100, y: 50, width: 40, height: 20 })).toEqual({ left: 100 + 40 - BADGE_SIZE / 2 + 2, top: 50 - BADGE_SIZE / 2 - 2 });
  });
  it('viewport test with a margin', () => {
    const view = { x: 0, y: 0, width: 300, height: 200 };
    expect(intersectsViewport({ x: 10, y: 10, width: 10, height: 10 }, view)).toBe(true);
    expect(intersectsViewport({ x: 310, y: 10, width: 10, height: 10 }, view)).toBe(true);
    expect(intersectsViewport({ x: 400, y: 10, width: 10, height: 10 }, view)).toBe(false);
    expect(intersectsViewport({ x: 10, y: -100, width: 10, height: 10 }, view)).toBe(false);
  });
});

function graphWith(): { graph: Graph; container: HTMLDivElement; near: Cell; far: Cell } {
  const container = document.createElement('div');
  document.body.append(container);
  Object.defineProperty(container, 'clientWidth', { configurable: true, value: 400 });
  Object.defineProperty(container, 'clientHeight', { configurable: true, value: 300 });
  const graph = new Graph(container);
  const parent = graph.getDefaultParent();
  let near!: Cell;
  let far!: Cell;
  graph.batchUpdate(() => {
    near = graph.insertVertex({ parent, position: [50, 60], size: [20, 20] });
    far = graph.insertVertex({ parent, position: [2000, 60], size: [20, 20] });
  });
  setRailwayData(graph.getDataModel(), [near], { kind: 'signal', values: { id: 'S1' } });
  return { graph, container, near, far };
}

describe('ProblemsOverlay', () => {
  it('draws badges (and outlines) only for cells in the viewport, follows scroll, popup lists the messages', () => {
    const { graph, container, near, far } = graphWith();
    const showInChecks = vi.fn();
    const overlay = new ProblemsOverlay(graph, { showInChecks });
    overlay.setProblems(aggregateProblems([issue(near.getId()!, 'error', 'ID missing'), issue(near.getId()!, 'warning', 'off track'), issue(far.getId()!, 'warning', 'far away')]));
    const badges = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('.rd-problem-badge'));
    expect(badges().map((b) => b.dataset.cellId)).toEqual([near.getId()]);
    const badge = badges()[0];
    expect(badge.dataset.severity).toBe('error');
    expect(badge.dataset.count).toBe('2');
    expect(badge.getAttribute('aria-label')).toBe('S1: 1 error, 1 warning');
    const state = graph.view.getState(near)!;
    expect(badge.style.left).toBe(`${badgePosition(state).left}px`);
    expect(container.querySelectorAll('.rd-problem-outline-error')).toHaveLength(1);
    // the badge is not part of the model (nothing exported)
    expect(graph.getDataModel().getCell(badge.dataset.cellId!)).toBe(near);
    // scrolled to the far cell: culled / drawn
    Object.defineProperty(container, 'scrollLeft', { configurable: true, value: 1900 });
    overlay.render();
    expect(badges().map((b) => b.dataset.cellId)).toEqual([far.getId()]);
    Object.defineProperty(container, 'scrollLeft', { configurable: true, value: 0 });
    overlay.render();
    // focus opens the popup with the messages and Show in Checks
    badges()[0].dispatchEvent(new FocusEvent('focus'));
    const pop = container.querySelector<HTMLElement>('.rd-problem-pop')!;
    expect(pop.hidden).toBe(false);
    expect(Array.from(pop.querySelectorAll('.rd-problem-msg')).map((m) => m.textContent)).toEqual(['ID missing', 'off track']);
    pop.querySelector<HTMLButtonElement>('[data-action="show-in-checks"]')!.click();
    expect(showInChecks).toHaveBeenCalledWith(near.getId());
    expect(pop.hidden).toBe(true);
    // a press on a badge does not reach the graph container
    const down = vi.fn();
    container.addEventListener('pointerdown', down);
    badges()[0].dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(down).not.toHaveBeenCalled();
    // fixed -> the badge disappears
    overlay.setProblems(aggregateProblems([]));
    expect(badges()).toHaveLength(0);
    overlay.destroy();
    expect(container.querySelector('.rd-problems-layer')).toBeNull();
  });

  it('the renderer replaces the overlay when the graph changes and clears on demand', () => {
    const a = graphWith();
    const b = graphWith();
    const r = createProblemsRenderer({ showInChecks: () => undefined });
    r.show(a.graph, [issue(a.near.getId()!, 'warning', 'w')], []);
    expect(a.container.querySelectorAll('.rd-problem-badge')).toHaveLength(1);
    r.show(b.graph, [issue(b.near.getId()!, 'warning', 'w')], []);
    expect(a.container.querySelector('.rd-problems-layer')).toBeNull();
    expect(b.container.querySelectorAll('.rd-problem-badge')).toHaveLength(1);
    r.clear();
    expect(b.container.querySelector('.rd-problems-layer')).toBeNull();
  });
});

describe('Show Problems on Canvas toggle and F8', () => {
  it('defaults on, persists off / on', () => {
    expect(isCanvasProblemsOn()).toBe(true);
    setCanvasProblemsOn(false);
    expect(readItem(CANVAS_PROBLEMS_KEY)).toBe('0');
    resetCanvasProblemsCache();
    expect(isCanvasProblemsOn()).toBe(false);
    setCanvasProblemsOn(true);
    resetCanvasProblemsCache();
    expect(isCanvasProblemsOn()).toBe(true);
  });

  it('next / previous problem in the Checks order, wrapping', () => {
    const cells = problemCells([issue('3', 'error', 'x'), issue('1', 'warning', 'y'), issue('3', 'warning', 'z'), issue('2', 'warning', 'w')]);
    expect(cells).toEqual(['3', '1', '2']);
    expect(nextProblemCell(cells, null, 1)).toBe('3');
    expect(nextProblemCell(cells, null, -1)).toBe('2');
    expect(nextProblemCell(cells, '1', 1)).toBe('2');
    expect(nextProblemCell(cells, '2', 1)).toBe('3');
    expect(nextProblemCell(cells, '3', -1)).toBe('2');
    expect(nextProblemCell([], '3', 1)).toBeNull();
  });

  it('the installer renders the live run results, hides when toggled off, F8 selects the next problem', async () => {
    const { graph, near, far } = graphWith();
    const shown: string[][] = [];
    const renderer: ProblemsRenderer = {
      show: (_g, issues) => void shown.push(issues.map((i) => i.cellId)),
      reveal: vi.fn(),
      clear: vi.fn(),
    };
    const runChecks = vi.fn();
    const handle = installLiveProblems({
      getGraph: () => graph,
      runChecks,
      showChecksPanel: vi.fn(),
      notify: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
      loadRenderer: async () => renderer,
    });
    const issues = [issue(far.getId()!, 'error', 'e'), issue(near.getId()!, 'warning', 'w')];
    emit('railway-checks-result', { graph, issues, notes: [] });
    await vi.waitFor(() => expect(shown).toEqual([[far.getId(), near.getId()]]));
    // F8: first problem, then the next; Shift+F8 back
    emit('railway-problem-nav', 1);
    expect(graph.getSelectionCell()).toBe(far);
    expect(renderer.reveal).toHaveBeenCalledWith(far.getId());
    expect(handle.navigate(1)).toBe(near.getId());
    expect(handle.navigate(-1)).toBe(far.getId());
    expect(runChecks).not.toHaveBeenCalled();
    setCanvasProblemsOn(false);
    expect(renderer.clear).toHaveBeenCalled();
    emit('railway-checks-result', { graph, issues, notes: [] });
    expect(shown).toHaveLength(1);
    handle.destroy();
  });
});
