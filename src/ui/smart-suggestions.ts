/**
 * @file smart-suggestions.ts
 * @brief Smart suggestions, the eager part: View > Smart Suggestions (persisted, default on) and a
 *        per-tab pointer-rest watcher. When the pointer rests SUGGESTION_DELAY on a railway object
 *        the rules know (signal, balise group, train, points, track, track section), the bar chunk
 *        (smart-suggestions-bar.ts + the engine src/railway/suggestions) is loaded on first use and
 *        shows what can be created next. Complements the hover arrows (never replaces them): the
 *        bar sits outside the object, its arrows and its problem badge. Hidden on mouse down (drag
 *        start), zoom / scroll, Escape, edit start, model changes and when the pointer leaves the
 *        object and the bar. docs/architecture/suggestions.md
 */
import { InternalEvent } from '@maxgraph/core';
import type { Cell, Graph, InternalMouseEvent } from '@maxgraph/core';
import { readItem, writeItem } from '../core/safe-storage';
import { STORAGE_KEYS } from '../core/storage-keys';

/** Pointer rest before the bar appears (ms; draw.io's tooltips wait about as long). */
export const SUGGESTION_DELAY = 400;
/** A track's bar moves to a new hover point after a rest this far (screen px) from the shown one. */
export const TRACK_MOVE_PX = 40;
/** Kinds the suggestion rules know (src/railway/suggestions/rules.ts; a test keeps them equal). */
export const SUGGESTION_KINDS: ReadonlySet<string> = new Set(['signal', 'baliseGroup', 'train', 'points', 'track', 'trackSection']);

// ---- setting --------------------------------------------------------------------------------

let enabledCache: boolean | null = null;
const enabledListeners = new Set<(on: boolean) => void>();

export function isSmartSuggestionsEnabled(): boolean {
  if (enabledCache === null) {
    try {
      enabledCache = readItem(STORAGE_KEYS.smartSuggestions) !== '0';
    } catch {
      enabledCache = true;
    }
  }
  return enabledCache;
}

export function setSmartSuggestionsEnabled(on: boolean): void {
  enabledCache = on;
  try {
    writeItem(STORAGE_KEYS.smartSuggestions, on ? '1' : '0');
  } catch {
    // storage blocked: this session only
  }
  syncSmartSuggestionsMenu();
  enabledListeners.forEach((listener) => listener(on));
}

/** View > Smart Suggestions check mark. */
export function syncSmartSuggestionsMenu(doc: Document = document): void {
  doc.querySelectorAll('[data-action="toggleSmartSuggestions"]').forEach((item) => item.setAttribute('aria-checked', String(isSmartSuggestionsEnabled())));
}

export function toggleSmartSuggestions(): boolean {
  setSmartSuggestionsEnabled(!isSmartSuggestionsEnabled());
  return isSmartSuggestionsEnabled();
}

/** For tests: re-read the setting. */
export function resetSmartSuggestionsSettingCache(): void {
  enabledCache = null;
}

/** Keymap interceptor: keys typed in the bar stay there (arrows, Enter, Esc; no shell shortcuts). */
export function isSuggestionBarKey(e: KeyboardEvent): boolean {
  return e.target instanceof Element && !!e.target.closest('.rd-suggest-bar');
}

// ---- the lazy bar ---------------------------------------------------------------------------

/** What the bar chunk offers (smart-suggestions-bar.ts). */
export interface SuggestionBar {
  /** Shows the bar for `cell` (the hovered point in graph coordinates); resolves when shown or skipped. */
  show(cell: Cell, point: { x: number; y: number }): Promise<void>;
  hide(): void;
  isVisible(): boolean;
  /** The cell the bar is shown for. */
  cell(): Cell | null;
  /** Screen point (graph container coordinates) of the shown target. */
  anchor(): { x: number; y: number } | null;
  /** Is the container point inside the object + bar area (with a margin)? */
  keepsAlive(x: number, y: number): boolean;
  hasFocus(): boolean;
  destroy(): void;
}

type BarFactory = (graph: Graph) => SuggestionBar;
let factory: Promise<BarFactory> | null = null;
const loadBar = (): Promise<BarFactory> => (factory ??= import('./smart-suggestions-bar').then((m) => m.createSuggestionBar));

/** The railway object a hovered cell belongs to, when the rules know its kind. */
export function suggestionSubject(cell: Cell | null): Cell | null {
  for (let c: Cell | null = cell; c; c = c.getParent()) {
    const v = c.getValue() as { getAttribute?: (name: string) => string | null } | null;
    const kind = v && typeof v.getAttribute === 'function' ? v.getAttribute('rdKind') : null;
    if (kind) return SUGGESTION_KINDS.has(kind) ? c : null;
  }
  return null;
}

/** Per tab: waits for the pointer to rest on a railway object, then shows the bar. */
export class SmartSuggestionsHover {
  private bar: SuggestionBar | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: Cell | null = null;
  private readonly cleanups: Array<() => void> = [];

  constructor(private readonly graph: Graph) {
    this.install();
  }

  isVisible(): boolean {
    return !!this.bar?.isVisible();
  }

  hide(): void {
    this.clearPending();
    this.bar?.hide();
  }

  private clearPending(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }

  private isBlocked(): boolean {
    const graph = this.graph;
    if (!isSmartSuggestionsEnabled() || !graph.isEnabled() || graph.isEditing()) return true;
    const body = typeof document !== 'undefined' ? document.body : null;
    if (body?.classList.contains('rd-scenario-viewing') || body?.classList.contains('rd-train-run-viewing')) return true;
    return !!graph.container.closest('.rd-route-tool-active');
  }

  private onMouseMove(me: InternalMouseEvent): void {
    if (this.graph.isMouseDown) return;
    const evt = me.getEvent();
    if (this.isBlocked() || (evt instanceof PointerEvent && evt.pointerType === 'touch')) {
      this.hide();
      return;
    }
    const x = me.getGraphX();
    const y = me.getGraphY();
    let cell = suggestionSubject(me.getState()?.cell ?? null);
    if (!cell) {
      const at = this.graph.getCellAt(x, y);
      cell = suggestionSubject(at);
    }
    const bar = this.bar;
    if (bar?.isVisible()) {
      if (bar.hasFocus()) return;
      if (cell === bar.cell()) {
        const a = bar.anchor();
        // tracks: a rest elsewhere on the line moves the bar there
        if (cell?.isEdge() && a && Math.hypot(a.x - x, a.y - y) > TRACK_MOVE_PX) this.schedule(cell, x, y);
        else this.clearPending();
        return;
      }
      if (bar.keepsAlive(x, y)) {
        if (cell) this.schedule(cell, x, y);
        else this.clearPending();
        return;
      }
      bar.hide();
    }
    if (cell) this.schedule(cell, x, y);
    else this.clearPending();
  }

  private schedule(cell: Cell, x: number, y: number): void {
    if (this.pending === cell && this.timer && !cell.isEdge()) return;
    this.clearPending();
    this.pending = cell;
    this.timer = setTimeout(() => {
      this.timer = null;
      const next = this.pending;
      this.pending = null;
      if (!next || this.graph.isMouseDown || this.isBlocked()) return;
      const s = this.graph.view.scale;
      const t = this.graph.view.translate;
      const point = { x: x / s - t.x, y: y / s - t.y };
      void loadBar().then((create) => {
        if (this.isBlocked()) return;
        this.bar ??= create(this.graph);
        return this.bar.show(next, point);
      }).catch((error: unknown) => console.error('[suggestions] bar failed', error));
    }, SUGGESTION_DELAY);
  }

  private install(): void {
    const graph = this.graph;
    const listener = {
      mouseDown: () => this.hide(),
      mouseMove: (_sender: unknown, me: InternalMouseEvent) => this.onMouseMove(me),
      mouseUp: () => undefined,
    };
    graph.addMouseListener(listener);
    const hide = (): void => this.hide();
    const model = graph.getDataModel();
    model.addListener(InternalEvent.CHANGE, hide);
    const view = graph.view;
    for (const name of [InternalEvent.SCALE_AND_TRANSLATE, InternalEvent.TRANSLATE, InternalEvent.SCALE]) view.addListener(name, hide);
    graph.addListener(InternalEvent.ESCAPE, hide);
    graph.addListener(InternalEvent.START_EDITING, hide);
    graph.addListener(InternalEvent.ROOT, hide);
    const container = graph.container;
    const onLeave = (evt: MouseEvent): void => {
      if (evt.relatedTarget && container.contains(evt.relatedTarget as Node)) return;
      if (!this.bar?.hasFocus()) this.hide();
    };
    container.addEventListener('scroll', hide);
    container.addEventListener('mouseleave', onLeave);
    const onSetting = (on: boolean): void => {
      if (!on) this.hide();
    };
    enabledListeners.add(onSetting);
    this.cleanups.push(() => {
      graph.removeMouseListener(listener);
      model.removeListener(hide);
      view.removeListener(hide);
      graph.removeListener(hide);
      container.removeEventListener('scroll', hide);
      container.removeEventListener('mouseleave', onLeave);
      enabledListeners.delete(onSetting);
    });
  }

  destroy(): void {
    this.hide();
    this.bar?.destroy();
    this.bar = null;
    this.cleanups.splice(0).forEach((fn) => fn());
  }
}
