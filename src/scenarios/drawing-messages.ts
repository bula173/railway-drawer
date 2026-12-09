/**
 * @file drawing-messages.ts
 * @brief A message of the step's sequence diagram shown on the drawing of the scenario view: a dot with
 *        the message text runs from the sender to the receiver along the link that joins them (the radio
 *        link TR1–RBC1, the RBC–IXL line, …), else straight between the two. The systems are found by
 *        the participant's name: a railway object ID in it ("TR1 (OBU)" -> train TR1), else a shape whose
 *        text is the name ("Interlocking"). Drawn in the view's overlay pane (GraphOverlay): not part of
 *        the model, nothing saved. Pure lookups are exported for tests.
 */
import type { Cell, Graph, GraphDataModel } from '@maxgraph/core';
import { GraphOverlay, svgEl } from '../railway/graph-overlay';
import { isElementValue, readObjectId } from '../railway/object-data';
import type { PlayedMessage } from './uml-playback';

export interface Pt {
  x: number;
  y: number;
}

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** The text a shape shows (placeholders filled, HTML tags dropped); layout-lint's is not used: it stays out of the main chunk. */
export function shownText(cell: Cell): string {
  const value = cell.getValue() as unknown;
  let label: string;
  if (isElementValue(value)) {
    label = value.getAttribute('label') ?? '';
    if (value.getAttribute('placeholders') === '1') label = label.replace(/%([A-Za-z0-9_]+)%/g, (_m, name: string) => value.getAttribute(name) ?? '');
  } else label = typeof value === 'string' ? value : '';
  return label.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

/** The drawn system a participant names (name and alias of the sequence diagram); null when none matches. */
export function findParticipantCell(model: GraphDataModel, name: string, alias = ''): Cell | null {
  const vertices = Object.values(model.cells ?? {}).filter((c) => c.isVertex() && c.isVisible());
  const words = new Set(
    `${name} ${alias}`
      .split(/[^\p{L}\p{N}_.-]+/u)
      .map((w) => w.toUpperCase())
      .filter(Boolean)
  );
  // 1. a railway object whose ID is a word of the name ("TR1 (OBU)", "RBC1")
  const byId = vertices.find((c) => {
    const id = readObjectId(c).toUpperCase();
    return id !== '' && words.has(id);
  });
  if (byId) return byId;
  // 2. a shape whose text is the name, then one whose text contains it (never an overlay text)
  const wanted = [norm(name), norm(alias)].filter((w) => w.length >= 2);
  const texts = vertices.filter((c) => !String(c.getId()).startsWith('rd-')).map((c) => ({ c, text: norm(shownText(c)) })).filter((x) => x.text);
  return texts.find((x) => wanted.includes(x.text))?.c ?? texts.find((x) => wanted.some((w) => x.text.includes(w) || w.includes(x.text)))?.c ?? null;
}

const within = (cell: Cell | null, ancestor: Cell): boolean => {
  for (let c = cell; c; c = c.getParent()) if (c === ancestor) return true;
  return false;
};

/** An edge joining a and b (either way, also from a child of one of them). */
export function linkBetween(model: GraphDataModel, a: Cell, b: Cell): { edge: Cell; reversed: boolean } | null {
  for (const edge of Object.values(model.cells ?? {})) {
    if (!edge.isEdge() || !edge.isVisible()) continue;
    const s = edge.getTerminal(true);
    const t = edge.getTerminal(false);
    if (within(s, a) && within(t, b)) return { edge, reversed: false };
    if (within(s, b) && within(t, a)) return { edge, reversed: true };
  }
  return null;
}

/** Point at fraction f (0..1) of the length of a polyline. */
export function pointAlong(pts: readonly Pt[], f: number): Pt {
  if (pts.length === 1) return pts[0];
  const lens = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
  let rest = Math.max(0, Math.min(1, f)) * lens.reduce((a, b) => a + b, 0);
  for (let i = 0; i < lens.length; i++) {
    if (rest <= lens[i] || i === lens.length - 1) {
      const k = lens[i] === 0 ? 0 : Math.min(1, rest / lens[i]);
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * k, y: pts[i].y + (pts[i + 1].y - pts[i].y) * k };
    }
    rest -= lens[i];
  }
  return pts[pts.length - 1];
}

/** Shows played messages on the view graph. */
export class DrawingMessages {
  private overlay: GraphOverlay | null = null;
  private frame = 0;

  constructor(private readonly graph: Graph) {}

  /** The path (graph coordinates) a message takes from `from` to `to`; null when a system is not drawn. */
  path(message: PlayedMessage): Pt[] | null {
    const model = this.graph.getDataModel();
    const a = findParticipantCell(model, message.from, message.fromId);
    const b = findParticipantCell(model, message.to, message.toId);
    if (!a || !b || a === b) return null;
    const view = this.graph.view;
    const toGraph = (p: { x: number; y: number }): Pt => ({ x: p.x / view.scale - view.translate.x, y: p.y / view.scale - view.translate.y });
    const link = linkBetween(model, a, b);
    const pts = link ? (view.getState(link.edge)?.absolutePoints ?? []).filter((p): p is NonNullable<typeof p> => !!p).map(toGraph) : [];
    if (pts.length >= 2) return link!.reversed ? pts.reverse() : pts;
    const sa = view.getState(a);
    const sb = view.getState(b);
    if (!sa || !sb) return null;
    return [toGraph({ x: sa.getCenterX(), y: sa.getCenterY() }), toGraph({ x: sb.getCenterX(), y: sb.getCenterY() })];
  }

  /** Runs a dot with the message text along its path over `durationMs`; false when it cannot be shown. */
  show(message: PlayedMessage, durationMs: number): boolean {
    this.clear();
    const pts = this.path(message);
    if (!pts || typeof requestAnimationFrame !== 'function') return false;
    this.overlay ??= new GraphOverlay(this.graph, 'rd-scn-msg-overlay');
    // the overlay is in graph units (scaled with the zoom): the dot and the text keep their screen size
    const k = 1 / Math.max(0.05, this.graph.view.scale);
    const route = svgEl('polyline', { class: 'rd-scn-msg-route', points: pts.map((p) => `${p.x},${p.y}`).join(' '), 'stroke-width': 4 * k });
    const dot = svgEl('circle', { class: 'rd-scn-msg-dot', r: 5 * k, cx: pts[0].x, cy: pts[0].y, 'stroke-width': 1.5 * k });
    const text = message.label.length > 60 ? `${message.label.slice(0, 57)}…` : message.label;
    const label = svgEl('text', { class: 'rd-scn-msg-label', x: pts[0].x + 8 * k, y: pts[0].y - 8 * k, 'font-size': 11 * k, 'stroke-width': 3 * k });
    label.textContent = text;
    this.overlay.set([route, dot, label]);
    this.overlay.group.setAttribute('data-message', message.label);
    const t0 = performance.now();
    const tick = (now: number): void => {
      const f = Math.min(1, (now - t0) / Math.max(1, durationMs));
      const p = pointAlong(pts, f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2);
      dot.setAttribute('cx', String(p.x));
      dot.setAttribute('cy', String(p.y));
      label.setAttribute('x', String(p.x + 8 * k));
      label.setAttribute('y', String(p.y - 8 * k));
      this.frame = f < 1 ? requestAnimationFrame(tick) : 0;
    };
    this.frame = requestAnimationFrame(tick);
    return true;
  }

  clear(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.overlay?.clear();
    this.overlay?.group.removeAttribute('data-message');
  }

  destroy(): void {
    this.clear();
    this.overlay?.destroy();
    this.overlay = null;
  }
}
