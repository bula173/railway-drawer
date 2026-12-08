/**
 * @file auto-occupancy.ts
 * @brief Auto-occupy under trains, the lazy logic (auto-occupancy-hook.ts runs it inside the edit
 *        that moved a train or a track section, so the move and the occupancy are one undo step).
 *
 * - Under a train: a track section whose line runs under the train's base line (each sample of the
 *   base line counts for its nearest section line, so a parallel track is not taken; the overlap
 *   must be at least MIN_OVERLAP drawing units), or whose km range the train's km extent covers
 *   (front rdKm, rdLength / 200 m, rdDirection, rdTrackId: sectionsUnderStandingTrains).
 * - A section under a train that is not occupied / disturbed becomes occupied and remembers its
 *   previous state in `rdAutoOccupied` (AUTO_OCCUPIED_ATTR; `none` = no state).
 * - A section with that marker that no train covers any more gets its previous state back (free,
 *   reserved, …) and loses the marker. Sections occupied by hand (no marker) are never freed.
 * - A section whose state was changed while it had the marker (by hand, by a route command) only
 *   loses the marker.
 * - `adopt` (the edit set section states itself, e.g. MCP set_states follow): no state changes;
 *   occupied sections under a train get the marker (`none`), so a later drag frees them.
 * - A moved train that carries a km (rdKm) gets rdKm / rdTrackId from its new drawn position on
 *   the nearest track with a km scale (front = the end in its direction), unless the edit set them.
 */
import type { Cell, Graph, GraphDataModel } from '@maxgraph/core';
import { formatStoredNumber } from './catalogue';
import { absoluteBounds, projectOnPolyline, trackPolyline } from './geometry';
import type { Pt } from './geometry';
import { KM_DISTANCE, kmAtPoint, kmScaleOf, roundKm } from './km';
import type { KmScale } from './km';
import { allCells, getCellKind, readAttr, setRailwayData } from './object-data';
import { TRAIN_SECTION_DISTANCE, applyObjectStates, readStates, sectionsUnderStandingTrains } from './state-apply';
import type { StateItem } from './state-apply';
import { AUTO_OCCUPIED_ATTR } from './states';
import { projectPoint } from './topology';
import { collectObjects } from './validation';
import type { RailObject } from './validation';
import type { AutoOccupancyMode, AutoOccupancyTrigger } from './auto-occupancy-hook';

export { AUTO_OCCUPIED_ATTR };

/** Least overlap (drawing units) of a train's base line with a section line for the section to count. */
export const MIN_OVERLAP = 5;
/** Spacing (drawing units) of the samples along the train's base line. */
const SAMPLE_STEP = 2.5;
/** Section lines shorter than this are TC markers, not sections. */
const MIN_SECTION_LENGTH = 15;
/** Marker value for "no state before". */
const NO_STATE = 'none';

interface SectionLine {
  cell: Cell;
  line: Pt[];
  length: number;
}

function sectionLines(cells: readonly Cell[]): SectionLine[] {
  const out: SectionLine[] = [];
  for (const cell of cells) {
    if (getCellKind(cell) !== 'trackSection') continue;
    const line = trackPolyline(cell);
    if (!line || line.length < 2) continue;
    const length = line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - line[i].x, p.y - line[i].y), 0);
    if (length >= MIN_SECTION_LENGTH) out.push({ cell, line, length });
  }
  return out;
}

/**
 * The sections under a train's drawn base line: every sample counts for the nearest section line
 * it projects inside of (within TRAIN_SECTION_DISTANCE); a section needs MIN_OVERLAP of them.
 */
export function sectionsUnderDrawnTrain(train: Cell, lines: readonly SectionLine[]): Cell[] {
  const b = absoluteBounds(train);
  if (!b || lines.length === 0) return [];
  const steps = Math.max(1, Math.ceil(b.width / SAMPLE_STEP));
  const span = new Map<SectionLine, { lo: number; hi: number }>();
  for (let i = 0; i <= steps; i++) {
    const p = { x: b.x + (b.width * i) / steps, y: b.y + b.height };
    let best: { s: SectionLine; along: number; distance: number } | null = null;
    for (const s of lines) {
      const pr = projectOnPolyline(p, s.line);
      if (pr.distance > TRAIN_SECTION_DISTANCE || pr.along <= 0.5 || pr.along >= s.length - 0.5) continue;
      if (!best || pr.distance < best.distance) best = { s, along: pr.along, distance: pr.distance };
    }
    if (!best) continue;
    const r = span.get(best.s);
    if (r) {
      r.lo = Math.min(r.lo, best.along);
      r.hi = Math.max(r.hi, best.along);
    } else span.set(best.s, { lo: best.along, hi: best.along });
  }
  const need = Math.min(MIN_OVERLAP, b.width / 2);
  return [...span].filter(([, r]) => r.hi - r.lo >= need - 1e-6).map(([s]) => s.cell);
}

/** Every section a train covers: drawn position and km extent. */
export function sectionsUnderAllTrains(graph: Graph): Set<Cell> {
  const cells = allCells(graph.getDataModel());
  const lines = sectionLines(cells);
  const out = sectionsUnderStandingTrains(graph);
  for (const t of cells) {
    if (getCellKind(t) !== 'train') continue;
    for (const s of sectionsUnderDrawnTrain(t, lines)) out.add(s);
  }
  return out;
}

/** The state changes of one pass (nothing is changed here). */
export function planAutoOccupancy(graph: Graph, mode: AutoOccupancyMode): StateItem[] {
  const under = sectionsUnderAllTrains(graph);
  const items: StateItem[] = [];
  for (const cell of allCells(graph.getDataModel())) {
    if (getCellKind(cell) !== 'trackSection') continue;
    const state = readStates(cell).state;
    const marker = readAttr(cell, AUTO_OCCUPIED_ATTR).trim();
    if (under.has(cell)) {
      if (state === 'occupied') {
        if (!marker && mode === 'adopt') items.push({ cell, change: { attrs: { [AUTO_OCCUPIED_ATTR]: NO_STATE } } });
      } else if (marker) {
        // changed while auto-occupied (by hand, a route command): no longer the train's
        items.push({ cell, change: { attrs: { [AUTO_OCCUPIED_ATTR]: null } } });
      } else if (mode === 'run' && state !== 'disturbed') {
        items.push({ cell, change: { state: 'occupied', attrs: { [AUTO_OCCUPIED_ATTR]: state || NO_STATE } } });
      }
    } else if (marker) {
      if (state === 'occupied' && mode === 'run') {
        items.push({ cell, change: { state: marker === NO_STATE ? null : marker, attrs: { [AUTO_OCCUPIED_ATTR]: null } } });
      } else if (state !== 'occupied') {
        items.push({ cell, change: { attrs: { [AUTO_OCCUPIED_ATTR]: null } } });
      }
    }
  }
  return items;
}

/**
 * rdKm / rdTrackId of moved trains that carry a km, from their drawn position: the track (kind
 * track, with km start / end) named by rdTrackId when it lies under the train, else the nearest
 * one; the front is the end with the higher km for nominal, the lower one for reverse.
 */
export function refreshTrainKm(model: GraphDataModel, trains: readonly Cell[]): Cell[] {
  const moving = trains.filter((t) => model.contains(t) && readAttr(t, 'rdKm').trim() !== '');
  if (moving.length === 0) return [];
  const tracks: Array<{ o: RailObject; scale: KmScale }> = [];
  for (const o of collectObjects(model)) {
    const scale = o.kind.id === 'track' ? kmScaleOf(o) : null;
    if (scale) tracks.push({ o, scale });
  }
  const changed: Cell[] = [];
  for (const train of moving) {
    const b = absoluteBounds(train);
    if (!b) continue;
    const left = { x: b.x, y: b.y + b.height };
    const right = { x: b.x + b.width, y: b.y + b.height };
    const mid = { x: b.x + b.width / 2, y: b.y + b.height };
    const named = readAttr(train, 'rdTrackId').trim().toUpperCase();
    const near = tracks.map((t) => ({ t, d: projectPoint(mid, t.scale.line).distance })).filter((x) => x.d <= KM_DISTANCE);
    const best = near.find((x) => named !== '' && x.t.o.id.toUpperCase() === named) ?? near.sort((x, y) => x.d - y.d)[0];
    if (!best) continue;
    const a = kmAtPoint(best.t.scale, left);
    const c = kmAtPoint(best.t.scale, right);
    if (a === null || c === null) continue;
    const front = readAttr(train, 'rdDirection') === 'reverse' ? Math.min(a, c) : Math.max(a, c);
    const km = formatStoredNumber(roundKm(front));
    const attrs: Record<string, string> = {};
    if (km !== readAttr(train, 'rdKm').trim()) attrs.rdKm = km;
    if (best.t.o.id && best.t.o.id !== readAttr(train, 'rdTrackId').trim()) attrs.rdTrackId = best.t.o.id;
    if (Object.keys(attrs).length > 0) changed.push(...setRailwayData(model, [train], { attrs }));
  }
  return changed;
}

/** One pass, inside the caller's edit (auto-occupancy-hook.ts) or as its own edit. Returns the changed cells. */
export function runAutoOccupancy(graph: Graph, trigger: AutoOccupancyTrigger): Cell[] {
  const model = graph.getDataModel();
  const changed: Cell[] = [];
  model.beginUpdate();
  try {
    if (trigger.mode === 'run') changed.push(...refreshTrainKm(model, trigger.movedTrains));
    changed.push(...applyObjectStates(graph, planAutoOccupancy(graph, trigger.mode)));
  } finally {
    model.endUpdate();
  }
  return changed;
}
