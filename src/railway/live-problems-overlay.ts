/**
 * @file live-problems-overlay.ts
 * @brief Live validation on the canvas, the renderer (lazy chunk of live-problems.ts): per problem cell a
 *        small severity badge just outside the top-right corner of the cell (error / warning / info; the count when a
 *        cell has several findings) and an outline glow around it. The badges are an HTML layer in the
 *        graph's scroll container positioned from the view states (they follow zoom and scroll like the
 *        hover arrows), not cells: never saved, exported, printed or undoable. Only cells in the visible
 *        part of the canvas get a badge (culled again on scroll / zoom / model change). Hover or focus a
 *        badge: its messages and "Show in Checks"; Esc closes.
 */
import type { Cell, Graph } from '@maxgraph/core';
import { onModelChange, onViewTransform } from '../core/graph-events';
import { readObjectId } from './object-data';
import type { ProblemsRenderer } from './live-problems';
import type { RuleNote } from './rule-checks';
import type { Issue } from './validation';
import './live-problems.css';

export type ProblemSeverity = 'error' | 'warning' | 'info';

export interface ProblemItem {
  severity: ProblemSeverity;
  rule: string;
  message: string;
}

export interface CellProblems {
  cellId: string;
  /** The highest severity of the items. */
  severity: ProblemSeverity;
  /** Errors first, then warnings, then info (each in check order). */
  items: ProblemItem[];
}

const RANK: Record<ProblemSeverity, number> = { error: 0, warning: 1, info: 2 };

/** Findings per cell: issues (error / warning) and the rule notes about skipped objects (info). */
export function aggregateProblems(issues: readonly Issue[], notes: readonly RuleNote[] = []): Map<string, CellProblems> {
  const out = new Map<string, CellProblems>();
  const add = (cellId: string, item: ProblemItem): void => {
    let entry = out.get(cellId);
    if (!entry) out.set(cellId, (entry = { cellId, severity: item.severity, items: [] }));
    if (entry.items.some((i) => i.message === item.message && i.severity === item.severity)) return;
    entry.items.push(item);
    if (RANK[item.severity] < RANK[entry.severity]) entry.severity = item.severity;
  };
  for (const i of issues) add(i.cellId, { severity: i.severity, rule: i.rule, message: i.message });
  for (const n of notes) for (const cellId of n.cellIds ?? []) add(cellId, { severity: 'info', rule: n.rule, message: n.message });
  for (const entry of out.values()) entry.items.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  return out;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Badge diameter (CSS px). */
export const BADGE_SIZE = 16;

/**
 * Top-left of a badge for a cell with screen bounds `b`: diagonally outside the top-right corner, so it
 * never covers the cell (a press anywhere inside the cell still moves it, press-to-move.spec.ts).
 */
export function badgePosition(b: Rect, size = BADGE_SIZE): { left: number; top: number } {
  return { left: Math.round(b.x + b.width + 1), top: Math.round(b.y - size - 1) };
}

/** Whether `b` (grown by `margin`) meets the viewport. */
export function intersectsViewport(b: Rect, viewport: Rect, margin = BADGE_SIZE): boolean {
  return b.x + b.width + margin >= viewport.x && b.x - margin <= viewport.x + viewport.width && b.y + b.height + margin >= viewport.y && b.y - margin <= viewport.y + viewport.height;
}

const SEVERITY_TEXT: Record<ProblemSeverity, string> = { error: 'Error', warning: 'Warning', info: 'Info' };
const GLYPH: Record<ProblemSeverity, string> = { error: '✕', warning: '!', info: 'i' };

function countText(items: readonly ProblemItem[]): string {
  const n = (s: ProblemSeverity): number => items.filter((i) => i.severity === s).length;
  const parts: string[] = [];
  for (const s of ['error', 'warning', 'info'] as const) {
    const c = n(s);
    if (c) parts.push(`${c} ${s === 'info' ? 'note' : s}${c === 1 ? '' : 's'}`);
  }
  return parts.join(', ');
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Presses on the layer's controls must not reach maxGraph (container listeners: rubberband, deselect,
 * pan, the context menu). Moves and releases do pass: a drag that ends over a badge still ends.
 */
const SWALLOW = ['pointerdown', 'mousedown', 'touchstart', 'click', 'dblclick', 'contextmenu'];

interface BadgeNodes {
  badge: HTMLButtonElement;
  outline: HTMLDivElement;
  problems: CellProblems;
}

let popupSeq = 0;

/** The overlay of one graph. */
export class ProblemsOverlay {
  readonly layer: HTMLDivElement;
  private problems = new Map<string, CellProblems>();
  private readonly nodes = new Map<string, BadgeNodes>();
  private readonly popup: HTMLDivElement;
  private popupCell: string | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private frame = 0;
  private readonly disposers: Array<() => void> = [];

  constructor(
    readonly graph: Graph,
    private readonly callbacks: { showInChecks: (cellId: string) => void }
  ) {
    this.layer = el('div', 'rd-problems-layer');
    this.layer.dataset.testid = 'problems-layer';
    this.layer.setAttribute('aria-label', 'Problems on the canvas');
    this.popup = el('div', 'rd-problem-pop');
    this.popup.id = `rd-problem-pop-${++popupSeq}`;
    this.popup.setAttribute('role', 'group');
    this.popup.hidden = true;
    this.popup.addEventListener('mouseenter', () => this.cancelClose());
    this.popup.addEventListener('mouseleave', () => this.scheduleClose());
    this.popup.addEventListener('focusout', (e) => {
      if (!this.layer.contains(e.relatedTarget as Node | null)) this.scheduleClose();
    });
    this.popup.addEventListener('keydown', (e) => this.onKey(e));
    for (const type of SWALLOW) this.layer.addEventListener(type, (e) => e.stopPropagation());
    this.layer.append(this.popup);
    graph.container.append(this.layer);
    const schedule = (): void => this.schedule();
    graph.container.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    this.disposers.push(
      () => graph.container.removeEventListener('scroll', schedule),
      () => window.removeEventListener('resize', schedule),
      onViewTransform(graph, schedule),
      onModelChange(graph, schedule)
    );
  }

  setProblems(problems: Map<string, CellProblems>): void {
    this.problems = problems;
    this.render();
  }

  /** Re-render on the next frame (scroll, zoom, model edits). */
  schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  /** The visible part of the canvas in the container's content coordinates. */
  viewport(): Rect {
    const c = this.graph.container;
    return { x: c.scrollLeft, y: c.scrollTop, width: c.clientWidth || c.offsetWidth, height: c.clientHeight || c.offsetHeight };
  }

  private boundsOf(cell: Cell): Rect | null {
    if (!this.graph.getDataModel().contains(cell) || !cell.isVisible()) return null;
    const state = this.graph.view.getState(cell);
    if (!state) return null;
    return { x: state.x, y: state.y, width: state.width, height: state.height };
  }

  render(): void {
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    const model = this.graph.getDataModel();
    const view = this.viewport();
    const keep = new Set<string>();
    for (const problems of this.problems.values()) {
      const cell = model.getCell(problems.cellId);
      const b = cell ? this.boundsOf(cell) : null;
      if (!cell || !b || !intersectsViewport(b, view)) continue;
      keep.add(problems.cellId);
      let nodes = this.nodes.get(problems.cellId);
      if (!nodes) {
        nodes = this.createNodes(problems);
        this.nodes.set(problems.cellId, nodes);
      }
      this.updateNodes(nodes, problems, cell, b);
    }
    for (const [cellId, nodes] of this.nodes) {
      if (keep.has(cellId)) continue;
      nodes.badge.remove();
      nodes.outline.remove();
      this.nodes.delete(cellId);
      if (this.popupCell === cellId) this.closePopup();
    }
    if (this.popupCell) {
      const nodes = this.nodes.get(this.popupCell);
      if (nodes) this.fillPopup(nodes);
    }
  }

  private createNodes(problems: CellProblems): BadgeNodes {
    const outline = el('div', 'rd-problem-outline');
    outline.setAttribute('aria-hidden', 'true');
    const badge = el('button', 'rd-problem-badge');
    badge.type = 'button';
    badge.dataset.testid = 'problem-badge';
    badge.dataset.cellId = problems.cellId;
    badge.setAttribute('aria-haspopup', 'true');
    badge.setAttribute('aria-expanded', 'false');
    badge.addEventListener('mouseenter', () => this.openPopup(badge.dataset.cellId!));
    badge.addEventListener('mouseleave', () => this.scheduleClose());
    badge.addEventListener('focus', () => this.openPopup(badge.dataset.cellId!));
    badge.addEventListener('blur', (e) => {
      if (!this.layer.contains(e.relatedTarget as Node | null)) this.scheduleClose();
    });
    badge.addEventListener('click', (e) => {
      e.stopPropagation();
      const cell = this.graph.getDataModel().getCell(badge.dataset.cellId!);
      if (cell) this.graph.setSelectionCell(cell);
      this.openPopup(badge.dataset.cellId!);
    });
    badge.addEventListener('keydown', (e) => this.onKey(e));
    // the outline under the badges, the popup on top
    this.layer.insertBefore(outline, this.layer.firstChild);
    this.layer.insertBefore(badge, this.popup);
    return { badge, outline, problems };
  }

  private updateNodes(nodes: BadgeNodes, problems: CellProblems, cell: Cell, b: Rect): void {
    nodes.problems = problems;
    const { badge, outline } = nodes;
    const count = problems.items.length;
    badge.className = `rd-problem-badge rd-problem-${problems.severity}${count > 1 ? ' rd-problem-multi' : ''}`;
    badge.dataset.severity = problems.severity;
    badge.dataset.count = String(count);
    const glyph = count > 1 ? String(count) : GLYPH[problems.severity];
    if (badge.textContent !== glyph) badge.textContent = glyph;
    const name = readObjectId(cell) || `cell ${problems.cellId}`;
    badge.setAttribute('aria-label', `${name}: ${countText(problems.items)}`);
    const pos = badgePosition(b);
    badge.style.left = `${pos.left}px`;
    badge.style.top = `${pos.top}px`;
    outline.className = `rd-problem-outline rd-problem-outline-${problems.severity}`;
    const pad = 3;
    outline.style.left = `${Math.round(b.x - pad)}px`;
    outline.style.top = `${Math.round(b.y - pad)}px`;
    outline.style.width = `${Math.round(b.width + 2 * pad)}px`;
    outline.style.height = `${Math.round(b.height + 2 * pad)}px`;
  }

  private cancelClose(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = null;
  }

  private scheduleClose(): void {
    this.cancelClose();
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      const active = document.activeElement;
      if (active && this.layer.contains(active) && active !== document.body) return;
      if (this.popup.matches(':hover')) return;
      this.closePopup();
    }, 250);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || this.popup.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    const cellId = this.popupCell;
    this.closePopup();
    if (cellId) this.nodes.get(cellId)?.badge.focus({ preventScroll: true });
    // focus stays on the badge, but the popup is closed until the next hover / focus
    this.suppressFocusOpen = cellId;
  }

  private suppressFocusOpen: string | null = null;

  openPopup(cellId: string): void {
    this.cancelClose();
    if (this.suppressFocusOpen === cellId) {
      this.suppressFocusOpen = null;
      return;
    }
    this.suppressFocusOpen = null;
    const nodes = this.nodes.get(cellId);
    if (!nodes) return;
    if (this.popupCell && this.popupCell !== cellId) this.nodes.get(this.popupCell)?.badge.setAttribute('aria-expanded', 'false');
    this.popupCell = cellId;
    this.fillPopup(nodes);
    this.popup.hidden = false;
    nodes.badge.setAttribute('aria-expanded', 'true');
    nodes.badge.setAttribute('aria-describedby', this.popup.id);
  }

  closePopup(): void {
    this.cancelClose();
    if (this.popupCell) {
      const badge = this.nodes.get(this.popupCell)?.badge;
      badge?.setAttribute('aria-expanded', 'false');
      badge?.removeAttribute('aria-describedby');
    }
    this.popupCell = null;
    this.popup.hidden = true;
  }

  private fillPopup(nodes: BadgeNodes): void {
    const { problems, badge } = nodes;
    const cell = this.graph.getDataModel().getCell(problems.cellId);
    const name = (cell && readObjectId(cell)) || `cell ${problems.cellId}`;
    this.popup.setAttribute('aria-label', `Problems of ${name}`);
    const title = el('div', 'rd-problem-pop-title', `${name}: ${countText(problems.items)}`);
    const list = el('ul', 'rd-problem-pop-list');
    for (const item of problems.items) {
      const li = el('li', `rd-problem-item rd-problem-item-${item.severity}`);
      li.dataset.rule = item.rule;
      li.append(el('span', 'rd-problem-sev', SEVERITY_TEXT[item.severity]), el('span', 'rd-problem-msg', item.message));
      list.append(li);
    }
    const link = el('button', 'rd-problem-pop-link', 'Show in Checks');
    link.type = 'button';
    link.dataset.action = 'show-in-checks';
    link.addEventListener('click', (e) => {
      e.stopPropagation();
      const cellId = problems.cellId;
      this.closePopup();
      this.callbacks.showInChecks(cellId);
    });
    this.popup.replaceChildren(title, list, link);
    const left = parseFloat(badge.style.left) || 0;
    const top = (parseFloat(badge.style.top) || 0) + BADGE_SIZE + 4;
    this.popup.style.left = `${Math.max(0, left)}px`;
    this.popup.style.top = `${Math.max(0, top)}px`;
  }

  /** F8: the popup of `cellId` (once its badge is drawn). */
  reveal(cellId: string): void {
    this.render();
    if (this.nodes.has(cellId)) this.openPopup(cellId);
    else {
      // scrolled into view just now: drawn on the next frame
      requestAnimationFrame(() => {
        this.render();
        if (this.nodes.has(cellId)) this.openPopup(cellId);
      });
    }
  }

  /** Number of badges drawn (tests). */
  get badgeCount(): number {
    return this.nodes.size;
  }

  destroy(): void {
    this.cancelClose();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    for (const d of this.disposers) d();
    this.layer.remove();
    this.nodes.clear();
  }
}

/** The renderer live-problems.ts loads lazily: one overlay, on the graph of the latest result. */
export function createProblemsRenderer(callbacks: { showInChecks: (cellId: string) => void }): ProblemsRenderer & { overlay(): ProblemsOverlay | null } {
  let overlay: ProblemsOverlay | null = null;
  return {
    show(graph, issues, notes) {
      if (overlay && (overlay.graph !== graph || !graph.container || !overlay.layer.isConnected)) {
        overlay.destroy();
        overlay = null;
      }
      if (!graph.container) return;
      overlay ??= new ProblemsOverlay(graph, callbacks);
      overlay.setProblems(aggregateProblems(issues, notes));
    },
    reveal(cellId) {
      overlay?.reveal(cellId);
    },
    clear() {
      overlay?.destroy();
      overlay = null;
    },
    overlay: () => overlay,
  };
}
