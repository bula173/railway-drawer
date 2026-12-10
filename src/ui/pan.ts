import { Graph, InternalEvent, PanningHandler, type EventObject, type InternalMouseEvent } from '@maxgraph/core';
import { installOnce } from '../core/install-once';

/** Graphs in Space pan mode (PanController): a left press pans from the press on. */
const PAN_MODE = new WeakSet<Graph>();

/** The tab graph's PanningHandler plugin (created when the graph has none). */
function panningHandlerOf(graph: Graph): PanningHandler {
  return (graph.getPlugin('PanningHandler') as PanningHandler | undefined) ?? new PanningHandler(graph);
}

/**
 * The panning rules below on the graph's PanningHandler plugin (setup-graph.ts installer
 * `panning`; idempotent). Space pan mode is toggled by the tab's PanController.
 */
export function installPanning(graph: Graph): void {
  if (!installOnce(graph, 'panning')) return;
  const handler = panningHandlerOf(graph);
  // draw.io (EditorUi isForcePanningEvent): a plain left drag on the background draws the rubber
  // band, never pans; the right button pans (also over shapes), a right click without a move opens
  // the context menu (context-menu.ts shows it on the release)
  handler.usePopupTrigger = false;
  handler.useLeftButtonForPanning = false;
  handler.panningEnabled = true;
  handler.isPanningTrigger = (): boolean => false;
  // Right press: a panning trigger before any other handler sees it (no selection, no move, no rubber
  // band); panning starts beyond the click tolerance (mouseMove below), so a click is still a click
  graph.addListener(InternalEvent.FIRE_MOUSE_EVENT, (_sender: unknown, eo: EventObject) => {
    const me = eo.getProperty('event') as InternalMouseEvent;
    if (eo.getProperty('eventName') !== InternalEvent.MOUSE_DOWN || me.isConsumed() || handler.active) return;
    const evt = me.getEvent() as MouseEvent;
    if (evt.button !== 2 || !graph.isEnabled()) return;
    handler.start(me);
    me.consume();
  });
  const origForce = handler.isForcePanningEvent.bind(handler);
  handler.isForcePanningEvent = (me: InternalMouseEvent): boolean => {
    const evt = me.getEvent() as MouseEvent;
    if (evt.button === 1) return true;
    if (PAN_MODE.has(graph) && evt.button === 0) return true;
    return origForce(me);
  };
  // A right press starts panning only beyond the click tolerance (graph.tolerance, 4 px; maxGraph
  // uses snapTolerance, 0: a 1 px hand jitter turned the click into a pan)
  const origMove = handler.mouseMove.bind(handler);
  handler.mouseMove = (sender: unknown, me: InternalMouseEvent): void => {
    // (forced panning, Space / middle button, is active from the press on)
    if (handler.panningTrigger && !handler.active) {
      const dx = me.getX() - handler.startX;
      const dy = me.getY() - handler.startY;
      const tol = graph.getEventTolerance();
      if (Math.abs(dx) < tol && Math.abs(dy) < tol) {
        me.consume();
        return;
      }
    }
    origMove(sender as never, me);
  };
  // A pan never ends in a click (which would change the selection), whatever its direction
  const origUp = handler.mouseUp.bind(handler);
  handler.mouseUp = (sender: unknown, me: InternalMouseEvent): void => {
    const panned = handler.active;
    origUp(sender as never, me);
    if (panned) me.consume();
  };
  handler.addListener(InternalEvent.PAN_START, () => graph.container.classList.add('rd-panning'));
  handler.addListener(InternalEvent.PAN_END, () => graph.container.classList.remove('rd-panning'));
  // Some browsers start their own middle-button autoscroll on the press
  graph.container.addEventListener('mousedown', (e) => {
    if (e.button === 1) e.preventDefault();
  });
}

/**
 * Panning like draw.io (the tab graph div is the scroll container, canvas-scroll.ts, so maxGraph's
 * PanningHandler pans with the scrollbars, `useScrollbarsForPanning`):
 * - a plain left drag on the empty background draws the rubber band (RubberBandHandler; Shift or
 *   Ctrl/Cmd+drag adds to the selection, Alt+drag starts it also over a shape), never pans; a click
 *   (a move under graph.tolerance, 4 px) clears the selection;
 * - a right-button drag pans, anywhere (also over shapes; grabbing cursor while panning); a right
 *   click without a move opens the context menu (shown on the release, context-menu.ts);
 * - Space+drag (also over shapes) and middle-button drag pan from the press on ("force panning":
 *   the press is consumed, so it neither selects, moves nor starts a rubber band).
 * A pan never ends in a click.
 */
export class PanController {
  private graph: Graph;
  private isPanMode: boolean = false;
  /** Pan mode chosen on the toolbar (pointer-mode.ts): stays on when Space is released. */
  private sticky = false;

  constructor(graph: Graph) {
    this.graph = graph;
    // Normally done by setupGraph(graph, 'editor'); kept for graphs set up without it (tests)
    installPanning(graph);
  }

  /** Space released outside the window ends pan mode (bound while pan mode is on). */
  private readonly onWindowBlur = (): void => {
    if (this.isPanMode && !this.sticky) this.disablePan();
  };

  /** Whether Space pan mode is on. */
  isPanning(): boolean {
    return this.isPanMode;
  }

  /** Whether pan mode was chosen on the toolbar (Pan pointer), not held by Space. */
  isSticky(): boolean {
    return this.sticky;
  }

  /**
   * Space held = pan mode: the `view.panStart` / `view.panEnd` commands (ui/commands/view.ts); `sticky`:
   * the toolbar's Pan pointer (pointer-mode.ts), on until the Select pointer.
   */
  enablePan(sticky = false): void {
    this.sticky = sticky;
    if (this.isPanMode) return;
    this.isPanMode = true;
    window.addEventListener('blur', this.onWindowBlur);
    PAN_MODE.add(this.graph);
    this.graph.container.classList.add('rd-pan-mode');
  }

  disablePan(): void {
    this.sticky = false;
    this.isPanMode = false;
    window.removeEventListener('blur', this.onWindowBlur);
    PAN_MODE.delete(this.graph);
    this.graph.container.classList.remove('rd-pan-mode');
  }

  /** Leaves pan mode (TabManager.destroyTab). */
  destroy(): void {
    if (this.isPanMode) this.disablePan();
  }
}
