/**
 * Scenario view motion: the move between two steps (step-transition.ts), the UML messages played one by
 * one (uml-playback.ts, the message groups of plantuml-sequence-svg.ts) and shown on the drawing
 * (drawing-messages.ts), and the timing (motionTimes).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cell, Geometry, GraphDataModel, Point } from '@maxgraph/core';
import { captureGeometries, clipPolyline, curveAt, planTransition } from '../step-transition';
import { messageGroups, playUmlMessages, readMessage } from '../uml-playback';
import { findParticipantCell, linkBetween, pointAlong } from '../drawing-messages';
import { motionTimes } from '../scenario-motion';
import { renderSequenceSvg } from '../../services/plantuml-sequence-svg';

afterEach(() => {
  vi.useRealTimers();
});

describe('clipPolyline / curveAt', () => {
  const curve = [
    { x: 0, y: 10 },
    { x: 100, y: 20 },
    { x: 200, y: 60 },
  ];
  it('cuts a polyline to an x range, interpolating the cut points, either direction', () => {
    expect(clipPolyline(curve, 50, 150)).toEqual([
      { x: 50, y: 15 },
      { x: 100, y: 20 },
      { x: 150, y: 40 },
    ]);
    expect(clipPolyline([...curve].reverse(), 50, 150)).toEqual([
      { x: 150, y: 40 },
      { x: 100, y: 20 },
      { x: 50, y: 15 },
    ]);
    expect(clipPolyline(curve, 300, 400)).toEqual([]);
  });

  it('the extent goes from the old curve to the new one: start with the front, end with the EoA', () => {
    const before = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ];
    const after = [
      { x: 50, y: 5 },
      { x: 300, y: 5 },
    ];
    const start = curveAt(before, after, 0);
    expect(start[0].x).toBe(0);
    expect(start[start.length - 1].x).toBe(100);
    const mid = curveAt(before, after, 0.5);
    expect(mid[0].x).toBe(25);
    expect(mid[mid.length - 1].x).toBe(200);
    expect(curveAt(before, after, 1)).toEqual(after);
    // a new curve (a new MA) is drawn from its start on
    const fresh = curveAt(null, after, 0.4);
    expect(fresh[0]).toEqual({ x: 50, y: 5 });
    expect(fresh[fresh.length - 1].x).toBeCloseTo(150, 6);
    // a shorter MA takes the curve back: the old shape where the new one has ended
    const shrink = curveAt(after, before.map((p) => ({ x: p.x + 60, y: 1 })), 0.5);
    expect(shrink[shrink.length - 1].x).toBeCloseTo(230, 6);
  });
});

function vertex(model: GraphDataModel, parent: Cell, id: string, x: number, label = ''): Cell {
  const c = new Cell(label, new Geometry(x, 0, 40, 10));
  c.setVertex(true);
  c.setId(id);
  model.add(parent, c);
  return c;
}

function line(model: GraphDataModel, parent: Cell, id: string, pts: Array<[number, number]>): Cell {
  const g = new Geometry();
  g.relative = true;
  g.setTerminalPoint(new Point(...pts[0]), true);
  g.setTerminalPoint(new Point(...pts[pts.length - 1]), false);
  g.points = pts.slice(1, -1).map((p) => new Point(...p));
  const c = new Cell('', g);
  c.setEdge(true);
  c.setId(id);
  model.add(parent, c);
  return c;
}

function stepModel(trainX: number, curve: Array<[number, number]>, legacyX: number): GraphDataModel {
  const model = new GraphDataModel();
  const layer = model.getRoot()!.getChildAt(0);
  vertex(model, layer, 'train', trainX);
  vertex(model, layer, 'signal', 500);
  line(model, layer, 'rd-etcs-overlay-curve-permitted', curve);
  line(model, layer, 'rd-etcs-overlay-ma-arrow', [
    [trainX, 50],
    [600, 50],
  ]);
  vertex(model, layer, 'rd-etcs-overlay-7', legacyX);
  return model;
}

describe('planTransition', () => {
  it('moves what moved, draws the curves between their extents, leaves legacy overlay ids alone', () => {
    const before = captureGeometries(
      stepModel(
        100,
        [
          [100, 80],
          [600, 100],
        ],
        10
      )
    );
    const next = stepModel(
      300,
      [
        [300, 80],
        [450, 90],
        [800, 100],
      ],
      900
    );
    const plan = planTransition(next, before);
    expect(plan.map((p) => String(p.cell.getId())).sort()).toEqual(['rd-etcs-overlay-curve-permitted', 'rd-etcs-overlay-ma-arrow', 'train']);
    const train = plan.find((p) => p.cell.getId() === 'train')!;
    expect(train.frame(0).x).toBe(100);
    expect(train.frame(0.5).x).toBe(200);
    expect(train.final.x).toBe(300);
    const curve = plan.find((p) => p.cell.getId() === 'rd-etcs-overlay-curve-permitted')!;
    expect(curve.frame(0.5).getTerminalPoint(true)!.x).toBe(200);
    expect(curve.frame(0.5).getTerminalPoint(false)!.x).toBe(700);
  });
});

describe('UML messages', () => {
  const UML = '@startuml\nparticipant "TR1 (OBU)" as T\nparticipant RBC1 as R\nT -> R: M132 MA request\nR -> T: M3 MA\nT -> T: self\n@enduml';

  it('the local renderer groups each message with its sender, receiver and text', () => {
    const host = document.createElement('div');
    host.innerHTML = renderSequenceSvg(UML).svg;
    const groups = messageGroups(host);
    expect(groups).toHaveLength(3);
    expect(readMessage(groups[0])).toEqual({ index: 0, from: 'TR1 (OBU)', to: 'RBC1', fromId: 'T', toId: 'R', label: 'M132 MA request' });
    expect(readMessage(groups[1])).toMatchObject({ from: 'RBC1', to: 'TR1 (OBU)', label: 'M3 MA' });
    expect(groups[2].querySelector('polyline')).toBeTruthy();
  });

  it('plays them one by one (the rest faint), tells the drawing, and shows all at the end or on stop', async () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    host.innerHTML = renderSequenceSvg(UML).svg;
    const seen: string[] = [];
    const playback = playUmlMessages(host, { perMessageMs: 100, onMessage: (m, ms) => seen.push(`${m.label}/${ms}`) })!;
    const groups = messageGroups(host);
    expect(groups[0].classList.contains('rd-uml-msg-active')).toBe(true);
    expect(groups[1].classList.contains('rd-uml-msg-pending')).toBe(true);
    expect(host.dataset.umlMessage).toBe('0');
    vi.advanceTimersByTime(100);
    expect(groups[0].classList.contains('rd-uml-msg-active')).toBe(false);
    expect(groups[1].classList.contains('rd-uml-msg-active')).toBe(true);
    vi.advanceTimersByTime(250);
    await playback.done;
    expect(seen).toEqual(['M132 MA request/75', 'M3 MA/75', 'self/75']);
    expect(host.querySelectorAll('.rd-uml-msg-pending, .rd-uml-msg-active')).toHaveLength(0);
    expect(host.dataset.umlPlaying).toBeUndefined();

    const again = playUmlMessages(host, { perMessageMs: 100 })!;
    again.stop();
    await again.done;
    expect(host.querySelectorAll('.rd-uml-msg-pending')).toHaveLength(0);
    // a diagram without message groups (server SVG): nothing to play
    expect(playUmlMessages(document.createElement('div'), { perMessageMs: 100 })).toBeNull();
  });
});

describe('messages on the drawing', () => {
  function drawing(): { model: GraphDataModel; train: Cell; rbc: Cell; ixl: Cell } {
    const model = new GraphDataModel();
    const layer = model.getRoot()!.getChildAt(0);
    const doc = document.implementation.createDocument(null, null, null);
    const obj = (id: string): Element => {
      const e = doc.createElement('object');
      e.setAttribute('label', '%rdId%');
      e.setAttribute('rdKind', id.startsWith('TR') ? 'train' : 'rbc');
      e.setAttribute('rdId', id);
      return e;
    };
    const train = vertex(model, layer, 'c-train', 0);
    train.setValue(obj('TR1'));
    const rbc = vertex(model, layer, 'c-rbc', 200);
    rbc.setValue(obj('RBC1'));
    const ixl = vertex(model, layer, 'c-ixl', 400, 'Interlocking');
    const radio = new Cell('', new Geometry());
    radio.setEdge(true);
    model.add(layer, radio);
    model.setTerminal(radio, rbc, true);
    model.setTerminal(radio, train, false);
    return { model, train, rbc, ixl };
  }

  it('finds the systems by the railway ID in the name, else by the text; the link between them either way', () => {
    const { model, train, rbc, ixl } = drawing();
    expect(findParticipantCell(model, 'TR1 (OBU)', 'T')).toBe(train);
    expect(findParticipantCell(model, 'RBC1', 'R')).toBe(rbc);
    expect(findParticipantCell(model, 'Interlocking', 'I')).toBe(ixl);
    expect(findParticipantCell(model, 'Driver', 'D')).toBeNull();
    expect(linkBetween(model, train, rbc)).toMatchObject({ reversed: true });
    expect(linkBetween(model, rbc, train)).toMatchObject({ reversed: false });
    expect(linkBetween(model, train, ixl)).toBeNull();
  });

  it('pointAlong walks the polyline by length', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ];
    expect(pointAlong(pts, 0)).toEqual({ x: 0, y: 0 });
    expect(pointAlong(pts, 0.75)).toEqual({ x: 10, y: 5 });
    expect(pointAlong(pts, 1)).toEqual({ x: 10, y: 10 });
  });
});

describe('motionTimes', () => {
  it('fits the move and the messages into the autoplay interval; by hand they take their time', () => {
    expect(motionTimes(null, 3)).toEqual({ moveMs: 700, perMessageMs: 1100 });
    expect(motionTimes(3, 2)).toEqual({ moveMs: 800, perMessageMs: 875 });
    expect(motionTimes(1, 4).moveMs).toBe(300);
    expect(motionTimes(1, 4).perMessageMs).toBe(250);
  });
});
