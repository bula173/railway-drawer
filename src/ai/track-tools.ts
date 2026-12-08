/**
 * @file track-tools.ts
 * @brief place_on_track: trackside items that are not Railway Script objects (platforms, km posts,
 *        speed / gradient boards, bridges, tunnels, labels) placed from the Track layout / PKP
 *        library at a km (or a km span) of a drawn track, above or below it, so the caller never
 *        computes coordinates. Each placed cell remembers its anchor (rdAnchor* attributes):
 *        get_drawing lists them as `trackside`, and placing the same id again re-places it (upsert).
 */
import type { Cell } from '@maxgraph/core';
import { kmScaleOf, formatChainage } from '../railway/km';
import type { KmScale } from '../railway/km';
import type { Pt } from '../railway/geometry';
import { collectObjects } from '../railway/validation';
import { parseNumber } from '../railway/catalogue';
import { absoluteBounds, edgePolyline } from '../railway/geometry';
import { displayedLabel, edgeLabelBox, styleOf, vertexLabelBox } from '../railway/layout-lint';
import { withAttribute } from './cell-tools';
import type { PaletteCells } from './cell-tools';
import { prepareLibraryCells, resolveLibraryShape } from './library-tools';
import { fail, findObject, ok } from './tool-kit';
import type { Executor, Input } from './tool-kit';

export const TRACKSIDE_TYPES = ['platform', 'kmPost', 'speedBoard', 'gradientBoard', 'bridge', 'tunnel', 'label', 'other'] as const;

/** Default library shape (Track layout titles) and side per type. */
const DEFAULTS: Record<string, { shape: string; side: 'above' | 'below' }> = {
  platform: { shape: 'Platform', side: 'below' },
  kmPost: { shape: 'km Post', side: 'below' },
  speedBoard: { shape: 'Speed Board', side: 'above' },
  gradientBoard: { shape: 'Gradient Board Up', side: 'above' },
  bridge: { shape: 'Bridge', side: 'below' },
  tunnel: { shape: 'Tunnel', side: 'above' },
  label: { shape: 'text;html=1;align=center;verticalAlign=middle;whiteSpace=wrap;fontSize=10;', side: 'above' },
  other: { shape: 'Rectangle', side: 'above' },
};

const ANCHOR = { id: 'rdAnchorId', type: 'rdAnchorType', track: 'rdAnchorTrack', at: 'rdAnchorKm', from: 'rdAnchorFrom', to: 'rdAnchorTo', side: 'rdAnchorSide' } as const;

/** The anchor of a placed trackside cell, or null. */
export function readAnchor(cell: Cell): Record<string, unknown> | null {
  const v = cell.getValue();
  if (!(v instanceof Element) || !v.getAttribute(ANCHOR.id)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, attr] of Object.entries(ANCHOR)) {
    const raw = v.getAttribute(attr);
    if (raw === null || raw === '') continue;
    out[key] = key === 'at' || key === 'from' || key === 'to' ? Number(raw) : raw;
  }
  const label = v.getAttribute('label');
  if (label) out.label = label;
  return out;
}

/** Point of the track's centre line at `km` (clamped to the track). */
function pointAtKm(scale: KmScale, km: number): Pt {
  const span = scale.kmEnd - scale.kmStart;
  const t = span === 0 ? 0 : Math.max(0, Math.min(1, (km - scale.kmStart) / span));
  let rest = t * scale.length;
  for (let i = 1; i < scale.line.length; i++) {
    const a = scale.line[i - 1];
    const b = scale.line[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (rest <= len || i === scale.line.length - 1) {
      const f = len === 0 ? 0 : Math.min(1, rest / len);
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
    rest -= len;
  }
  return scale.line[0];
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Boxes of the railway symbols and their ID labels (what a trackside item must not cover). */
function railwayBoxes(objects: ReturnType<typeof collectObjects>, extra: Box[] = []): Box[] {
  const out: Box[] = [...extra];
  for (const o of objects) {
    if (o.cell.isEdge()) {
      const pts = edgePolyline(o.cell);
      if (!pts || pts.length < 2) continue;
      const text = displayedLabel(o.cell);
      const g = o.cell.getGeometry();
      if (text) out.push(edgeLabelBox(pts, styleOf(o.cell), text, { x: g?.relative ? Number(g.x) || 0 : 0, offset: { x: Number(g?.offset?.x) || 0, y: Number(g?.offset?.y) || 0 } }));
      // a points leg runs diagonally away from the track: small boxes along it
      if (o.kind.id === 'points') {
        for (let i = 1; i < pts.length; i++) {
          const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
          for (let d = 0; d <= len; d += 6) {
            const f = len ? d / len : 0;
            out.push({ x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f - 2, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f - 2, w: 4, h: 4 });
          }
        }
      }
      continue;
    }
    if (!o.cell.isVertex()) continue;
    const b = absoluteBounds(o.cell);
    if (!b) continue;
    const box = { x: b.x, y: b.y, w: b.width, h: b.height };
    out.push(box);
    const text = displayedLabel(o.cell);
    if (text) out.push(vertexLabelBox(box, styleOf(o.cell), text));
  }
  return out;
}

/**
 * Gap from the track line to an item of width `w` at `x` on `side` that clears the symbols and
 * labels standing there (signals beside the track, their IDs): at least `min`, at most `max`.
 */
export function clearGap(boxes: Box[], x: number, w: number, trackY: number, side: 'above' | 'below', min = 10, max = 34): number {
  let gap = min;
  for (const b of boxes) {
    if (b.x > x + w + 3 || b.x + b.w < x - 3) continue;
    const near = side === 'below' ? b.y + b.h - trackY : trackY - b.y;
    const start = side === 'below' ? b.y - trackY : trackY - (b.y + b.h);
    // only what stands on this side, next to the track
    if (near <= 0 || start > max) continue;
    gap = Math.max(gap, near + 3);
  }
  return Math.min(gap, max + 20);
}

/** Whether an item (and its text band) at `gap` on `side` would cover a symbol or label. */
export function itemBlocked(boxes: Box[], x: number, w: number, trackY: number, side: 'above' | 'below', gap: number, h: number, textBand = 14): boolean {
  const y0 = side === 'below' ? trackY + gap : trackY - gap - h - textBand;
  const box = { x: x - 4, y: y0, w: w + 8, h: h + textBand };
  return boxes.some((b) => b.x < box.x + box.w && box.x < b.x + b.w && b.y < box.y + box.h && box.y < b.y + b.h);
}

const km = (v: unknown): number | null => (typeof v === 'number' ? v : typeof v === 'string' ? parseNumber(v, 'km') : null);

export const makePlaceOnTrack = (palette: PaletteCells): Executor => async (target, input) => {
  const graph = target.graph;
  const model = graph.getDataModel();
  const items = (input.items as Input[] | undefined) ?? [];
  const remove = ((input.remove as unknown[] | undefined) ?? []).map((x) => String(x).toUpperCase());
  if (items.length === 0 && remove.length === 0) fail('give items (and/or remove)');
  const objects = collectObjects(model);
  const placed = new Map<string, Cell[]>();
  for (const cell of Object.values(model.cells ?? {})) {
    const id = cell.getParent()?.getParent() === model.getRoot() ? readAnchor(cell)?.id : undefined;
    if (typeof id === 'string') placed.set(id.toUpperCase(), [...(placed.get(id.toUpperCase()) ?? []), cell]);
  }
  // resolve everything first: a failed call changes nothing
  const plans: Array<{ item: Input; cells: Cell[]; box: { x: number; y: number; w: number; h: number }; warnings: string[] }> = [];
  const warnings: string[] = [];
  let boxes: Box[] | undefined;
  // trackside items already drawn (not re-placed by this call) are obstacles too
  const replacing = new Set([...remove, ...items.map((i) => String(i.id ?? '').toUpperCase())]);
  const keptItems: Box[] = [];
  for (const [id, cells] of placed) {
    if (replacing.has(id)) continue;
    for (const c of cells) {
      const b = c.isVertex() ? absoluteBounds(c) : null;
      if (b) keptItems.push({ x: b.x, y: b.y, w: b.width, h: b.height });
    }
  }
  for (const item of items) {
    const id = String(item.id ?? '').trim();
    if (!id) fail('every item needs an id (e.g. "P1", "KM12")');
    const type = typeof item.type === 'string' ? item.type : 'other';
    const track = findObject(objects, String(item.track ?? ''), 'track')[0] ?? fail(`item ${id}: track "${String(item.track ?? '')}" not found (track ids: ${objects.filter((o) => o.kind.id === 'track').map((o) => o.id).join(', ') || 'none — draw the layout with apply_railway_script first'})`);
    const scale = kmScaleOf(track) ?? fail(`item ${id}: track ${track.id} has no km range`);
    const at = km(item.at);
    const from = km(item.from);
    const to = km(item.to);
    if (at === null && (from === null || to === null)) fail(`item ${id}: give at (km) or from + to (km)`);
    const lo = Math.min(scale.kmStart, scale.kmEnd);
    const hi = Math.max(scale.kmStart, scale.kmEnd);
    for (const k of [at, from, to]) if (k !== null && (k < lo - 1e-9 || k > hi + 1e-9)) warnings.push(`${id}: km ${k} is outside track ${track.id} (${lo}–${hi}); clamped`);
    const def = DEFAULTS[type] ?? DEFAULTS.other;
    const hit = await resolveLibraryShape(target, typeof item.shape === 'string' && item.shape ? item.shape : def.shape, typeof item.shape === 'string' && item.shape ? undefined : type === 'label' || type === 'other' ? undefined : 'track-layout');
    if (!hit) fail(`item ${id}: unknown shape "${String(item.shape ?? def.shape)}"`);
    const entry = hit!.entry;
    const cells = palette.createCellsForEntry(entry);
    if (cells.length === 0) fail(`item ${id}: shape ${entry.title} has no cells`);
    const clones = palette.cloneWithTerminals(graph, cells);
    prepareLibraryCells(model, clones, entry);
    const top = clones[0];
    const label = typeof item.label === 'string' ? item.label : type === 'kmPost' && at !== null ? formatChainage(at) : type === 'platform' ? id : undefined;
    // a board drawn as a group (post + face): the text goes on the face (its "80"), not on the group
    const face = (top.getChildren?.() ?? []).find((c) => c.isVertex() && typeof c.getValue() === 'string' && String(c.getValue()).trim() !== '');
    if (label !== undefined && face) face.setValue(label);
    else if (label !== undefined && (typeof top.getValue() === 'string' || top.getValue() === null || top.getValue() instanceof Element)) {
      top.setValue(top.getValue() instanceof Element ? withAttribute(top.getValue(), 'label', label) : label);
    }
    let value: unknown = top.getValue();
    const attrs: Record<string, string> = { [ANCHOR.id]: id, [ANCHOR.type]: type, [ANCHOR.track]: track.id, [ANCHOR.side]: String(item.side ?? def.side) };
    if (at !== null) attrs[ANCHOR.at] = String(at);
    else {
      attrs[ANCHOR.from] = String(from);
      attrs[ANCHOR.to] = String(to);
    }
    for (const [k, v] of Object.entries(attrs)) value = withAttribute(value, k, v);
    top.setValue(value);
    const geo = top.getGeometry()!;
    let side: 'above' | 'below' = item.side === 'above' || item.side === 'below' ? item.side : def.side;
    let x: number;
    let w = geo.width;
    const h = geo.height;
    let y: number;
    // no offset given: clear of the signals / IDs standing beside the track there
    const gapAt = (gx: number, gw: number, ty: number): number => (typeof item.offset === 'number' ? item.offset : clearGap((boxes ??= railwayBoxes(objects, keptItems)), gx, gw, ty, side));
    if (at !== null) {
      const p = pointAtKm(scale, at);
      x = p.x - w / 2;
      let gap = gapAt(x, w, p.y);
      // side not given and this side is crowded (signals / IDs): the other side when it is freer
      const all = (boxes ??= railwayBoxes(objects, keptItems));
      if (item.side === undefined && typeof item.offset !== 'number' && (gap > 10 || itemBlocked(all, x, w, p.y, side, gap, h))) {
        const other = side === 'above' ? 'below' : 'above';
        const g2 = clearGap(all, x, w, p.y, other);
        const blockedHere = itemBlocked(all, x, w, p.y, side, gap, h);
        const blockedThere = itemBlocked(all, x, w, p.y, other, g2, h);
        if ((g2 < gap && !blockedThere) || (blockedHere && !blockedThere)) {
          side = other;
          gap = g2;
        }
      }
      if (item.side !== undefined && itemBlocked(all, x, w, p.y, side, gap, h)) {
        warnings.push(`${item.id ?? type}: the ${side} side is crowded there (signals / IDs); leave out side to let place_on_track choose the freer side`);
      }
      y = side === 'above' ? p.y - gap - h : p.y + gap;
    } else {
      const a = pointAtKm(scale, from!);
      const b = pointAtKm(scale, to!);
      x = Math.min(a.x, b.x);
      w = Math.max(4, Math.abs(b.x - a.x));
      const ty = side === 'above' ? Math.min(a.y, b.y) : Math.max(a.y, b.y);
      const gap = gapAt(x, w, ty);
      y = side === 'above' ? ty - gap - h : ty + gap;
    }
    if (side !== (item.side ?? def.side)) top.setValue(withAttribute(top.getValue(), ANCHOR.side, side));
    // a km post above the track: its chainage above the post, not down on the track
    if (type === 'kmPost' && side === 'above') {
      const st = top.getStyle() as unknown;
      if (st && typeof st === 'object') Object.assign(st as Record<string, unknown>, { verticalLabelPosition: 'top', verticalAlign: 'bottom' });
      else if (typeof st === 'string') top.setStyle(`${st.replace(/;?$/, ';')}verticalLabelPosition=top;verticalAlign=bottom;` as never);
    }
    plans.push({ item, cells: clones, box: { x, y, w, h }, warnings: [] });
    // the next items of this call keep clear of this one (and of its text: chainage, label)
    (boxes ??= railwayBoxes(objects, keptItems)).push({ x: x - 2, y: side === 'above' ? y - 14 : y, w: w + 4, h: h + 14 });
  }
  const ids: Array<Record<string, unknown>> = [];
  const removed: string[] = [];
  model.beginUpdate();
  try {
    const toRemove: Cell[] = [];
    for (const id of new Set([...remove, ...items.map((i) => String(i.id).toUpperCase())])) {
      const old = placed.get(id);
      if (old) {
        toRemove.push(...old);
        if (remove.includes(id)) removed.push(id);
      }
    }
    if (toRemove.length > 0) graph.removeCells(toRemove, true);
    for (const { item, cells, box } of plans) {
      const inserted = graph.addCells(cells, graph.getDefaultParent(), null, null, null);
      const top = inserted[0];
      const geo = top.getGeometry()!.clone();
      const dx = box.x - geo.x;
      const dy = box.y - geo.y;
      geo.x = box.x;
      geo.y = box.y;
      if (box.w !== geo.width && top.getChildCount() === 0) geo.width = box.w;
      model.setGeometry(top, geo);
      for (const extra of inserted.slice(1)) {
        const g = extra.getGeometry()?.clone();
        if (g) {
          g.translate(dx, dy);
          model.setGeometry(extra, g);
        }
      }
      ids.push({ id: String(item.id), cell: top.getId(), x: Math.round(box.x), y: Math.round(box.y), w: Math.round(geo.width), h: Math.round(geo.height) });
    }
  } finally {
    model.endUpdate();
  }
  return ok(`Placed ${ids.length} trackside item(s)${removed.length ? `, removed ${removed.length}` : ''}`, { placed: ids, ...(removed.length ? { removed } : {}), ...(warnings.length ? { warnings } : {}) });
};
