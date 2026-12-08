/**
 * SUBSET-026 chapter 5 round 2 gaps (MCP-only client): occupancy wins over a route reservation,
 * turning a train round (change of cab), export_drawing in parts, tab names kept, mode ceilings and
 * overspeed, overlay label de-collision, the train ID off border labels, the level transition
 * acknowledgement window, the LRBG on a siding, coupled trains and train length, the reversing area
 * and the parking row for an interlocking box without an RBC.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { executeAiTool, exportPart, MAX_EXPORT_PART_CHARS } from '../tools';
import { capSteps, ETCS_OVERLAY_LAYER_ID, modeCeiling } from '../etcs-overlay-tool';
import { L2_LINE_SCRIPT } from '../skills/skills-etcs';
import { lintLayout, styleOf } from '../../railway/layout-lint';
import type { Cell } from '@maxgraph/core';
import { collectObjects } from '../../railway/validation';
import { readStates } from '../../railway/state-apply';
import { readAttr } from '../../railway/object-data';
import { absoluteBounds } from '../../railway/geometry';
import { trainLabelFor } from '../../railway/train-follow';
import { TRAIN_BAR_KEY, pictogramFacing } from '../../railway/train-symbol';
import type { AiTab, AiTabs } from '../target';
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
const overlayIssues = (target: TestTarget) => lintLayout(target.graph.getDataModel()).issues.filter((i) => i.ids.some((id) => id.startsWith(ETCS_OVERLAY_LAYER_ID)));

async function l2(script: Record<string, unknown> = L2_LINE_SCRIPT): Promise<TestTarget> {
  const target = createTestTarget();
  const applied = await executeAiTool(target, 'apply_railway_script', { data: script });
  expect(applied.ok).toBe(true);
  return target;
}

describe('gap 1: a route set over an occupied section keeps the occupancy', () => {
  it('routes set: occupied TS1 stays occupied (keptOccupied), free sections are reserved', async () => {
    t = await l2();
    await executeAiTool(t, 'set_states', { items: [{ id: 'TS1', state: 'occupied' }] });
    const out = await executeAiTool(t, 'routes', { action: 'set', id: 'R1' });
    expect(out.ok).toBe(true);
    expect(out.result.keptOccupied).toEqual(['TS1']);
    expect(stateOf(t, 'TS1').state).toBe('occupied');
    expect(stateOf(t, 'R1').state).toBe('reserved');
    // a step's route actions behave the same
    await executeAiTool(t, 'set_states', { items: [{ id: 'TS2', state: 'occupied' }] });
    await executeAiTool(t, 'create_scenario', { name: 'OS entry' });
    const step = await executeAiTool(t, 'add_scenario_step', { scenario: 'OS entry', name: 'R2 set', routes: [{ id: 'R2', action: 'set' }] });
    expect(step.ok).toBe(true);
    expect(stateOf(t, 'TS2').state).toBe('occupied');
  });
});

/** Where the train pictogram points (its direction arrow) and the pictogram's x inside the group. */
function noseOf(cell: Cell): { direction: string; x: number } {
  const hasArrow = (c: Cell): boolean => (c.getChildren?.() ?? []).some((k) => k.isEdge() || hasArrow(k));
  const picture = (cell.getChildren?.() ?? []).find((k) => styleOf(k)[TRAIN_BAR_KEY] !== '1' && hasArrow(k));
  return { direction: pictogramFacing(cell) ?? '', x: picture?.getGeometry()?.x ?? -1 };
}

describe('gap 2: turning a train round (change of cab)', () => {
  it('set_states direction reverse: front = old rear, arrow flips, symbol and occupancy stay', async () => {
    t = await l2();
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.6, follow: true }] });
    const before = absoluteBounds(objectOf(t, 'TR1').cell)!;
    const occupied = stateOf(t, 'TS1').state;
    const out = await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', direction: 'reverse' }] });
    expect(out.ok).toBe(true);
    const tr = objectOf(t, 'TR1');
    expect(readAttr(tr.cell, 'rdDirection')).toBe('reverse');
    expect(Number(readAttr(tr.cell, 'rdKm'))).toBeCloseTo(22.4, 3);
    expect((out.result.turned as Array<Record<string, unknown>>)[0]).toMatchObject({ train: 'TR1', direction: 'reverse' });
    const label = (tr.cell.getValue() as Element).getAttribute('label') ?? '';
    expect(label.startsWith('◀')).toBe(true);
    expect(noseOf(tr.cell)).toEqual({ direction: 'west', x: 0 });
    const after = absoluteBounds(tr.cell)!;
    expect(after.x).toBeCloseTo(before.x, 3);
    expect(stateOf(t, 'TS1').state).toBe(occupied);
    // then it drives back: the move starts at the new front and occupies behind it
    const back = await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.9, follow: true }] });
    expect(back.ok).toBe(true);
    expect(absoluteBounds(objectOf(t, 'TR1').cell)!.x).toBeLessThan(after.x);
    // turn and move in one item (the step states have direction too)
    await executeAiTool(t, 'create_scenario', { name: 'Change of cab' });
    const step = await executeAiTool(t, 'add_scenario_step', { scenario: 'Change of cab', name: 'cab A again', states: [{ id: 'TR1', direction: 'nominal' }] });
    expect(step.ok).toBe(true);
    expect(readAttr(objectOf(t, 'TR1').cell, 'rdDirection')).toBe('nominal');
    expect(((objectOf(t, 'TR1').cell.getValue() as Element).getAttribute('label') ?? '').endsWith('▶')).toBe(true);
    expect(noseOf(objectOf(t, 'TR1').cell).direction).toBe('east');
  });

  it('re-applying the script with direction reverse flips the arrow too', async () => {
    t = await l2();
    const reversed = { ...L2_LINE_SCRIPT, trains: [{ ...L2_LINE_SCRIPT.trains[0], direction: 'reverse' }] };
    expect((await executeAiTool(t, 'apply_railway_script', { data: reversed })).ok).toBe(true);
    const label = (objectOf(t, 'TR1').cell.getValue() as Element).getAttribute('label') ?? '';
    expect(label.startsWith('◀')).toBe(true);
    expect(noseOf(objectOf(t, 'TR1').cell)).toEqual({ direction: 'west', x: 0 });
  });

  it('trainLabelFor moves the arrow, leaves other labels', () => {
    expect(trainLabelFor('%rdId% ▶', 'reverse')).toBe('◀ %rdId%');
    expect(trainLabelFor('◀ %rdId%', 'nominal')).toBe('%rdId% ▶');
    expect(trainLabelFor('Loco', 'reverse')).toBe('Loco');
  });

  it('refuses a direction for a non-train or a bad value (nothing changed)', async () => {
    t = await l2();
    const out = await executeAiTool(t, 'set_states', { items: [{ id: 'MB1', direction: 'reverse' }] });
    expect(JSON.stringify(out.result.problems)).toContain('only trains have a direction');
  });
});

describe('gap 3: export_drawing returns the whole file, in parts when long', () => {
  it('parts join to the full drawio file (offset / nextOffset / contentHash)', async () => {
    t = await l2();
    const whole = await executeAiTool(t, 'export_drawing', { format: 'drawio' });
    expect(whole.ok).toBe(true);
    const full = String(whole.result.text);
    expect(whole.result.truncated).toBeUndefined();
    expect(full.length).toBe(whole.result.length);
    const parts: string[] = [];
    let offset = 0;
    const hashes = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const out = await executeAiTool(t, 'export_drawing', { format: 'drawio', offset, maxChars: 10_000 });
      parts.push(String(out.result.text));
      hashes.add(String(out.result.contentHash));
      if (!out.result.truncated) break;
      offset = Number(out.result.nextOffset);
    }
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(full);
    expect(hashes.size).toBe(1);
    expect(full.trim().endsWith('</mxfile>')).toBe(true);
  });

  it('a part never splits a surrogate pair; the limit is far above 100 000', () => {
    expect(MAX_EXPORT_PART_CHARS).toBeGreaterThan(100_000);
    const text = `ab${'😀'}cd`;
    const p = exportPart(text, 0, 3);
    expect(p.text).toBe('ab');
    expect(p.nextOffset).toBe(2);
  });
});

function fakeTabs(initial: string): AiTabs & { all: AiTab[] } {
  const all: AiTab[] = [{ id: 'r2-tab-1', name: initial, active: true }];
  return {
    all,
    list: () => all.map((x) => ({ ...x })),
    create: (name) => {
      all.forEach((x) => (x.active = false));
      const tab = { id: `r2-tab-${all.length + 1}`, name, active: true };
      all.push(tab);
      return { ...tab };
    },
    rename: (id, name) => {
      const tab = all.find((x) => x.id === id);
      if (tab) tab.name = name;
    },
    select: (id) => all.forEach((x) => (x.active = x.id === id)),
  };
}

describe('gap 4: a tab named with the tabs tool keeps its name', () => {
  it('apply_railway_script does not rename it; a default-named fresh tab is still named', async () => {
    t = createTestTarget();
    const tabs = fakeTabs('Diagram 1');
    t.tabs = tabs;
    await executeAiTool(t, 'tabs', { action: 'new', name: '15 Change of cab' });
    const out = await executeAiTool(t, 'apply_railway_script', { data: L2_LINE_SCRIPT });
    expect(out.result.tabRenamed).toBeUndefined();
    expect(tabs.all.find((x) => x.active)?.name).toBe('15 Change of cab');
    // a fresh tab with its default name is still named after the script
    t.destroy();
    t = createTestTarget();
    t.tabs = fakeTabs('Diagram 7');
    const named = await executeAiTool(t, 'apply_railway_script', { data: L2_LINE_SCRIPT });
    expect(named.result.tabRenamed).toBe('ETCS L2 line');
  });
});

describe('gap 5: mode ceilings in the chart and DMI, overspeed warned', () => {
  it('modeCeiling: defaults, national values given, V_REVERSE of packet 139; capSteps limits a range', async () => {
    t = await l2();
    const groups = () => objectsOf(t).filter((o) => o.kind.id === 'baliseGroup');
    expect(modeCeiling(groups(), 'SH')).toBe(30);
    expect(modeCeiling(groups(), 'SR')).toBe(40);
    expect(modeCeiling(groups(), 'FS')).toBeNull();
    expect(modeCeiling(groups(), 'SH', { V_NVSHUNT: 25 })).toBe(25);
    await executeAiTool(t, 'set_balise_packets', { group: 'BG2', mode: 'append', packets: [{ nid: 139, vars: { Q_DIR: 1, Q_SCALE: 1, D_REVERSE: 300, V_REVERSE: 15 } }] });
    expect(modeCeiling(groups(), 'RV')).toBe(15);
    const capped = capSteps([{ fromM: 0, toM: 1000, value: 160, source: 'drawing', ref: 'T1' }], 400, 700, 30);
    expect(capped.map((s) => [s.fromM, s.toM, s.value])).toEqual([
      [0, 400, 160],
      [400, 700, 30],
      [700, 1000, 160],
    ]);
  });

  it('OS profile limits the MRSP inside it; SH mode limits V perm; overspeed is reported', async () => {
    t = await l2();
    await executeAiTool(t, 'routes', { action: 'set', id: 'R1' });
    await executeAiTool(t, 'routes', { action: 'set', id: 'R2' });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.0, follow: true }] });
    const os = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1', 'R2'], mode: 'FS', speedKmh: 100, modeProfile: { mode: 'OS', from: 'MB3', lengthM: 800, speedKmh: 30 } });
    expect(os.ok).toBe(true);
    expect((os.result.modeProfile as Record<string, unknown>).ceilingKmh).toBe(30);
    expect(os.result.permittedKmh).toBeGreaterThan(30);
    // in the OS profile: the permitted speed is the ceiling, 60 km/h is overspeed
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 23.2, follow: true }] });
    const inside = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R2'], mode: 'OS', speedKmh: 60, modeProfile: { mode: 'OS', from: 'MB3', lengthM: 800, speedKmh: 30 } });
    expect(inside.result.permittedKmh).toBe(30);
    expect(inside.result.overspeed).toMatchObject({ speedKmh: 60, permittedKmh: 30 });
    expect(JSON.stringify(inside.result.warnings)).toContain('overspeed');
    // 140 km/h in the 120 km/h section TS1
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.8, follow: true }] });
    const fs = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', routes: ['R1', 'R2'], mode: 'FS', speedKmh: 140 });
    expect(Number(fs.result.permittedKmh)).toBeLessThanOrEqual(120);
    expect(fs.result.overspeed).toBeTruthy();
    // SH: V_NVSHUNT 30
    const sh = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'SH', speedKmh: 20 });
    expect(sh.result.permittedKmh).toBe(30);
    expect(sh.result.overspeed).toBeUndefined();
    const nv = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'SR', speedKmh: 38, nationalValues: { V_NVSTFF: 35 } });
    expect(nv.result.permittedKmh).toBe(35);
    expect(nv.result.overspeed).toBeTruthy();
  });
});

describe('gap 6: overlay labels never collide (check_layout 0 for the strip)', () => {
  it('markers, other trains, the front label and EoA / SvL near each other are staggered', async () => {
    t = await l2({
      ...L2_LINE_SCRIPT,
      trains: [...L2_LINE_SCRIPT.trains, { id: 'TR2', track: 'T1', at: 24.2, direction: 'nominal', etcsLevel: '2', length: 200 }],
    });
    await executeAiTool(t, 'routes', { action: 'set', id: 'R1' });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.93, follow: true }] });
    const out = await executeAiTool(t, 'show_etcs_state', {
      train: 'TR1',
      routes: ['R1'],
      mode: 'OS',
      overlapM: 50,
      speedKmh: 20,
      markers: [
        { kind: 'trip', at: 'MB3', label: 'trip if EoA passed' },
        { kind: 'override', km: 22.95, label: 'override EoA (SR 200 m)' },
        { kind: 'info', km: 22.97, label: 'joining point' },
      ],
      trains: [{ train: 'TR2', mode: 'SL', label: 'sleeping unit to join', frontKm: 23.1 }],
      srDistanceM: 200,
    });
    expect(out.ok).toBe(true);
    expect(overlayIssues(t).map((i) => i.message)).toEqual([]);
    expect(Number(out.result.labelsMoved)).toBeGreaterThan(0);
  });
});

describe('gap 7: the train ID stays off a border board label', () => {
  it('front 150 m past a level border: "TR1 ▶" covers no label', async () => {
    t = await l2({ ...L2_LINE_SCRIPT, borders: [{ id: 'LT1', track: 'T1', at: 23.0, type: 'level', fromLevel: '1', toLevel: '2', direction: 'nominal' }] });
    for (const at of [23.05, 23.15, 23.25]) {
      await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at, follow: true }] });
      const issues = lintLayout(t.graph.getDataModel()).issues.filter((i) => (i.rule === 'label-overlap' || i.rule === 'label-crossed') && i.ids.includes('TR1'));
      expect(issues.map((i) => `${at}: ${i.message}`)).toEqual([]);
    }
  });
});

describe('gap 8: level transition acknowledgement window', () => {
  it('from L_ACKLEVELTR of packet 41, else the announcement border', async () => {
    t = await l2({ ...L2_LINE_SCRIPT, borders: [{ id: 'LT1', track: 'T1', at: 23.0, type: 'level', fromLevel: '1', toLevel: '2', direction: 'nominal' }] });
    await executeAiTool(t, 'set_balise_packets', { group: 'BG1', mode: 'append', packets: [{ nid: 41, vars: { Q_DIR: 1, Q_SCALE: 1, D_LEVELTR: 2300, M_LEVELTR: 3, L_ACKLEVELTR: 500 } }] });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.2, follow: true }] });
    const out = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'FS', level: '1', levelTransition: true });
    expect(out.ok).toBe(true);
    expect(out.result.levelTransition).toMatchObject({ border: 'LT1', km: 23, ackFromKm: 22.5, to: '2' });
    const labels = (t.graph.getDataModel().getCell(ETCS_OVERLAY_LAYER_ID)?.children ?? []).map((c) => String(c.getValue() ?? ''));
    expect(labels.some((l) => l.startsWith('ack L2'))).toBe(true);
    const given = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'FS', levelTransition: { border: 'LT1', ackM: 300 } });
    expect((given.result.levelTransition as Record<string, number>).ackFromKm).toBeCloseTo(22.7, 4);
    expect(overlayIssues(t)).toEqual([]);
  });
});

describe('gap 9: the LRBG of a train on a siding is the group read on the main track', () => {
  it('runs over W1 into T2: LRBG BG1 on T1, distance over the points', async () => {
    t = createTestTarget();
    const line = {
      name: 'siding',
      page: { scale: 0.25 },
      tracks: [
        { id: 'T1', startKm: 20.0, endKm: 25.0 },
        { id: 'T2', startKm: 21.5, endKm: 22.4, bufferStops: ['end'] },
      ],
      points: [{ id: 'W1', track: 'T1', at: 21.5, to: 'T2', hand: 'right' }],
      signals: [{ id: 'S1', track: 'T1', at: 21.0, direction: 'nominal', type: 'main' }],
      baliseGroups: [{ id: 'BG1', track: 'T1', at: 21.2, direction: 'nominal', nidC: 353, nidBg: 1, balises: 2 }],
      trains: [{ id: 'TR1', track: 'T1', at: 21.3, direction: 'nominal', etcsLevel: '1', length: 100 }],
    };
    expect((await executeAiTool(t, 'apply_railway_script', { data: line })).ok).toBe(true);
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.9, track: 'T2', follow: true }] });
    const out = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'SH' });
    expect(out.ok).toBe(true);
    expect(out.result.lrbg).toBe('BG1');
    expect(out.result.lrbgTrack).toBe('T1');
    expect(out.result.sinceLrbgM).toBe(700);
    const labels = (t.graph.getDataModel().getCell(ETCS_OVERLAY_LAYER_ID)?.children ?? []).map((c) => String(c.getValue() ?? ''));
    expect(labels.some((l) => l.includes('position unknown'))).toBe(false);
  });
});

describe('gap 9b: after a change of orientation the LRBG is the group ahead of the new front', () => {
  const overlayTexts = (target: TestTarget): string[] => (target.graph.getDataModel().getCell(ETCS_OVERLAY_LAYER_ID)?.children ?? []).map((c) => String(c.getValue() ?? ''));

  it('straight track, groups on both sides: BG1 (ahead of the new front), not BG2 (behind it)', async () => {
    t = await l2();
    // runs nominal to 22.6: BG1 (20.7) passed, BG2 (22.85) ahead
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.6, follow: true }] });
    const before = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'FS' });
    expect(before.result).toMatchObject({ lrbg: 'BG1', sinceLrbgM: 1900 });
    expect(before.result.lrbgAhead).toBeUndefined();
    // change of cab: front 22.4 (the old rear), reverse
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', direction: 'reverse' }] });
    const tr = objectOf(t, 'TR1');
    expect(readAttr(tr.cell, 'rdTurnKm')).toBe('22.4');
    expect(readAttr(tr.cell, 'rdTurnTrack')).toBe('T1');
    const after = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'FS' });
    expect(after.ok).toBe(true);
    expect(after.result).toMatchObject({ lrbg: 'BG1', lrbgAhead: true, sinceLrbgM: 1700, orientationChanged: true });
    expect(overlayTexts(t).some((l) => l.includes('LRBG BG1 ahead'))).toBe(true);
    expect(overlayTexts(t).some((l) => l.includes('BG2'))).toBe(false);
    // drives back past BG1: BG1 in rear of the front, the normal rule again
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 20.6, follow: true }] });
    const passed = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'FS' });
    expect(passed.result).toMatchObject({ lrbg: 'BG1', sinceLrbgM: 100 });
    expect(passed.result.lrbgAhead).toBeUndefined();
  });

  it('turned in a scenario step: the step snapshot keeps the mark, the LRBG follows it', async () => {
    t = await l2();
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.6, follow: true }] });
    await executeAiTool(t, 'create_scenario', { name: 'Cab change' });
    const step = await executeAiTool(t, 'add_scenario_step', { scenario: 'Cab change', name: 'cab B', states: [{ id: 'TR1', direction: 'reverse' }] });
    expect(step.ok).toBe(true);
    const out = await executeAiTool(t, 'show_etcs_state', { train: 'TR1' });
    expect(out.result).toMatchObject({ lrbg: 'BG1', lrbgAhead: true });
  });

  it('no group ahead of the new front: position unknown (lrbg null), not the group behind it', async () => {
    t = await l2({ ...L2_LINE_SCRIPT, baliseGroups: (L2_LINE_SCRIPT.baliseGroups as Array<{ id: string }>).filter((g) => g.id !== 'BG1') });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 22.6, follow: true }] });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', direction: 'reverse' }] });
    const out = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'SR' });
    expect(out.ok).toBe(true);
    expect(out.result.lrbg).toBeNull();
    expect(out.result.confidenceM).toBeNull();
    expect(overlayTexts(t).some((l) => l.includes('position unknown: no balise group ahead after the change of orientation'))).toBe(true);
  });
});

describe('gap 10: coupled trains and train length to scale', () => {
  it('a 30 m loco is drawn at the pictogram size (no shorter), its front at its km; coupled trains are not an overlap', async () => {
    t = await l2({
      ...L2_LINE_SCRIPT,
      trains: [L2_LINE_SCRIPT.trains[0], { id: 'TR2', track: 'T1', at: 20.63, direction: 'nominal', etcsLevel: '2', length: 30 }],
    });
    const w1 = absoluteBounds(objectOf(t, 'TR1').cell)!.width;
    const w2 = absoluteBounds(objectOf(t, 'TR2').cell)!.width;
    expect(w1).toBeCloseTo(50, 1);
    // the library pictogram keeps its standard size: a loco shorter than it is drawn as the pictogram
    expect(w2).toBeCloseTo(50, 1);
    // the loco's front at its km: its right edge
    expect(absoluteBounds(objectOf(t, 'TR2').cell)!.x + w2).toBeCloseTo(absoluteBounds(objectOf(t, 'TR1').cell)!.x + w1 + 7.5, 0);
    const overlap = () => lintLayout(t.graph.getDataModel()).issues.filter((i) => i.rule === 'symbol-overlap' && i.ids.includes('TR1') && i.ids.includes('TR2'));
    expect(overlap().length).toBe(1);
    const out = await executeAiTool(t, 'set_states', { items: [{ id: 'TR2', coupledTo: 'TR1' }] });
    expect(out.result.coupled).toEqual([{ train: 'TR2', coupledTo: 'TR1' }]);
    expect(overlap()).toEqual([]);
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR2', coupledTo: '' }] });
    expect(overlap().length).toBe(1);
    const bad = await executeAiTool(t, 'set_states', { items: [{ id: 'TR2', coupledTo: 'TR9' }] });
    expect(JSON.stringify(bad.result.problems)).toContain('TR9');
  });

  it('coupledTo in the Railway Script', async () => {
    t = await l2({
      ...L2_LINE_SCRIPT,
      trains: [L2_LINE_SCRIPT.trains[0], { id: 'TR2', track: 'T1', at: 20.63, direction: 'nominal', etcsLevel: '2', length: 30, coupledTo: 'TR1' }],
    });
    expect(readAttr(objectOf(t, 'TR2').cell, 'rdCoupledTo')).toBe('TR1');
    expect(lintLayout(t.graph.getDataModel()).issues.filter((i) => i.rule === 'symbol-overlap' && i.ids.includes('TR2'))).toEqual([]);
  });
});

describe('gap 11: reversing area (RV) on the strip', () => {
  it('modeProfile RV from P138 / P139: start, length, V_REVERSE ceiling, D_REVERSE', async () => {
    t = await l2();
    await executeAiTool(t, 'set_balise_packets', {
      group: 'BG2',
      mode: 'append',
      packets: [
        { nid: 138, vars: { Q_DIR: 1, Q_SCALE: 1, D_STARTREVERSE: 150, L_REVERSEAREA: 800 } },
        { nid: 139, vars: { Q_DIR: 1, Q_SCALE: 1, D_REVERSE: 300, V_REVERSE: 15 } },
      ],
    });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 23.4, follow: true }] });
    const out = await executeAiTool(t, 'show_etcs_state', { train: 'TR1', mode: 'RV', speedKmh: 10, modeProfile: { mode: 'RV' } });
    expect(out.ok).toBe(true);
    expect(out.result.modeProfile).toMatchObject({ mode: 'RV', startKm: 23, endKm: 23.8, ceilingKmh: 15, maxReverseM: 300, reverseLimitKm: 23.1 });
    expect(out.result.permittedKmh).toBe(15);
    expect(overlayIssues(t)).toEqual([]);
  });
});

describe('gap 12: interlocking box on a line without an RBC', () => {
  it('place above a signal near the page top parks it above the layout, never under the track', async () => {
    t = await l2({ ...L2_LINE_SCRIPT, rbcs: [], trains: [{ ...L2_LINE_SCRIPT.trains[0], rbc: undefined }] });
    const trackTop = absoluteBounds(objectOf(t, 'T1').cell)!.y;
    const above = await executeAiTool(t, 'add_shapes', { shapes: [{ key: 'ixl', shape: 'Rectangle', label: 'Interlocking', width: 90, height: 26, place: { above: 'MB3', gap: 400 } }] });
    expect(above.ok).toBe(true);
    const id = String((above.result.added as Array<Record<string, unknown>>)[0].id);
    const box = absoluteBounds(t.graph.getDataModel().getCell(id)!)!;
    expect(box.y + box.height).toBeLessThan(trackTop);
    const parked = await executeAiTool(t, 'add_shapes', { shapes: [{ key: 'leu', shape: 'Rectangle', label: 'LEU', width: 60, height: 26, place: { park: true } }] });
    const pid = String((parked.result.added as Array<Record<string, unknown>>)[0].id);
    const pbox = absoluteBounds(t.graph.getDataModel().getCell(pid)!)!;
    expect(pbox.y + pbox.height).toBeLessThan(trackTop);
    expect(pbox.x >= box.x + box.width || pbox.x + pbox.width <= box.x).toBe(true);
  });
});
