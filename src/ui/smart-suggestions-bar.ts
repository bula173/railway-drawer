/**
 * @file smart-suggestions-bar.ts
 * @brief The smart suggestions bar (lazy chunk with the engine, src/railway/suggestions): a small
 *        toolbar of ghost buttons (icon + short label) below the hovered railway object, outside
 *        its hover arrows and its problem badge (above it when there is no room below), kept inside
 *        the visible canvas. Hover / focus a button: a ghost preview where the objects will land;
 *        click / Enter: the suggestion is applied (one undo step, the new object selected). Tab moves
 *        into the bar, ←/→/Home/End between the buttons, Esc hides it. DOM in the graph container
 *        (like the hover arrows), so it scrolls with the canvas; colours are theme tokens.
 */
import type { Cell, Graph } from '@maxgraph/core';
import { Rectangle } from '@maxgraph/core';
import { loadSuggestionLibraries, suggestFor } from '../railway/suggestions/engine';
import type { Ghost, Suggestion, SuggestionIcon, SuggestionSet } from '../railway/suggestions/engine';
import { formatChainage } from '../railway/km';
import { ARROW_SPACING, hoverArrowAnchorBounds } from './hover-arrows';
import { globalNotificationManager } from './notification';
import type { SuggestionBar } from './smart-suggestions';
import './smart-suggestions.css';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Room for the south / north hover arrow (draw.io triangle height) and the problem badge. */
const ARROW_ROOM = 28;
const BADGE_ROOM = 18;
const GAP = 4;
/** Margin around the object and the bar that keeps the bar while the pointer travels to it. */
const KEEP_MARGIN = 16;

/** 16 x 16 icons (stroke = currentColor), simple pictograms of the library symbols. */
const ICONS: Record<SuggestionIcon, string> = {
  signal: 'M3 14V4M3 6h3M9 6m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  route: 'M2 12h8l4-4M11 5l3 3-3 3',
  overlap: 'M2 10h7M9 7v6M9 10h5',
  baliseGroup: 'M2 5h12v6H2zM5 8h0M11 8h0',
  markerBoard: 'M4 15V2M4 4h8v6H4',
  joint: 'M8 2v12M5 8h6',
  train: 'M2 5h10l2 3v3H2zM4 13h0M11 13h0',
  curve: 'M2 4c6 0 8 3 11 9M2 14h12',
  profile: 'M2 5h4v3h4v3h4',
  run: 'M3 3l10 5-10 5z',
  confidence: 'M2 8h12M2 5v6M14 5v6M8 6v4',
  link: 'M6 10l4-4M5 7l-2 2a2 2 0 0 0 3 3l2-2M11 9l2-2a2 2 0 0 0-3-3L8 6',
  packets: 'M3 3h10v10H3zM5 6h6M5 9h6',
  axleCounter: 'M8 8m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  points: 'M2 11h12M6 11l6-6',
  kmPost: 'M8 15V5M5 5h6V2H5z',
  speedBoard: 'M4 15V8M4 2l5 0 0 6-5 0z',
  bufferStop: 'M2 8h8M11 3v10M13 3v10',
  platform: 'M2 6h12M2 10h12v3H2z',
  occupy: 'M2 8h12',
};

function icon(id: SuggestionIcon): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'rd-suggest-icon');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ICONS[id]);
  svg.appendChild(path);
  return svg;
}

function subjectText(set: SuggestionSet): string {
  const kind = set.subject.kind === 'baliseGroup' ? 'balise group' : set.subject.kind === 'trackSection' ? 'track section' : set.subject.kind;
  const at = set.at?.km !== undefined && set.at.km !== null ? ` at km ${formatChainage(set.at.km)}` : '';
  return `${kind} ${set.subject.id}${at}`.trim();
}

class Bar implements SuggestionBar {
  private readonly el: HTMLDivElement;
  private readonly ghosts: SVGSVGElement;
  private shownCell: Cell | null = null;
  private shownPoint: { x: number; y: number } | null = null;
  private token = 0;

  constructor(private readonly graph: Graph) {
    this.el = document.createElement('div');
    this.el.className = 'rd-suggest-bar';
    this.el.setAttribute('role', 'toolbar');
    this.el.dataset.testid = 'smart-suggestions';
    // the bar handles its own presses: never a rubber band, move or deselect on the canvas
    for (const type of ['pointerdown', 'mousedown', 'dblclick', 'contextmenu']) {
      this.el.addEventListener(type, (evt) => {
        evt.stopPropagation();
        if (type === 'contextmenu') evt.preventDefault();
      });
    }
    this.el.addEventListener('keydown', (evt) => this.onKey(evt));
    this.ghosts = document.createElementNS(SVG_NS, 'svg');
    this.ghosts.setAttribute('class', 'rd-suggest-ghosts');
    this.ghosts.setAttribute('aria-hidden', 'true');
  }

  isVisible(): boolean {
    return this.el.isConnected;
  }

  cell(): Cell | null {
    return this.isVisible() ? this.shownCell : null;
  }

  anchor(): { x: number; y: number } | null {
    if (!this.shownPoint) return null;
    const { scale: s, translate: t } = this.graph.view;
    return { x: (this.shownPoint.x + t.x) * s, y: (this.shownPoint.y + t.y) * s };
  }

  hasFocus(): boolean {
    return this.isVisible() && this.el.contains(document.activeElement);
  }

  keepsAlive(x: number, y: number): boolean {
    if (!this.isVisible()) return false;
    const box = this.objectBox();
    const b = new Rectangle(this.el.offsetLeft, this.el.offsetTop, this.el.offsetWidth, this.el.offsetHeight);
    if (box) b.add(box);
    b.grow(KEEP_MARGIN);
    return x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
  }

  private objectBox(): Rectangle | null {
    const state = this.shownCell ? this.graph.view.getState(this.shownCell) : null;
    if (!state) return null;
    if (this.shownCell?.isEdge()) {
      const a = this.anchor();
      return a ? new Rectangle(a.x - 8, a.y - 8, 16, 16) : null;
    }
    return hoverArrowAnchorBounds(state);
  }

  async show(cell: Cell, point: { x: number; y: number }): Promise<void> {
    const token = ++this.token;
    const libs = await loadSuggestionLibraries();
    if (token !== this.token) return;
    const model = this.graph.getDataModel();
    if (!model.contains(cell)) return;
    const set = suggestFor(model, { cellId: String(cell.getId()), point: cell.isEdge() ? point : undefined }, libs);
    if (!set || set.suggestions.length === 0) {
      this.hide();
      return;
    }
    this.shownCell = cell;
    this.shownPoint = cell.isEdge() ? point : null;
    if (!cell.isEdge()) {
      const state = this.graph.view.getState(cell);
      this.shownPoint = state ? { x: state.getCenterX() / this.graph.view.scale - this.graph.view.translate.x, y: state.getCenterY() / this.graph.view.scale - this.graph.view.translate.y } : point;
    }
    this.render(set);
    this.graph.container.appendChild(this.el);
    this.position();
  }

  private render(set: SuggestionSet): void {
    this.el.replaceChildren();
    this.el.setAttribute('aria-label', `Suggestions for ${subjectText(set)}`);
    this.el.dataset.subject = set.subject.kind;
    set.suggestions.forEach((s, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rd-suggest-btn';
      btn.dataset.rule = s.rule;
      btn.dataset.suggestion = s.id;
      btn.tabIndex = i === 0 ? 0 : -1;
      btn.title = s.title;
      btn.setAttribute('aria-label', `${s.label}: ${s.title}`);
      const label = document.createElement('span');
      label.textContent = s.label;
      btn.append(icon(s.icon), label);
      btn.addEventListener('pointerenter', () => this.showGhosts(s));
      btn.addEventListener('focus', () => {
        this.el.querySelectorAll<HTMLButtonElement>('.rd-suggest-btn').forEach((b) => { b.tabIndex = b === btn ? 0 : -1; });
        this.showGhosts(s);
      });
      btn.addEventListener('pointerleave', () => this.clearGhosts());
      btn.addEventListener('blur', () => this.clearGhosts());
      btn.addEventListener('click', () => this.apply(s));
      this.el.appendChild(btn);
    });
  }

  /** Below the object (outside its arrows), else above it (outside arrows and badge); inside the viewport. */
  private position(): void {
    const container = this.graph.container;
    const box = this.objectBox();
    const a = this.anchor();
    if (!box || !a) return;
    const w = this.el.offsetWidth;
    const h = this.el.offsetHeight;
    const edge = !!this.shownCell?.isEdge();
    const below = edge ? a.y + 22 : box.y + box.height + this.graph.tolerance + ARROW_SPACING + ARROW_ROOM + GAP;
    const above = edge ? a.y - 22 - h : box.y - this.graph.tolerance - ARROW_SPACING - ARROW_ROOM - BADGE_ROOM - GAP - h;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;
    let top = below;
    if (below + h > viewBottom - 4 && above >= viewTop + 4) top = above;
    const cx = edge ? a.x : box.x + box.width / 2;
    const viewLeft = container.scrollLeft;
    const viewRight = viewLeft + container.clientWidth;
    const left = Math.max(viewLeft + 4, Math.min(cx - w / 2, viewRight - w - 4));
    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(top)}px`;
    this.el.dataset.placement = top === below ? 'below' : 'above';
  }

  private showGhosts(s: Suggestion): void {
    this.clearGhosts();
    if (s.ghosts.length === 0) return;
    const { scale, translate } = this.graph.view;
    const X = (x: number): number => (x + translate.x) * scale;
    const Y = (y: number): number => (y + translate.y) * scale;
    const container = this.graph.container;
    this.ghosts.setAttribute('width', String(Math.max(container.scrollWidth, container.clientWidth)));
    this.ghosts.setAttribute('height', String(Math.max(container.scrollHeight, container.clientHeight)));
    this.ghosts.dataset.rule = s.rule;
    for (const g of s.ghosts) this.ghosts.appendChild(this.ghostShape(g, X, Y));
    container.appendChild(this.ghosts);
  }

  private ghostShape(g: Ghost, X: (x: number) => number, Y: (y: number) => number): SVGElement {
    if (g.box) {
      const r = document.createElementNS(SVG_NS, 'rect');
      r.setAttribute('x', String(X(g.box.x)));
      r.setAttribute('y', String(Y(g.box.y)));
      r.setAttribute('width', String(Math.max(2, g.box.width * this.graph.view.scale)));
      r.setAttribute('height', String(Math.max(2, g.box.height * this.graph.view.scale)));
      r.setAttribute('class', 'rd-suggest-ghost');
      return r;
    }
    const p = document.createElementNS(SVG_NS, 'polyline');
    p.setAttribute('points', (g.line ?? []).map((q) => `${X(q.x)},${Y(q.y)}`).join(' '));
    p.setAttribute('class', 'rd-suggest-ghost rd-suggest-ghost-line');
    return p;
  }

  private clearGhosts(): void {
    this.ghosts.replaceChildren();
    this.ghosts.remove();
  }

  private apply(s: Suggestion): void {
    const graph = this.graph;
    const restoreFocus = this.hasFocus();
    this.hide();
    try {
      // the drawing is the hovered one: any model change hides the bar
      const cells = s.apply(graph);
      if (cells.length === 0 && !s.opensDialog) globalNotificationManager.warning(`${s.label}: nothing to add here any more`);
    } catch (error) {
      console.error('[suggestions] apply failed', s.id, error);
      globalNotificationManager.error(`${s.label} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (restoreFocus && !s.opensDialog) graph.container.focus({ preventScroll: true });
  }

  private onKey(evt: KeyboardEvent): void {
    const buttons = Array.from(this.el.querySelectorAll<HTMLButtonElement>('.rd-suggest-btn'));
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (n: number): void => {
      evt.preventDefault();
      buttons[(n + buttons.length) % buttons.length]?.focus();
    };
    switch (evt.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        focus(i + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        focus(i - 1);
        break;
      case 'Home':
        focus(0);
        break;
      case 'End':
        focus(buttons.length - 1);
        break;
      case 'Escape':
        evt.preventDefault();
        evt.stopPropagation();
        this.hide();
        this.graph.container.focus({ preventScroll: true });
        break;
      default:
        break;
    }
  }

  hide(): void {
    this.token++;
    this.clearGhosts();
    this.el.remove();
    this.shownCell = null;
  }

  destroy(): void {
    this.hide();
  }
}

export function createSuggestionBar(graph: Graph): SuggestionBar {
  return new Bar(graph);
}
