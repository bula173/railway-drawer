/**
 * SUBSET-026 chapter 5 round 3 gaps (MCP-only client): a consist moves as one, coupledTo in the
 * Railway Script, route release keeps a standing train's section occupied, the reversing area caps
 * the speed in RV only, packet iterations written all in the array, one label per consist.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { executeAiTool } from '../tools';
import { flattenFirstIteration } from '../etcs-tools';
import { kmTickStep } from '../etcs-overlay-tool';
import { Point } from '@maxgraph/core';
import { L2_LINE_SCRIPT } from '../skills/skills-etcs';
import { lintLayout } from '../../railway/layout-lint';
import { collectObjects } from '../../railway/validation';
import { readStates } from '../../railway/state-apply';
import { readAttr } from '../../railway/object-data';
import { absoluteBounds } from '../../railway/geometry';
import { readEtcsData } from '../../railway/etcs/etcs-data';
import type { EtcsPacket } from '../../railway/etcs/etcs-data';
import { parseScript } from '../../railway-script/parse';
import { generateScript } from '../../railway-script/generate';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget;
afterEach(() => t?.destroy());

const objectsOf = (target: TestTarget) => collectObjects(target.graph.getDataModel());
const objectOf = (target: TestTarget, id: string) => {
  const o = objectsOf(target).find((x) => x.id === id);
  if (!o) throw new Error(`${id} missing`);
  return o;
};
const stateOf = (target: TestTarget, id: string) => readStates(objectOf(target, id).cell);
const labelOf = (target: TestTarget, id: string) => (objectOf(target, id).cell.getValue() as Element).getAttribute('label') ?? '';

async function l2(script: Record<string, unknown> = L2_LINE_SCRIPT): Promise<TestTarget> {
  const target = createTestTarget();
  const applied = await executeAiTool(target, 'apply_railway_script', { data: script });
  expect(applied.ok).toBe(true);
  return target;
}

/** TR1 (200 m) with a 30 m loco TR2 coupled behind it (front of TR2 at the rear of TR1). */
const CONSIST = {
  ...L2_LINE_SCRIPT,
  trains: [
    { ...L2_LINE_SCRIPT.trains[0], at: 21.5 },
    { id: 'TR2', track: 'T1', at: 21.3, direction: 'nominal', etcsLevel: '2', length: 30, coupledTo: 'TR1' },
  ],
};

describe('gap 1: a consist moves as one', () => {
  it('moving TR1 moves the coupled TR2 by the same distance; follow occupies under both', async () => {
    t = await l2(CONSIST);
    await executeAiTool(t, 'set_states', { items: [{ id: 'TS1', state: 'occupied' }] });
    const gapBefore = absoluteBounds(objectOf(t, 'TR1').cell)!.x - absoluteBounds(objectOf(t, 'TR2').cell)!.x;
    const out = await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 23.1, follow: true }] });
    expect(out.ok).toBe(true);
    expect(Number(readAttr(objectOf(t, 'TR2').cell, 'rdKm'))).toBeCloseTo(22.9, 4);
    expect(out.result.movedWithConsist).toEqual([{ train: 'TR2', with: 'TR1', at: 22.9, track: 'T1' }]);
    const gapAfter = absoluteBounds(objectOf(t, 'TR1').cell)!.x - absoluteBounds(objectOf(t, 'TR2').cell)!.x;
    expect(gapAfter).toBeCloseTo(gapBefore, 1);
    // TR1 spans 22.9..23.1 (TS1 / TS2), TR2 22.87..22.9 (TS1): TR1's plan must not free TS1
    expect(stateOf(t, 'TS2').state).toBe('occupied');
    expect(stateOf(t, 'TS1').state).toBe('occupied');
    expect((out.result.follow as Record<string, Record<string, unknown>>).TR2.withConsist).toBe('TR1');
    // moving the loco moves the train too; the whole consist leaves TS1
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR2', at: 23.4, follow: true }] });
    expect(Number(readAttr(objectOf(t, 'TR1').cell, 'rdKm'))).toBeCloseTo(23.6, 4);
    expect(stateOf(t, 'TS1').state).toBe('free');
    expect(stateOf(t, 'TS2').state).toBe('occupied');
  });

  it('a vehicle with its own at in the call is not moved again; uncoupled trains move alone', async () => {
    t = await l2(CONSIST);
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.0 }, { id: 'TR2', at: 21.5 }] });
    expect(Number(readAttr(objectOf(t, 'TR2').cell, 'rdKm'))).toBeCloseTo(21.5, 4);
    // splitting in the same call: TR1 leaves alone
    const split = await executeAiTool(t, 'set_states', { items: [{ id: 'TR2', coupledTo: '' }, { id: 'TR1', at: 22.5 }] });
    expect(split.result.movedWithConsist).toBeUndefined();
    expect(Number(readAttr(objectOf(t, 'TR2').cell, 'rdKm'))).toBeCloseTo(21.5, 4);
  });
});

describe('gap 2: coupledTo in the Railway Script', () => {
  it('no unknown-key warning, stored, generated back (round trip)', async () => {
    t = createTestTarget();
    const out = await executeAiTool(t, 'apply_railway_script', { data: CONSIST });
    expect(out.ok).toBe(true);
    expect(JSON.stringify(out.result)).not.toContain('unknown key');
    expect(readAttr(objectOf(t, 'TR2').cell, 'rdCoupledTo')).toBe('TR1');
    const back = parseScript(generateScript(t.graph.getDataModel()).text);
    const trains = (back.doc.toJS() as { trains?: Array<Record<string, unknown>> }).trains ?? [];
    expect(back.diagnostics.filter((d) => d.message.includes('unknown key'))).toEqual([]);
    expect(trains.find((x) => x.id === 'TR2')?.coupledTo).toBe('TR1');
  });

  it('warns about an unknown partner', async () => {
    t = createTestTarget();
    const bad = { ...CONSIST, trains: [CONSIST.trains[0], { ...CONSIST.trains[1], coupledTo: 'TR9' }] };
    const out = await executeAiTool(t, 'apply_railway_script', { data: bad });
    expect((out.result.warnings as Array<{ message: string }>).map((w) => w.message)).toContain('Train TR2: coupledTo unknown train "TR9"');
  });
});

describe('gap 3: releasing a route keeps a standing train\'s section occupied', () => {
  it('End of Mission: R1 released, TS1 under TR1 stays occupied (keptOccupied), TS0 freed', async () => {
    t = await l2();
    await executeAiTool(t, 'routes', { action: 'set', id: 'R1' });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.5, follow: true }] });
    expect(stateOf(t, 'TS1').state).toBe('occupied');
    const out = await executeAiTool(t, 'routes', { action: 'release', id: 'R1' });
    expect(out.ok).toBe(true);
    expect(out.result.keptOccupied).toEqual(['TS1']);
    expect(String(out.result.note)).toContain('not freed');
    expect(stateOf(t, 'TS1').state).toBe('occupied');
    expect(stateOf(t, 'R1').state || 'free').toBe('free');
    const issues = await executeAiTool(t, 'check_drawing', {});
    expect(JSON.stringify(issues.result)).not.toContain('train-section-state');
    // a step's route release behaves the same
    await executeAiTool(t, 'routes', { action: 'set', id: 'R2' });
    await executeAiTool(t, 'create_scenario', { name: 'EoM' });
    await executeAiTool(t, 'add_scenario_step', { scenario: 'EoM', name: 'release', routes: [{ id: 'R1', action: 'release' }] });
    expect(stateOf(t, 'TS1').state).toBe('occupied');
  });
});

describe('gap 4: the reversing area caps the speed in RV only', () => {
  it('FS inside the area: no V_REVERSE cap, no overspeed; RV: capped', async () => {
    t = await l2();
    await executeAiTool(t, 'set_balise_packets', {
      group: 'BG2',
      mode: 'append',
      packets: [
        { nid: 138, vars: { Q_DIR: 1, Q_SCALE: 1, D_STARTREVERSE: 150, L_REVERSEAREA: 800 } },
        { nid: 139, vars: { Q_DIR: 1, Q_SCALE: 1, D_REVERSE: 300, V_REVERSE: 30 } },
      ],
    });
    await executeAiTool(t, 'routes', { action: 'set', id: 'R2' });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 23.4, follow: true }] });
    const fs = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R2'], mode: 'FS', speedKmh: 40, modeProfile: { mode: 'RV' } });
    expect(fs.ok).toBe(true);
    expect(Number(fs.result.permittedKmh)).toBeGreaterThan(30);
    expect(fs.result.overspeed).toBeUndefined();
    expect(fs.result.modeProfile).toMatchObject({ mode: 'RV', ceilingKmh: 30 });
    expect(String((fs.result.modeProfile as Record<string, unknown>).informationOnly)).toContain('RV only');
    const rv = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'RV', speedKmh: 40, modeProfile: { mode: 'RV' } });
    expect(rv.result.permittedKmh).toBe(30);
    expect(rv.result.overspeed).toBeTruthy();
  });
});

describe('gap 6: packet iterations all in the array', () => {
  it('P80 {profiles: [a, b]} -> a flat, b in profiles; stored with a note', async () => {
    t = await l2();
    const profile = (d: number) => ({ D_MAMODE: d, M_MAMODE: 0, V_MAMODE: 30, L_MAMODE: 500, L_ACKMAMODE: 100, Q_MAMODE: 0 });
    const out = await executeAiTool(t, 'set_balise_packets', { group: 'BG2', mode: 'append', packets: [{ nid: 80, vars: { Q_DIR: 1, Q_SCALE: 1, profiles: [profile(150), profile(900)] } }] });
    expect(out.ok).toBe(true);
    expect(JSON.stringify(out.result.notes)).toContain('moved into vars');
    const p80 = readEtcsData(objectOf(t, 'BG2').cell).data!.packets.find((p) => p.nid === 80)!;
    expect(p80.vars.D_MAMODE).toBe(150);
    expect((p80.vars.profiles as unknown[]).length).toBe(1);
  });

  it('flat first iteration is left alone; an N_ITER counting all entries is lowered', () => {
    const flat: EtcsPacket = { nid: 41, vars: { Q_DIR: 1, Q_SCALE: 1, D_LEVELTR: 100, M_LEVELTR: 3, L_ACKLEVELTR: 200, levels: [{ M_LEVELTR: 1, L_ACKLEVELTR: 0 }] } };
    expect(flattenFirstIteration(flat)).toBeNull();
    const all: EtcsPacket = { nid: 41, vars: { Q_DIR: 1, Q_SCALE: 1, D_LEVELTR: 100, N_ITER: 2, levels: [{ M_LEVELTR: 3, L_ACKLEVELTR: 200 }, { M_LEVELTR: 1, L_ACKLEVELTR: 0 }] } };
    expect(flattenFirstIteration(all)).toContain('levels');
    expect(all.vars.M_LEVELTR).toBe(3);
    expect(all.vars.N_ITER).toBe(1);
  });
});

describe('gap 7: one label per consist', () => {
  it('"TR1+TR2 ▶" on the lead, none on the coupled loco; split: each its own again', async () => {
    t = await l2({ ...CONSIST, trains: [CONSIST.trains[0], { ...CONSIST.trains[1], coupledTo: undefined }] });
    expect(labelOf(t, 'TR2')).toMatch(/▶/);
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR2', coupledTo: 'TR1' }] });
    expect(labelOf(t, 'TR1').replace('%rdId%', 'TR1')).toBe('TR1+TR2 ▶');
    expect(labelOf(t, 'TR2')).toBe('');
    // turned round, the consist label keeps its members
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', direction: 'reverse' }] });
    expect(labelOf(t, 'TR1').replace('%rdId%', 'TR1')).toBe('◀ TR1+TR2');
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', direction: 'nominal' }, { id: 'TR2', coupledTo: '' }] });
    expect(labelOf(t, 'TR1').replace('%rdId%', 'TR1')).toBe('TR1 ▶');
    expect(labelOf(t, 'TR2')).toMatch(/▶/);
    expect(lintLayout(t.graph.getDataModel()).issues.filter((i) => i.ids.includes('TR1') && i.ids.includes('TR2') && i.rule === 'label-overlap')).toEqual([]);
  });

  it('the Railway Script draws one consist label, and re-applying keeps it', async () => {
    t = await l2(CONSIST);
    expect(labelOf(t, 'TR1').replace('%rdId%', 'TR1')).toBe('TR1+TR2 ▶');
    expect(labelOf(t, 'TR2')).toBe('');
    expect((await executeAiTool(t, 'apply_railway_script', { data: CONSIST })).ok).toBe(true);
    expect(labelOf(t, 'TR1').replace('%rdId%', 'TR1')).toBe('TR1+TR2 ▶');
    // uncoupled in the script: each its own label again
    expect((await executeAiTool(t, 'apply_railway_script', { data: { ...CONSIST, trains: [CONSIST.trains[0], { ...CONSIST.trains[1], coupledTo: undefined }] } })).ok).toBe(true);
    expect(labelOf(t, 'TR1').replace('%rdId%', 'TR1')).toBe('TR1 ▶');
    expect(labelOf(t, 'TR2')).toMatch(/▶/);
  });
});

describe('gap 5: check_layout sees what the PNGs showed, the tools keep clear of it', () => {
  const crossedTrainLabel = (target: TestTarget) => lintLayout(target.graph.getDataModel()).issues.filter((i) => i.rule === 'label-crossed' && i.ids.some((id) => id.startsWith('TR')));

  it('a radio link through the train ID ("TR1 ▶") is reported; the drop comes down beside the ID', async () => {
    t = await l2();
    await executeAiTool(t, 'add_shapes', { shapes: [{ key: 'ixl', shape: 'Rectangle', label: 'Interlocking', width: 90, height: 26, place: { rightOf: 'RBC1', gap: 200 } }], edges: [{ from: 'RBC1', to: 'TR1', preset: 'radio' }] });
    // the train right under the RBC (the drop would come straight down through "TR1 ▶")
    for (const at of [22.4, 22.9, 23.15, 23.6]) {
      await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at, follow: true }] });
      expect(crossedTrainLabel(t).map((i) => `${at}: ${i.message}`)).toEqual([]);
    }
    // forced through the ID: reported
    const radio = t.graph.getDataModel().getCell(String(objectOf(t, 'TR1').cell.getEdges()[0].getId()))!;
    const tr = absoluteBounds(objectOf(t, 'TR1').cell)!;
    const g = radio.getGeometry()!.clone();
    const cx = tr.x + tr.width / 2;
    g.points = [new Point(cx, 20), new Point(cx, 60)];
    t.graph.getDataModel().setGeometry(radio, g);
    expect(crossedTrainLabel(t).length).toBe(1);
  });

  it('IDs and overlay texts that touch are reported (min gap); the build and the strip keep the gap', async () => {
    t = await l2();
    const touching = (target: TestTarget) => lintLayout(target.graph.getDataModel()).issues.filter((i) => i.message.includes('touches'));
    // the Railway Script build: TS0 no longer right against AC0
    expect(touching(t)).toEqual([]);
    // overlay markers next to the MB3 ID: the strip starts below the signal IDs
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.95, follow: true }] });
    await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'SR', srDistanceM: 150, markers: [{ kind: 'trip', at: 'MB3', label: 'trip: P137 read in SR' }] });
    expect(touching(t)).toEqual([]);
    // two overlay texts right against each other: reported
    const model = t.graph.getDataModel();
    const layer = model.getCell('rd-etcs-overlay')!;
    t.graph.insertVertex({ parent: layer, value: 'AAAA', position: [100, 600], size: [20, 12], style: { shape: 'text', fontSize: 9 } as never });
    t.graph.insertVertex({ parent: layer, value: 'BBBB', position: [120.5, 600], size: [20, 12], style: { shape: 'text', fontSize: 9 } as never });
    expect(touching(t).length).toBeGreaterThan(0);
  });

  it('km ticks thin out on a narrow chart', () => {
    expect(kmTickStep(0.3)).toBe(0.05);
    expect(kmTickStep(0.3, 75)).toBeGreaterThanOrEqual(0.25);
    expect(kmTickStep(2, 500)).toBe(0.25);
  });
});

describe('gap 7: small overlay and state fixes', () => {
  it('a leftward MA reads "EoA … ← MA"; other-train labels do not repeat the id', async () => {
    t = await l2({ ...L2_LINE_SCRIPT, signals: [...L2_LINE_SCRIPT.signals, { id: 'MB2', track: 'T1', at: 21.1, direction: 'reverse', type: 'markerBoard' }], trains: [{ ...L2_LINE_SCRIPT.trains[0], at: 22.5, direction: 'reverse' }, { id: 'TR2', track: 'T1', at: 24.2, direction: 'nominal', etcsLevel: '2', length: 200 }] });
    const out = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', eoa: 'MB2', mode: 'FS', trains: [{ train: 'TR2', mode: 'SB', label: 'TR2 stands in TS2' }] });
    expect(out.ok).toBe(true);
    const texts = (t.graph.getDataModel().getCell('rd-etcs-overlay')?.children ?? []).map((c) => String(c.getValue() ?? ''));
    expect(texts.some((x) => /^EoA MB2 .* ← MA$/.test(x))).toBe(true);
    expect(texts.some((x) => x.startsWith('MA →'))).toBe(false);
    expect(out.result.otherTrains).toEqual(['TR2 SB – stands in TS2']);
  });

  it('LS: the chart shows the MRSP under the LS ceiling, no target curves', async () => {
    t = await l2();
    await executeAiTool(t, 'routes', { action: 'set', id: 'R1' });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.2, follow: true }] });
    const ls = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1'], mode: 'LS', speedKmh: 60 });
    const chart = ls.result.chart as { curves: Record<string, number>; lsCeilingKmh: number };
    expect(chart.curves.permitted).toBe(0);
    expect(chart.curves.ebd).toBe(0);
    expect(chart.curves.mrsp).toBeGreaterThan(1);
    expect(chart.lsCeilingKmh).toBe(100);
    const fs = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1'], mode: 'FS', speedKmh: 60 });
    expect((fs.result.chart as { curves: Record<string, number> }).curves.permitted).toBeGreaterThan(1);
  });

  it('a set route marks its points (the diverging leg in reverse shows the route); release and follow clear it', async () => {
    t = createTestTarget();
    const line = {
      name: 'siding',
      page: { scale: 0.25 },
      tracks: [
        { id: 'T1', startKm: 20.0, endKm: 25.0 },
        { id: 'T2', startKm: 21.5, endKm: 22.4, bufferStops: ['end'] },
      ],
      points: [{ id: 'W1', track: 'T1', at: 21.5, to: 'T2', hand: 'right' }],
      signals: [
        { id: 'SH1', track: 'T1', at: 21.2, direction: 'nominal', type: 'shunting' },
        { id: 'SH2', track: 'T2', at: 22.2, direction: 'nominal', type: 'shunting' },
      ],
      sections: [
        { id: 'TSA', track: 'T1', from: 20.0, to: 21.2 },
        { id: 'TSW', track: 'T1', from: 21.2, to: 22.0 },
        { id: 'TSB', track: 'T2', from: 21.5, to: 22.4 },
      ],
      trains: [{ id: 'TR1', track: 'T1', at: 21.1, direction: 'nominal', length: 100 }],
      routes: [{ id: 'RS1', from: 'SH1', to: 'SH2', via: { W1: 'reverse' } }],
    };
    expect((await executeAiTool(t, 'apply_railway_script', { data: line })).ok).toBe(true);
    await executeAiTool(t, 'routes', { action: 'set', id: 'RS1' });
    expect(stateOf(t, 'W1')).toMatchObject({ position: 'reverse', state: 'reserved' });
    await executeAiTool(t, 'routes', { action: 'release', id: 'RS1' });
    expect(stateOf(t, 'W1').state).toBe('');
  });
});
