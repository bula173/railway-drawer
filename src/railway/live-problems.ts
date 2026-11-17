/**
 * @file live-problems.ts
 * @brief Live validation on the canvas, the eager part (small): View > Show Problems on Canvas (persisted,
 *        default on), the result of the live checks run (install-railway-data.ts emits
 *        `railway-checks-result` after every run: no second validation), F8 / Shift+F8 next / previous
 *        problem (selects and scrolls to it). The badges and outlines are drawn by the lazy renderer
 *        live-problems-overlay.ts, loaded on the first result while the option is on.
 */
import type { Graph } from '@maxgraph/core';
import { emit, off, on } from '../core/event-bus';
import { reportLoadFailure } from '../core/load-failure';
import { readFlag, writeFlag } from '../core/safe-storage';
import { STORAGE_KEYS } from '../core/storage-keys';
import type { RailwayNotifier } from './install-railway-data';
import type { RuleNote } from './rule-checks';
import type { Issue } from './validation';

declare module '../core/event-bus' {
  interface AppEventMap {
    /** A live / manual checks run finished on `graph` (null: no tab); install-railway-data.ts. */
    'railway-checks-result': { graph: Graph | null; issues: Issue[]; notes: RuleNote[] };
    /** View > Show Problems on Canvas changed. */
    'railway-canvas-problems': boolean;
    /** F8 / Shift+F8 (View > Next / Previous Problem). */
    'railway-problem-nav': 1 | -1;
  }
}

export const CANVAS_PROBLEMS_KEY = STORAGE_KEYS.railwayCanvasProblems;

let canvasOn: boolean | null = null;

/** Whether the problems are shown on the canvas (default on). */
export function isCanvasProblemsOn(): boolean {
  canvasOn ??= readFlag(CANVAS_PROBLEMS_KEY, true);
  return canvasOn;
}

export function setCanvasProblemsOn(value: boolean): void {
  canvasOn = value;
  writeFlag(CANVAS_PROBLEMS_KEY, value);
  emit('railway-canvas-problems', value);
}

export function toggleCanvasProblems(): void {
  setCanvasProblemsOn(!isCanvasProblemsOn());
}

/** Tests: forget the cached flag (the next read goes to storage). */
export function resetCanvasProblemsCache(): void {
  canvasOn = null;
}

/** The cells of the issues, each once, in the Checks panel order (errors first, then model order). */
export function problemCells(issues: readonly Issue[]): string[] {
  return [...new Set(issues.map((i) => i.cellId))];
}

/**
 * The problem cell after (`dir` 1) or before (-1) `current` in `cells`, wrapping around; the first (last)
 * one when `current` is not a problem cell. Null without problems.
 */
export function nextProblemCell(cells: readonly string[], current: string | null, dir: 1 | -1): string | null {
  if (cells.length === 0) return null;
  const at = current === null ? -1 : cells.indexOf(current);
  if (at < 0) return dir === 1 ? cells[0] : cells[cells.length - 1];
  return cells[(at + dir + cells.length) % cells.length];
}

/** What the lazy renderer offers (live-problems-overlay.ts). */
export interface ProblemsRenderer {
  show(graph: Graph, issues: readonly Issue[], notes: readonly RuleNote[]): void;
  /** Opens the badge's message popup of `cellId` (after F8). */
  reveal(cellId: string): void;
  clear(): void;
}

export interface LiveProblemsOptions {
  getGraph: () => Graph | null;
  /** Runs the checks now (emits `railway-checks-result`); install-railway-data.ts. */
  runChecks: () => unknown;
  /** Shows the right panel's Checks view. */
  showChecksPanel: () => void;
  notify: RailwayNotifier;
  /** Tests: the renderer instead of the lazy chunk. */
  loadRenderer?: (callbacks: { showInChecks: (cellId: string) => void }) => Promise<ProblemsRenderer>;
}

export interface LiveProblemsHandle {
  /** Selects the next / previous problem (F8 / Shift+F8). */
  navigate(dir: 1 | -1): string | null;
  destroy(): void;
}

/** Selects the Checks panel row of `cellId` (focus on its main button). */
function focusChecksRow(cellId: string): void {
  const li = document.querySelector<HTMLElement>(`#railway-checks-panel .rd-rw-issue[data-cell-id="${cellId.replace(/["\\]/g, '\\$&')}"]`);
  li?.scrollIntoView({ block: 'nearest' });
  li?.querySelector<HTMLElement>('.rd-rw-issue-main')?.focus();
}

export function installLiveProblems(options: LiveProblemsOptions): LiveProblemsHandle {
  let last: { graph: Graph | null; issues: Issue[]; notes: RuleNote[] } | null = null;
  let renderer: ProblemsRenderer | null = null;
  let loading: Promise<ProblemsRenderer | null> | null = null;

  const showInChecks = (cellId: string): void => {
    const graph = options.getGraph();
    const cell = graph?.getDataModel().getCell(cellId);
    if (graph && cell) {
      graph.setSelectionCell(cell);
      graph.scrollCellToVisible(cell);
    }
    options.showChecksPanel();
    focusChecksRow(cellId);
  };

  const load = (): Promise<ProblemsRenderer | null> => {
    loading ??= (options.loadRenderer ?? ((cb) => import('./live-problems-overlay').then((m) => m.createProblemsRenderer(cb))))({ showInChecks })
      .then((r) => (renderer = r))
      .catch((error: unknown) => {
        loading = null;
        reportLoadFailure('error', 'Railway', 'problem badges could not be loaded', error);
        return null;
      });
    return loading;
  };

  const render = (): void => {
    if (!isCanvasProblemsOn() || !last?.graph) {
      renderer?.clear();
      return;
    }
    const { graph, issues, notes } = last;
    const hasAny = issues.length > 0 || notes.some((n) => (n.cellIds?.length ?? 0) > 0);
    if (renderer) renderer.show(graph, issues, notes);
    else if (hasAny) {
      void load().then((r) => {
        // a newer result may have arrived meanwhile: show the latest
        if (r && last?.graph && isCanvasProblemsOn()) r.show(last.graph, last.issues, last.notes);
      });
    }
  };

  const onResult = (detail: { graph: Graph | null; issues: Issue[]; notes: RuleNote[] }): void => {
    last = detail;
    render();
  };

  const onToggle = (value: boolean): void => {
    if (!value) {
      renderer?.clear();
      return;
    }
    const graph = options.getGraph();
    if (last && last.graph === graph) render();
    else options.runChecks();
  };

  const navigate = (dir: 1 | -1): string | null => {
    const graph = options.getGraph();
    if (!graph) return null;
    if (!last || last.graph !== graph) options.runChecks();
    const model = graph.getDataModel();
    const cells = problemCells(last?.graph === graph ? last.issues : []).filter((id) => !!model.getCell(id));
    const current = graph.getSelectionCell();
    const nextId = nextProblemCell(cells, current ? String(current.getId()) : null, dir);
    if (!nextId) {
      options.notify.success('No problems: the checks found no errors or warnings');
      return null;
    }
    const cell = model.getCell(nextId)!;
    graph.setSelectionCell(cell);
    graph.scrollCellToVisible(cell);
    if (isCanvasProblemsOn()) renderer?.reveal(nextId);
    return nextId;
  };
  const onNav = (dir: 1 | -1): void => void navigate(dir);

  on('railway-checks-result', onResult);
  on('railway-canvas-problems', onToggle);
  on('railway-problem-nav', onNav);
  return {
    navigate,
    destroy() {
      off('railway-checks-result', onResult);
      off('railway-canvas-problems', onToggle);
      off('railway-problem-nav', onNav);
      renderer?.clear();
    },
  };
}
