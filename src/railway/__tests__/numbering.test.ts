/** numbering.ts + rename-id.ts renameObjectIds: order, parity, conventions, conflicts, references, one undo step. */
import { describe, expect, it } from 'vitest';
import { Cell, Geometry, GraphDataModel, InternalEvent, Point, UndoManager } from '@maxgraph/core';
import type { EventObject, EventSource } from '@maxgraph/core';
import { readAttr, readObjectId, setRailwayData } from '../object-data';
import { renameObjectIds } from '../rename-id';
import {
  NUMBERING_ATTR,
  applyNumbering,
  defaultNumberingSettings,
  formatNumberedId,
  normalizeNumberingSettings,
  planNumbering,
  readNumberingSettings,
} from '../numbering';
import type { NumberingSettings } from '../numbering';
import { readRootAttribute } from '../project-settings';

/*
 *  sB< (S2) x=100        sA> (S1) x=600      T1 y=100, km 10.0 - 10.8 (1 unit = 1 m)
 *  =======================================
 *  sC> (S3) x=100        sD< (S4) x=600      T2 y=200, km 10.0 - 10.8
 *  =======================================
 */
function setup() {
  const model = new GraphDataModel();
  const layer = model.getRoot()!.getChildAt(0);
  const data = (cell: Cell, kind: string, values: Record<string, string>): Cell => {
    setRailwayData(model, [cell], { kind: kind as never, values });
    return cell;
  };
  const vertex = (kind: string, values: Record<string, string>, cx: number, cy: number, label = ''): Cell => {
    const cell = new Cell(label, new Geometry(cx - 10, cy - 10, 20, 20));
    cell.setVertex(true);
    model.add(layer, cell);
    return data(cell, kind, values);
  };
  const edge = (kind: string, values: Record<string, string>, x1: number, y1: number, x2: number, y2: number, parent = layer): Cell => {
    const geo = new Geometry();
    geo.relative = true;
    geo.setTerminalPoint(new Point(x1, y1), true);
    geo.setTerminalPoint(new Point(x2, y2), false);
    const cell = new Cell('', geo);
    cell.setEdge(true);
    model.add(parent, cell);
    return data(cell, kind, values);
  };
  const t1 = edge('track', { id: 'T1', kmStart: '10', kmEnd: '10.8' }, 0, 100, 800, 100);
  const t2 = edge('track', { id: 'T2', kmStart: '10', kmEnd: '10.8' }, 0, 200, 800, 200);
  const sA = vertex('signal', { id: 'S1', direction: 'nominal', trackId: 'T1', routes: 'R1' }, 600, 114, 'S1');
  const sB = vertex('signal', { id: 'S2', direction: 'reverse', trackId: 'T1' }, 100, 86);
  const sC = vertex('signal', { id: 'S3', direction: 'nominal', trackId: 'T2' }, 100, 214);
  const sD = vertex('signal', { id: 'S4', direction: 'reverse', trackId: 'T2' }, 600, 186);
  const w1 = edge('points', { id: 'P7', trackId: 'T1' }, 300, 100, 350, 150);
  const w2 = edge('points', { id: 'P3', trackId: 'T2' }, 350, 150, 400, 200);
  const ts1 = edge('trackSection', { id: 'A', trackId: 'T1', kmStart: '10.5', kmEnd: '10.8' }, 500, 100, 800, 100);
  const ts2 = edge('trackSection', { id: 'B', trackId: 'T1', kmStart: '10', kmEnd: '10.5' }, 0, 100, 500, 100);
  const bg = vertex('baliseGroup', { id: 'G9', direction: 'nominal', trackId: 'T1' }, 550, 100);
  const b1 = vertex('balise', { id: 'B1', groupId: 'G9' }, 545, 100);
  const ac = vertex('axleCounter', { id: 'X', trackId: 'T1', sections: 'A, B' }, 500, 100);
  const r1 = edge('route', { id: 'R1', entrySignal: 'S3', exitSignal: 'S1', points: 'P3:reverse, P7:reverse', sections: 'B, A' }, 100, 200, 600, 100);
  r1.getValue().setAttribute('rdRailmlTvdSections', 'A,B');
  const undo = new UndoManager();
  (model as unknown as EventSource).addListener(InternalEvent.UNDO, (_s: EventSource, evt: EventObject) => undo.undoableEditHappened(evt.getProperty('edit')));
  return { model, layer, t1, t2, sA, sB, sC, sD, w1, w2, ts1, ts2, bg, b1, ac, r1, undo };
}

function settings(change: (s: NumberingSettings) => void = () => undefined): NumberingSettings {
  const s = defaultNumberingSettings();
  change(s);
  return s;
}

const ids = (cells: Cell[]): string[] => cells.map(readObjectId);

describe('planNumbering: order and conventions', () => {
  it('orders by km ascending, tie-break by track lane top -> bottom (sequential S{n})', () => {
    const { model, sA, sB, sC, sD } = setup();
    const plan = planNumbering(model, settings());
    const next = new Map(plan.rows.map((r) => [r.cell, r.next]));
    expect([next.get(sB), next.get(sC), next.get(sA), next.get(sD)]).toEqual(['S1', 'S2', 'S3', 'S4']);
    expect(plan.conflicts).toBe(0);
    // sections by km start, points by km of the track at their centre
    expect(plan.rows.filter((r) => r.kind === 'trackSection').map((r) => [r.old, r.next])).toEqual([
      ['B', 'TC1'],
      ['A', 'TC2'],
    ]);
    expect(plan.rows.filter((r) => r.kind === 'points').map((r) => [r.old, r.next])).toEqual([
      ['P7', 'W1'],
      ['P3', 'W2'],
    ]);
  });

  it('direction parity: PKP style odd nominal / even reverse (and the opposite)', () => {
    const { model, sA, sB, sC, sD } = setup();
    let next = new Map(planNumbering(model, settings((s) => (s.kinds.signal.parity = 'oddNominal'))).rows.map((r) => [r.cell, r.next]));
    expect([next.get(sC), next.get(sA), next.get(sB), next.get(sD)]).toEqual(['S1', 'S3', 'S2', 'S4']);
    next = new Map(planNumbering(model, settings((s) => Object.assign(s.kinds.signal, { parity: 'evenNominal', start: 10, step: 1 }))).rows.map((r) => [r.cell, r.next]));
    expect([next.get(sC), next.get(sA), next.get(sB), next.get(sD)]).toEqual(['S10', 'S12', 'S11', 'S13']);
  });

  it('templates: {side}, digits, prefix / suffix, station prefix, step, start; routes {entry}-{exit}', () => {
    const conv = { ...defaultNumberingSettings().kinds.signal, template: '{side}{n}', digits: 2, prefix: 'X', suffix: 'a', start: 5, step: 5 };
    expect(formatNumberedId(conv, 5, 'KR', { side: 'N' })).toBe('KRXN05a');
    const { model, sA, r1 } = setup();
    const plan = planNumbering(
      model,
      settings((s) => {
        s.station = 'KR';
        Object.assign(s.kinds.signal, { template: '{side}{n}', start: 5, step: 5 });
        Object.assign(s.kinds.route, { enabled: true, template: '{entry}-{exit}' });
      })
    );
    expect(plan.rows.find((r) => r.cell === sA)!.next).toBe('KRN15');
    // the route name uses the NEW signal IDs (sC -> KRN10, sA -> KRN15)
    expect(plan.rows.find((r) => r.cell === r1)!.next).toBe('KRKRN10-KRN15');
  });

  it('order by x; kinds without km fall back to x with a note', () => {
    const { model, sA, sB, sC, sD, layer } = setup();
    let next = new Map(planNumbering(model, settings((s) => (s.order = 'x'))).rows.map((r) => [r.cell, r.next]));
    expect([next.get(sB), next.get(sC), next.get(sA), next.get(sD)]).toEqual(['S1', 'S2', 'S3', 'S4']);
    // a signal without a track / km: the whole kind is ordered by x
    const loose = new Cell('', new Geometry(50, 400, 20, 20));
    loose.setVertex(true);
    model.add(layer, loose);
    setRailwayData(model, [loose], { kind: 'signal', values: { id: 'S9' } });
    const plan = planNumbering(model, settings());
    next = new Map(plan.rows.map((r) => [r.cell, r.next]));
    expect(next.get(loose)).toBe('S1');
    expect(plan.notes.join(' ')).toMatch(/Signals: ordered by x \(1 of 5 without km\)/);
  });

  it('scope selection: the others keep their IDs (reserved, skipped), locked objects are kept', () => {
    const { model, sA, sB, sC } = setup();
    let plan = planNumbering(model, settings((s) => (s.scope = 'selection')), [sA, sB]);
    expect(plan.rows.filter((r) => r.kind === 'signal').map((r) => [r.old, r.next])).toEqual([
      ['S2', 'S1'],
      ['S1', 'S2'],
    ]);
    // locked (style locked=1) keeps S3; numbers skip it
    sC.setStyle({ locked: 1 } as never);
    plan = planNumbering(model, settings());
    const sig = plan.rows.filter((r) => r.kind === 'signal');
    expect(sig.find((r) => r.cell === sC)).toMatchObject({ status: 'kept', next: 'S3' });
    expect(sig.filter((r) => r.status !== 'kept').map((r) => r.next)).toEqual(['S1', 'S2', 'S4']);
    // keepLocked off: renumbered like the others
    plan = planNumbering(model, settings((s) => (s.keepLocked = false)));
    expect(plan.rows.find((r) => r.cell === sC)!.status).not.toBe('kept');
  });

  it('conflicts: duplicates (template without {n}), invalid IDs, IDs taken by kept objects (skipTaken off)', () => {
    const { model, sA } = setup();
    let plan = planNumbering(model, settings((s) => (s.kinds.signal.template = 'SIG')));
    expect(plan.conflicts).toBe(4);
    expect(plan.notes.join(' ')).toMatch(/has no \{n\}/);
    expect(applyNumbering(model, plan).ok).toBe(false);
    plan = planNumbering(model, settings((s) => (s.kinds.signal.template = 'S {n}')));
    expect(plan.rows.find((r) => r.kind === 'signal')!.reason).toMatch(/spaces/);
    plan = planNumbering(model, settings((s) => Object.assign(s, { scope: 'selection', skipTaken: false })), [sA]);
    // sA would become S1, but... S1 is its own ID: unchanged; select sB-like case: start 3 -> S3 is kept by sC
    expect(plan.rows.find((r) => r.cell === sA)).toMatchObject({ status: 'same' });
    plan = planNumbering(model, settings((s) => Object.assign(s, { scope: 'selection', skipTaken: false, kinds: { ...s.kinds, signal: { ...s.kinds.signal, start: 3 } } })), [sA]);
    expect(plan.rows.find((r) => r.cell === sA)).toMatchObject({ status: 'conflict', next: 'S3' });
    expect(planNumbering(model, settings((s) => Object.assign(s, { scope: 'selection', kinds: { ...s.kinds, signal: { ...s.kinds.signal, start: 3 } } })), [sA]).rows.find((r) => r.cell === sA)!.next).toBe('S5');
  });
});

describe('applyNumbering: references follow, one undo step', () => {
  it('renames swaps / chains at once; routes, balise groups, sections, points text, railML TVD follow; undo restores all', () => {
    const { model, sA, sB, sC, sD, w1, w2, ts1, ts2, bg, b1, ac, r1, undo } = setup();
    const s = settings((x) => Object.assign(x.kinds.route, { enabled: true }));
    const plan = planNumbering(model, s);
    const result = applyNumbering(model, plan, s);
    expect(result.ok).toBe(true);
    expect(ids([sB, sC, sA, sD])).toEqual(['S1', 'S2', 'S3', 'S4']);
    expect(readAttr(sA, 'label')).toBe('S3');
    expect(ids([w1, w2, ts2, ts1, bg])).toEqual(['W1', 'W2', 'TC1', 'TC2', 'BG1']);
    // route: entry sC S3 -> S2, exit sA S1 -> S3 (not chained), points text, sections, railML TVD sections
    expect(readAttr(r1, 'rdEntrySignal')).toBe('S2');
    expect(readAttr(r1, 'rdExitSignal')).toBe('S3');
    expect(readAttr(r1, 'rdPoints')).toBe('W2:reverse, W1:reverse');
    expect(readAttr(r1, 'rdSections')).toBe('TC1, TC2');
    expect(readAttr(r1, 'rdRailmlTvdSections')).toBe('TC2, TC1');
    expect(readObjectId(r1)).toBe('R1');
    expect(readAttr(sA, 'rdRoutes')).toBe('R1');
    expect(readAttr(b1, 'rdGroupId')).toBe('BG1');
    expect(readAttr(ac, 'rdSections')).toBe('TC2, TC1');
    // the conventions are stored on the diagram
    expect(readNumberingSettings(model).kinds.route.enabled).toBe(true);
    expect(undo.history.length).toBe(1);
    undo.undo();
    expect(ids([sA, sB, sC, sD, w1, w2, ts1, ts2, bg])).toEqual(['S1', 'S2', 'S3', 'S4', 'P7', 'P3', 'A', 'B', 'G9']);
    expect(readAttr(r1, 'rdEntrySignal')).toBe('S3');
    expect(readAttr(r1, 'rdPoints')).toBe('P3:reverse, P7:reverse');
    expect(readAttr(b1, 'rdGroupId')).toBe('G9');
    expect(readRootAttribute(model, NUMBERING_ATTR)).toBeNull();
  });

  it('renameObjectIds refuses invalid IDs and leaves untouched lists as typed', () => {
    const { model, sA, ac, undo } = setup();
    expect(renameObjectIds(model, [{ cell: sA, to: 'S 1' }]).ok).toBe(false);
    ac.getValue().setAttribute('rdSections', 'A,B');
    expect(renameObjectIds(model, [{ cell: sA, to: 'S10' }]).ok).toBe(true);
    expect(readAttr(ac, 'rdSections')).toBe('A,B');
    expect(undo.history.length).toBe(1);
  });

  it('settings round trip: normalize drops junk and keeps valid values', () => {
    const s = normalizeNumberingSettings({ order: 'x', station: ' KR ', kinds: { signal: { template: 'Z{n}', step: 0, parity: 'bogus' }, nope: {} } });
    expect(s.order).toBe('x');
    expect(s.station).toBe('KR');
    expect(s.kinds.signal).toMatchObject({ template: 'Z{n}', step: 1, parity: 'none' });
    expect(normalizeNumberingSettings(null)).toEqual(defaultNumberingSettings());
  });
});
