/**
 * locate / locateObject on large drawings: the piece-box prefilter finds exactly what the full scan finds, and an
 * object's location is computed once per topology (the route search asks for every signal once per route).
 */
import { describe, expect, it } from 'vitest';
import { Cell, Geometry } from '@maxgraph/core';
import { LOCATE_DISTANCE, locate, locateObject, projectPoint } from '../topology';
import type { TopoLocation, TopoPiece, Topology } from '../topology';
import type { RailObject } from '../validation';

function piece(id: number, line: Array<{ x: number; y: number }>, trackId: string): TopoPiece {
  return { id, a: 0, b: 0, line, length: 0, linkCellId: `c${id}`, linkKind: 'track', linkId: trackId, trackId, sectionId: '' } as unknown as TopoPiece;
}

/** The location as the full scan (no prefilter) finds it. */
function scan(topo: Topology, p: { x: number; y: number }, trackId = ''): TopoLocation | null {
  const want = trackId.toUpperCase();
  let best: TopoLocation | null = null;
  let preferred: TopoLocation | null = null;
  for (const pc of topo.pieces) {
    const pr = projectPoint(p, pc.line);
    if (pr.distance > LOCATE_DISTANCE) continue;
    const loc = { piece: pc.id, along: pr.along, distance: pr.distance, point: pr.point };
    if (!best || pr.distance < best.distance) best = loc;
    if (want && pc.trackId.toUpperCase() === want && (!preferred || pr.distance < preferred.distance)) preferred = loc;
  }
  return preferred ?? best;
}

/** A pseudo-random sequence (repeatable). */
function rng(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
}

function grid(): Topology {
  const pieces: TopoPiece[] = [];
  for (let row = 0; row < 6; row++) {
    for (let i = 0; i < 10; i++) {
      const y = row * 60;
      // straight pieces and some bent ones
      const line = i % 3 === 0 ? [{ x: i * 100, y }, { x: i * 100 + 50, y: y + 25 }, { x: i * 100 + 100, y }] : [{ x: i * 100, y }, { x: i * 100 + 100, y }];
      pieces.push(piece(pieces.length, line, `T${row}`));
    }
  }
  return { nodes: [], pieces, objects: [] };
}

describe('locate', () => {
  it('finds the same piece, along and distance as the full scan (incl. preferred tracks and points out of reach)', () => {
    const topo = grid();
    const random = rng(7);
    for (let i = 0; i < 2000; i++) {
      const p = { x: random() * 1100 - 50, y: random() * 420 - 60 };
      const trackId = i % 4 === 0 ? `T${Math.floor(random() * 6)}` : '';
      expect(locate(topo, p, trackId)).toEqual(scan(topo, p, trackId));
    }
  });
});

describe('locateObject', () => {
  it('locates an object once per topology', () => {
    const topo = grid();
    const cell = new Cell('', new Geometry(140, 50, 20, 20));
    cell.setVertex(true);
    const o = { cell, cellId: 'x', id: 'S1', values: {}, kind: { id: 'signal' } } as unknown as RailObject;
    const first = locateObject(topo, o);
    expect(first?.piece).toBe(locate(topo, { x: 150, y: 60 })?.piece);
    // moved: the same topology keeps its snapshot, a new topology sees the new place
    cell.getGeometry()!.x = 940;
    expect(locateObject(topo, o)).toBe(first);
    expect(locateObject(grid(), o)?.piece).not.toBe(first?.piece);
  });
});
