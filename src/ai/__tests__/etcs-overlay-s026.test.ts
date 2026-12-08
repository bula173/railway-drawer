/**
 * show_etcs_state for the SUBSET-026 chapter 5 procedures: SvL = EoA + overlap, km axis, MA label
 * never beyond the SvL, EoA at the next signal without a route, borders, mode profiles, SR
 * distance, trip markers, other trains and the radio session per RBC.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { executeAiTool } from '../tools';
import { ETCS_OVERLAY_LAYER_ID, kmTickStep, overlapMetres } from '../etcs-overlay-tool';
import { L2_LINE_SCRIPT } from '../skills/skills-etcs';
import { lintLayout } from '../../railway/layout-lint';
import { styleOf } from '../../railway/layout-lint';
import { RADIO_STYLE_KEY } from '../cell-tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget;
afterEach(() => t?.destroy());

const SCRIPT = {
  ...L2_LINE_SCRIPT,
  borders: [{ id: 'LT1', track: 'T1', at: 22.0, type: 'level', fromLevel: '1', toLevel: '2', direction: 'nominal' }],
};

async function setup(): Promise<TestTarget> {
  const target = createTestTarget();
  const applied = await executeAiTool(target, 'apply_railway_script', { data: SCRIPT });
  expect(applied.ok).toBe(true);
  await executeAiTool(target, 'add_shapes', { shapes: [], edges: [{ from: 'RBC1', to: 'TR1', preset: 'radio' }] });
  return target;
}

const overlayCells = (target: TestTarget) => target.graph.getDataModel().getCell(ETCS_OVERLAY_LAYER_ID)?.children ?? [];

describe('show_etcs_state (s026 gaps)', () => {
  it('helpers: overlap default and km tick steps', () => {
    t = createTestTarget();
    expect(overlapMetres(t.graph.getDataModel(), 120)).toBe(120);
    expect(overlapMetres(t.graph.getDataModel(), undefined)).toBeGreaterThan(0);
    expect(kmTickStep(2.08)).toBe(0.5);
    expect(kmTickStep(0.3)).toBe(0.05);
  });

  it('SvL = EoA + overlapM, km ticks under the chart, MA label never beyond the SvL', async () => {
    t = await setup();
    await executeAiTool(t, 'routes', { action: 'set', id: 'R1' });
    const out = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1'], mode: 'FS', overlapM: 80, speedKmh: 100 });
    expect(out.ok).toBe(true);
    const ma = out.result.ma as Record<string, number>;
    expect(ma.eoaKm).toBeCloseTo(23.0, 3);
    expect(ma.svlKm).toBeCloseTo(23.08, 3);
    expect(ma.overlapM).toBe(80);
    expect((out.result.chart as Record<string, number[]>).kmTicks).toContain(22.5);
    // a short MA: the label must not end beyond the SvL
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.95 }] });
    const short = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1'], mode: 'FS', overlapM: 30 });
    expect(short.ok).toBe(true);
    expect(lintLayout(t.graph.getDataModel()).issues.filter((i) => i.rule === 'ma-label')).toEqual([]);
  });

  it('EoA at the next signal without a route; level from the borders; markers, SR distance, profile, trains', async () => {
    t = await setup();
    const out = await executeAiTool(t, 'show_etcs_state', {
      train: 'TR1',
      eoa: 'next',
      mode: 'SR',
      srDistanceM: 400,
      markers: [{ kind: 'trip', at: 'MB3', label: 'trip if passed' }],
      modeProfile: { mode: 'OS', from: 'MB3', lengthM: 500, ackM: 150, speedKmh: 30 },
      trains: [{ train: 'TR1', mode: 'SL', label: 'self' }],
    });
    expect(out.ok).toBe(true);
    expect((out.result.ma as Record<string, unknown>).eoa).toBe('MB1');
    expect(out.result.level).toBe('1');
    expect(out.result.borders).toEqual(['LT1 L1|L2']);
    expect(out.result.markers).toEqual(['trip if passed 23+000']);
    expect((out.result.modeProfile as Record<string, number>).ackFromKm).toBeCloseTo(22.85, 3);
    expect((out.result.srDistance as Record<string, number>).endKm).toBeCloseTo(21.0, 3);
    expect(out.result.otherTrains).toEqual(['TR1 SL – self']);
    const labels = overlayCells(t).map((c) => String(c.getValue() ?? ''));
    expect(labels.some((l) => l.startsWith('OS profile'))).toBe(true);
    expect(labels).toContain('L1|L2');
  });

  it('radio session closed greys the radio link, open restores it', async () => {
    t = await setup();
    const edge = Object.values(t.graph.getDataModel().cells ?? {}).find((c) => c.isEdge() && styleOf(c)[RADIO_STYLE_KEY] === '1')!;
    expect(edge).toBeTruthy();
    const before = styleOf(edge).strokeColor;
    const closed = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'SB', radio: [{ rbc: 'RBC1', session: 'closed' }] });
    expect(closed.result.radio).toEqual([{ rbc: 'RBC1', session: 'closed' }]);
    expect(styleOf(edge).strokeColor).toBe('#9e9e9e');
    expect(overlayCells(t).some((c) => String(c.getValue()).includes('RBC1: session closed'))).toBe(true);
    await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'SB', radio: [{ rbc: 'RBC1', session: 'open' }] });
    expect(styleOf(edge).strokeColor).toBe(before);
  });
});

describe('procedure 21: RBC/RBC handover headless', () => {
  it('two RBCs, an RBC border, one radio link per RBC with its own session state', async () => {
    t = createTestTarget();
    const script = {
      ...L2_LINE_SCRIPT,
      name: '21 RBC/RBC handover',
      rbcs: [...L2_LINE_SCRIPT.rbcs, { id: 'RBC2', nidC: 353, nidRbc: 2 }],
      borders: [{ id: 'RB1', track: 'T1', at: 23.0, type: 'rbc', fromRbc: 'RBC1', toRbc: 'RBC2', direction: 'nominal' }],
    };
    expect((await executeAiTool(t, 'apply_railway_script', { data: script })).ok).toBe(true);
    await executeAiTool(t, 'add_shapes', {
      shapes: [],
      edges: [
        { from: 'RBC1', to: 'TR1', preset: 'radio' },
        { from: 'RBC2', to: 'TR1', preset: 'radio' },
      ],
    });
    await executeAiTool(t, 'routes', { action: 'set', id: 'R1' });
    await executeAiTool(t, 'routes', { action: 'set', id: 'R2' });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.6, follow: true }] });
    const out = await executeAiTool(t, 'show_etcs_state', {
      train: 'TR1',
      routes: ['R1', 'R2'],
      mode: 'FS',
      level: '2',
      radio: [
        { rbc: 'RBC1', session: 'open' },
        { rbc: 'RBC2', session: 'establishing' },
      ],
      message: 'RBC transition order (M3 + P131): RBC2 at RB1',
    });
    expect(out.ok).toBe(true);
    expect(out.result.borders).toEqual(['RB1 RBC1|RBC2']);
    expect(out.result.radio).toEqual([
      { rbc: 'RBC1', session: 'open' },
      { rbc: 'RBC2', session: 'establishing' },
    ]);
    const radios = Object.values(t.graph.getDataModel().cells ?? {}).filter((c) => c.isEdge() && styleOf(c)[RADIO_STYLE_KEY] === '1');
    expect(radios).toHaveLength(2);
    expect(radios.filter((e) => styleOf(e).dashPattern === '1 3')).toHaveLength(1);
    const issues = lintLayout(t.graph.getDataModel()).issues.filter((i) => i.rule === 'symbol-overlap' || i.rule === 'edge-through-symbol' || i.rule === 'ma-label');
    expect(issues.map((i) => i.message)).toEqual([]);
  });
});
