/**
 * The ETCS overlay draws the braking curves from the train front and follows its train in the editor:
 * stable ids per role, the input kept on the layer, redrawn in the edit that moved the train (one undo step).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Geometry } from '@maxgraph/core';
import { executeAiTool } from '../tools';
import { ETCS_OVERLAY_LAYER_ID, curveFrom, overlayCellId, readOverlayInput } from '../etcs-overlay-tool';
import { installEtcsOverlayFollow } from '../etcs-overlay-hook';
import { followInput, movedTrains } from '../etcs-overlay-follow';
import { L2_LINE_SCRIPT } from '../skills/skills-etcs';
import { readAttr } from '../../railway/object-data';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget | null = null;
let uninstall: (() => void) | null = null;
afterEach(() => {
  uninstall?.();
  uninstall = null;
  t?.destroy();
  t = null;
});

async function setup(): Promise<TestTarget> {
  const target = createTestTarget();
  expect((await executeAiTool(target, 'apply_railway_script', { data: L2_LINE_SCRIPT })).ok).toBe(true);
  expect((await executeAiTool(target, 'routes', { action: 'set', id: 'R1' })).ok).toBe(true);
  expect((await executeAiTool(target, 'routes', { action: 'set', id: 'R2' })).ok).toBe(true);
  return target;
}

const cell = (target: TestTarget, role: string) => target.graph.getDataModel().getCell(overlayCellId(role));
const curveX = (target: TestTarget, role: string): number[] => {
  const g = cell(target, role)?.getGeometry();
  if (!g) return [];
  return [g.getTerminalPoint(true)!, ...(g.points ?? []), g.getTerminalPoint(false)!].map((p) => p.x);
};

describe('curveFrom', () => {
  const samples = [
    { s: 0, v: { permitted: 100, ebi: null } },
    { s: 100, v: { permitted: 80, ebi: 90 } },
    { s: 200, v: { permitted: 0, ebi: 10 } },
  ];
  it('starts at fromM, interpolated between samples', () => {
    expect(curveFrom(samples, 'permitted', 50)).toEqual([
      { s: 50, v: 90 },
      { s: 100, v: 80 },
      { s: 200, v: 0 },
    ]);
    expect(curveFrom(samples, 'permitted', 0)).toHaveLength(3);
    expect(curveFrom(samples, 'permitted', 100)[0]).toEqual({ s: 100, v: 80 });
    // a curve that starts later (null before) starts at its first sample
    expect(curveFrom(samples, 'ebi', 20)[0]).toEqual({ s: 100, v: 90 });
    expect(curveFrom(samples, 'permitted', 300)).toEqual([]);
  });
});

describe('show_etcs_state: curves from the front, stable ids, input kept', () => {
  it('the chart starts at the front; the cells keep their ids from call to call', async () => {
    t = await setup();
    expect((await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.6 }] })).ok).toBe(true);
    const a = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1', 'R2'], mode: 'FS', speedKmh: 100 });
    expect(a.ok).toBe(true);
    const chartA = a.result.chart as { fromKm: number; kmTicks: number[] };
    expect(chartA.fromKm).toBeCloseTo(21.6, 4);
    expect(Math.min(...chartA.kmTicks)).toBeGreaterThanOrEqual(21.6);
    const frontX = cell(t, 'front')!.getGeometry()!.getTerminalPoint(true)!.x;
    expect(Math.min(...curveX(t, 'curve-permitted'))).toBeCloseTo(frontX, 3);
    expect(cell(t, 'chart')!.getGeometry()!.x).toBeCloseTo(frontX, 3);
    for (const role of ['ma-arrow', 'eoa', 'svl', 'dmi', 'curve-ebi', 'curve-mrsp', 'position-text']) expect(cell(t, role), role).toBeTruthy();
    expect(readOverlayInput(t.graph.getDataModel())).toMatchObject({ train: 'TR1', routes: ['R1', 'R2'], mode: 'FS', speedKmh: 100 });

    // the train further on: same ids, the curve starts at the new front
    expect((await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 23.5 }] })).ok).toBe(true);
    const b = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R2'], mode: 'FS', speedKmh: 120 });
    expect((b.result.chart as { fromKm: number }).fromKm).toBeCloseTo(23.5, 4);
    expect(Math.min(...curveX(t, 'curve-permitted'))).toBeGreaterThan(frontX + 1);
    expect(t.graph.getDataModel().getCell(ETCS_OVERLAY_LAYER_ID)!.getChildCount()).toBe(b.result.cells);
  });

  it('no chart when the front is beyond the SvL', async () => {
    t = await setup();
    expect((await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 23.2 }] })).ok).toBe(true);
    const out = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1'], mode: 'TR' });
    expect(out.ok).toBe(true);
    expect(out.result.chart).toBeUndefined();
    expect(out.result.warnings).toContain('the front is at or beyond the SvL: no speed-distance chart');
  });
});

describe('the overlay follows its train in the editor', () => {
  it('followInput drops what the move made stale, null when no train of the overlay moved', () => {
    const input = { train: 'TR1', frontKm: 21, lastBalise: 'BG1', routes: ['R1'], trains: [{ train: 'TR2', frontKm: 22 }, { train: 'TR3', frontKm: 23 }] };
    expect(followInput(input, ['TR9'])).toBeNull();
    expect(followInput(input, ['tr1'])).toEqual({ train: 'TR1', routes: ['R1'], trains: input.trains });
    expect(followInput(input, ['TR2'])).toEqual({ ...input, trains: [{ train: 'TR2' }, { train: 'TR3', frontKm: 23 }] });
  });

  it('a move by set_states redraws the overlay at the new front in the same undo step', async () => {
    t = await setup();
    uninstall = installEtcsOverlayFollow(t.graph);
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.6 }] });
    await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1', 'R2'], mode: 'FS', speedKmh: 100 });
    const before = cell(t, 'front')!.getGeometry()!.getTerminalPoint(true)!.x;
    // the logic is lazy: the first move loads it (its redraw is then an edit of its own)
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.2 }] });
    await new Promise((r) => setTimeout(r, 50));
    const after = cell(t, 'front')!.getGeometry()!.getTerminalPoint(true)!.x;
    expect(after).toBeGreaterThan(before + 1);
    expect(Math.min(...curveX(t, 'curve-permitted'))).toBeCloseTo(after, 3);

    // loaded now: the redraw is part of the move's edit, one undo puts both back
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.6 }] });
    const moved = cell(t, 'front')!.getGeometry()!.getTerminalPoint(true)!.x;
    expect(moved).toBeGreaterThan(after + 1);
    t.undo();
    expect(cell(t, 'front')!.getGeometry()!.getTerminalPoint(true)!.x).toBeCloseTo(after, 3);
    const train = t.graph.getDataModel().getCell(Object.keys(t.graph.getDataModel().cells ?? {}).find((id) => readAttr(t!.graph.getDataModel().getCell(id), 'rdId') === 'TR1')!);
    expect(readAttr(train, 'rdKm')).toBe('22.2');
  });

  it('a drag (geometry only) brings the km up to date first; the overlay\'s own edits never trigger it', async () => {
    t = await setup();
    uninstall = installEtcsOverlayFollow(t.graph);
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.6 }] });
    await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1', 'R2'], mode: 'FS' });
    // load the lazy logic
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.7 }] });
    await new Promise((r) => setTimeout(r, 50));
    const model = t.graph.getDataModel();
    const train = Object.values(model.cells ?? {}).find((c) => readAttr(c, 'rdId') === 'TR1')!;
    const front = (): number => cell(t!, 'front')!.getGeometry()!.getTerminalPoint(true)!.x;
    const x0 = front();
    model.beginUpdate();
    try {
      const g = train.getGeometry()!.clone() as Geometry;
      g.x += 60;
      model.setGeometry(train, g);
    } finally {
      model.endUpdate();
    }
    expect(Number(readAttr(train, 'rdKm'))).toBeGreaterThan(21.7);
    expect(front()).toBeCloseTo(x0 + 60, 0);
    // the classification: a change inside the overlay is never a move
    expect(movedTrains([])).toBeNull();
  });
});
