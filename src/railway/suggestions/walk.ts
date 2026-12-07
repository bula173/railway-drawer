/**
 * @file walk.ts
 * @brief Moving along the drawn topology (topology.ts) for the smart suggestions: a cursor on a
 *        piece with a travel direction, walking a distance in metres (the pieces' metres per unit,
 *        else 1 drawing unit = 1 m) through nodes (points: the normal leg, else the straightest
 *        piece), and the railway objects met ahead / in rear with their distance. Pure model code.
 */
import type { Pt } from '../geometry';
import type { Topology, TopoLocation, TopoPiece } from '../topology';
import { directionAt, forwardIsNominal, outgoing, passage, pointAlong } from '../topology';
import type { RailObject } from '../validation';

/** A position on a piece and the travel direction along it (forward = increasing `along`). */
export interface Cursor {
  piece: number;
  along: number;
  forward: boolean;
}

/** One traversed span of a piece. */
export interface WalkStep {
  piece: number;
  from: number;
  to: number;
  forward: boolean;
  /** Metres walked before this span. */
  startM: number;
}

export interface WalkResult {
  cursor: Cursor;
  /** Point reached and the travel direction there (unit vector). */
  point: Pt;
  dir: Pt;
  steps: WalkStep[];
  metres: number;
  /** The walk stopped at a track end (no piece to continue on). */
  end: boolean;
}

/** Metres per drawing unit of a piece (1 when unknown). */
export const metresPerUnit = (p: TopoPiece): number => p.metresPerUnit ?? 1;

/** The cursor at `loc` travelling in the nominal (true) or reverse (false) direction. */
export function cursorAt(topo: Topology, loc: TopoLocation, nominal: boolean): Cursor {
  const piece = topo.pieces[loc.piece];
  return { piece: loc.piece, along: loc.along, forward: forwardIsNominal(piece, loc.along) === nominal };
}

export function turnAround(c: Cursor): Cursor {
  return { ...c, forward: !c.forward };
}

/** Is the travel at the cursor the nominal direction? */
export function cursorIsNominal(topo: Topology, c: Cursor): boolean {
  return forwardIsNominal(topo.pieces[c.piece], c.along) === c.forward;
}

export function cursorPoint(topo: Topology, c: Cursor): { point: Pt; dir: Pt } {
  const piece = topo.pieces[c.piece];
  const d = directionAt(piece.line, c.along);
  return { point: pointAlong(piece.line, c.along), dir: c.forward ? d : { x: -d.x, y: -d.y } };
}

/** The piece a train arriving at `nodeId` on `pieceId` continues on (points: normal first), or null. */
export function continuation(topo: Topology, pieceId: number, nodeId: number): number | null {
  const node = topo.nodes[nodeId];
  if (!node) return null;
  const arrive = outgoing(topo.pieces[pieceId], nodeId);
  let best: number | null = null;
  let bestScore = -Infinity;
  for (const id of node.pieces) {
    if (id === pieceId) continue;
    const pass = passage(topo, nodeId, pieceId, id);
    if (!pass.ok) continue;
    const leave = outgoing(topo.pieces[id], nodeId);
    const score = -(arrive.x * leave.x + arrive.y * leave.y) + (pass.position === 'reverse' ? -1 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

/** Walks `metres` from `start`; stops early at a track end. */
export function walk(topo: Topology, start: Cursor, metres: number): WalkResult {
  let cur: Cursor = { ...start };
  let left = Math.max(0, metres);
  let done = 0;
  const steps: WalkStep[] = [];
  const finish = (end: boolean): WalkResult => ({ cursor: cur, ...cursorPoint(topo, cur), steps, metres: done, end });
  for (let guard = 0; guard < 1000; guard++) {
    const piece = topo.pieces[cur.piece];
    const mpu = metresPerUnit(piece);
    const roomUnits = cur.forward ? piece.length - cur.along : cur.along;
    if (roomUnits * mpu >= left - 1e-9) {
      const du = left / mpu;
      const to = cur.forward ? cur.along + du : cur.along - du;
      steps.push({ piece: piece.id, from: cur.along, to, forward: cur.forward, startM: done });
      done += left;
      cur = { ...cur, along: to };
      return finish(false);
    }
    const to = cur.forward ? piece.length : 0;
    steps.push({ piece: piece.id, from: cur.along, to, forward: cur.forward, startM: done });
    done += roomUnits * mpu;
    left -= roomUnits * mpu;
    const node = cur.forward ? piece.b : piece.a;
    const next = continuation(topo, piece.id, node);
    if (next === null) {
      cur = { ...cur, along: to };
      return finish(true);
    }
    const np = topo.pieces[next];
    const forward = np.a === node;
    cur = { piece: next, along: forward ? 0 : np.length, forward };
  }
  return finish(true);
}

/** An object met on a walk and its distance from the start (metres). */
export interface Met {
  o: RailObject;
  metres: number;
  loc: TopoLocation;
}

/**
 * Objects lying on the pieces walked from `start` within `maxMetres` (strictly ahead: more than
 * `minUnits` drawing units from the start), nearest first.
 */
export function objectsAhead(topo: Topology, located: ReadonlyMap<RailObject, TopoLocation>, start: Cursor, maxMetres: number,
  filter: (o: RailObject) => boolean = () => true, minUnits = 0.5): Met[] {
  const w = walk(topo, start, maxMetres);
  const out: Met[] = [];
  const seen = new Set<RailObject>();
  w.steps.forEach((s, i) => {
    const lo = Math.min(s.from, s.to);
    const hi = Math.max(s.from, s.to);
    const mpu = metresPerUnit(topo.pieces[s.piece]);
    for (const [o, loc] of located) {
      if (loc.piece !== s.piece || seen.has(o) || !filter(o)) continue;
      if (loc.along < lo - 1e-6 || loc.along > hi + 1e-6) continue;
      const du = Math.abs(loc.along - s.from);
      if (i === 0 && du <= minUnits) continue;
      seen.add(o);
      out.push({ o, metres: s.startM + du * mpu, loc });
    }
  });
  return out.sort((a, b) => a.metres - b.metres);
}

/** Section / track boundaries (nodes where the block changes) walked over, metres from the start. */
export function blockBoundaries(topo: Topology, start: Cursor, maxMetres: number): number[] {
  const w = walk(topo, start, maxMetres);
  const out: number[] = [];
  const block = (p: TopoPiece): string => p.sectionId || p.trackId || p.linkId;
  for (let i = 1; i < w.steps.length; i++) {
    const a = topo.pieces[w.steps[i - 1].piece];
    const b = topo.pieces[w.steps[i].piece];
    if (block(a) !== block(b)) out.push(w.steps[i].startM);
  }
  return out;
}
