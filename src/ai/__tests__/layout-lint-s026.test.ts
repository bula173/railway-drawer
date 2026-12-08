/**
 * check_layout findings from the SUBSET-026 chapter 5 drawing run (procedures 01, 15, 16, 18, 21):
 * a marker board over an axle counter ID, a balise group frame on a section ID, radio links through
 * labels, the ETCS overlay MA text beyond the SvL, and the two-RBC layout (RBCs over their share of
 * the line, an interlocking kept off the NRBC link, one radio lane / drop per RBC).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Geometry } from '@maxgraph/core';
import type { Cell } from '@maxgraph/core';
import { absoluteBounds, edgePolyline } from '../../railway/geometry';
import { displayedLabel, edgeLabelBox, lintLayout, styleOf } from '../../railway/layout-lint';
import { ETCS_OVERLAY_LAYER_ID } from '../etcs-overlay-tool';
import { executeAiTool } from '../tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget | null = null;
afterEach(() => {
  t?.destroy();
  t = null;
});

async function run(name: string, input: Record<string, unknown> = {}): Promise<{ ok: boolean; result: Record<string, unknown> }> {
  const r = await executeAiTool(t!, name, input);
  return { ok: r.ok, result: r.result as Record<string, unknown> };
}

interface Issue {
  rule: string;
  message: string;
  ids: string[];
}
const issues = (): Issue[] => lintLayout(t!.graph.getDataModel(), { maxIssues: 300 }).issues as Issue[];

/** The s026 test line: km 20..28, a marker board every 2 km with an axle counter on the same km, a BG 300 m in rear. */
function s026Line(rbcs: string[], extraSignals: Array<Record<string, unknown>> = []): Record<string, unknown> {
  const signals: Array<Record<string, unknown>> = [];
  const axleCounters = [{ id: 'AC0', track: 'T1', at: 20.2 }];
  const baliseGroups: Array<Record<string, unknown>> = [];
  const sections: Array<Record<string, unknown>> = [
    { id: 'TSA', track: 'T1', from: 20, to: 'AC0' },
    { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' },
  ];
  for (let i = 0; i < 4; i++) {
    const km = 21 + 2 * i;
    signals.push({ id: `MB${2 * i + 1}`, track: 'T1', at: km, direction: 'nominal', type: 'markerBoard' });
    axleCounters.push({ id: `AC${i + 1}`, track: 'T1', at: km });
    baliseGroups.push({ id: `BG${i + 1}`, track: 'T1', at: km - 0.3, direction: 'nominal', nidC: 353, nidBg: 101 + i, balises: 2 });
    sections.push(i < 3 ? { id: `TS${i + 1}`, track: 'T1', from: `AC${i + 1}`, to: `AC${i + 2}` } : { id: 'TS4', track: 'T1', from: 'AC4', to: 28 });
  }
  return {
    name: 's026',
    page: { scale: 0.25 },
    tracks: [{ id: 'T1', startKm: 20, endKm: 28, speedLimit: 160 }],
    signals: [...signals, ...extraSignals],
    axleCounters,
    sections,
    baliseGroups,
    rbcs: rbcs.map((id, i) => ({ id, nidC: 353, nidRbc: i + 1 })),
    trains: [{ id: 'TR1', track: 'T1', at: 22.2, direction: 'nominal', etcsLevel: '2', length: 200, maxSpeed: 160, rbc: 'RBC1' }],
    routes: [
      { id: 'R1', from: 'MB1', to: 'MB3' },
      { id: 'R2', from: 'MB3', to: 'MB5' },
      { id: 'R3', from: 'MB5', to: 'MB7' },
    ],
  };
}

const cell = (id: string): Cell => t!.graph.getDataModel().getCell(id)!;
const setStyleKeys = (c: Cell, keys: Record<string, string>): void => {
  const model = t!.graph.getDataModel();
  const style = { ...(c.getStyle() as Record<string, unknown>), ...keys };
  model.setStyle(c, style as never);
};

describe('check_layout: labels on railway symbols', () => {
  it('reverse marker boards on the axle counter km: the AC IDs go past the boards; an ID inside a board is reported', async () => {
    t = createTestTarget();
    const reverse = [
      { id: 'MB2', track: 'T1', at: 21.0, direction: 'reverse', type: 'markerBoard' },
      { id: 'MB4', track: 'T1', at: 23.0, direction: 'reverse', type: 'markerBoard' },
    ];
    await run('apply_railway_script', { data: s026Line(['RBC1'], reverse) });
    expect(issues().filter((i) => i.rule === 'label-overlap')).toEqual([]);
    // the ID written inside the board (as before the fix: containment counted as "text in a box")
    setStyleKeys(cell('rs-axleCounter:AC1'), { labelPosition: 'center', verticalLabelPosition: 'top', align: 'center', verticalAlign: 'middle', spacingLeft: '0', spacingRight: '0' });
    const hit = issues().find((i) => i.rule === 'label-overlap' && i.ids.includes('AC1'));
    expect(hit?.ids).toEqual(['AC1', 'MB2']);
  });

  it('a balise group frame touching a section ID is reported', async () => {
    t = createTestTarget();
    await run('apply_railway_script', { data: s026Line(['RBC1']) });
    expect(issues().filter((i) => i.rule === 'label-overlap')).toEqual([]);
    const ts = cell('rs-trackSection:TS1');
    const g = ts.getGeometry()!;
    const box = edgeLabelBox(edgePolyline(ts)!, styleOf(ts), displayedLabel(ts), { x: g.relative ? Number(g.x) || 0 : 0, offset: { x: Number(g.offset?.x) || 0, y: Number(g.offset?.y) || 0 } });
    const bg = cell('rs-baliseGroup:BG2');
    const bb = absoluteBounds(bg)!;
    const ng = bg.getGeometry()!.clone();
    // the frame's left edge 1 unit inside the label's right end, its top at the label's middle
    ng.x += box.x + box.w - 1 - bb.x;
    ng.y += box.y + box.h / 2 - bb.y;
    t.graph.getDataModel().setGeometry(bg, ng);
    expect(issues().some((i) => i.rule === 'label-overlap' && i.ids.includes('TS1') && i.ids.includes('BG2'))).toBe(true);
  });
});

describe('two RBCs (RBC-RBC handover)', () => {
  it('RBCs over their share of the line, the interlocking off the NRBC link, one radio lane / drop per RBC', async () => {
    t = createTestTarget();
    await run('apply_railway_script', { data: s026Line(['RBC1', 'RBC2']) });
    const r1 = absoluteBounds(cell('rs-rbc:RBC1'))!;
    const r2 = absoluteBounds(cell('rs-rbc:RBC2'))!;
    expect(r2.x - r1.x).toBeGreaterThan(600);
    const added = await run('add_shapes', {
      shapes: [{ key: 'ixl', shape: 'Rectangle', label: 'Interlocking', width: 90, height: 26, place: { rightOf: 'RBC1', gap: 200 } }],
      edges: [
        { from: 'RBC1', to: 'ixl', preset: 'bidirectional', label: 'RBC–IXL' },
        { from: 'RBC1', to: 'TR1', preset: 'radio' },
        { from: 'RBC1', to: 'RBC2', preset: 'bidirectional', label: 'NRBC' },
        { from: 'RBC2', to: 'TR1', preset: 'radio' },
      ],
    });
    const ixl = (added.result.added as Array<Record<string, unknown>>)[0];
    // right of RBC1 the interlocking would sit on the NRBC link to RBC2: it goes left, with a note
    expect(Number(ixl.x) + Number(ixl.w)).toBeLessThan(r1.x);
    expect(String(ixl.note)).toMatch(/leftOf/);
    const radios = (added.result.edges as string[]).map((id) => cell(id)).filter((e) => styleOf(e).rdRadio === '1');
    expect(radios).toHaveLength(2);
    const drop = (e: Cell): { x: number; y: number } => {
      const pts = e.getGeometry()!.points!;
      return { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y };
    };
    const [a, b] = radios.map(drop);
    expect(Math.abs(a.y - b.y) >= 8 || Math.abs(a.x - b.x) >= 8).toBe(true);
    const lint = issues();
    expect(lint.filter((i) => ['edge-through-symbol', 'label-crossed', 'label-overlap', 'symbol-overlap'].includes(i.rule))).toEqual([]);
  });

  it('the radio link routes around a trackside label over the train; one drawn through it is reported (label-crossed)', async () => {
    t = createTestTarget();
    await run('apply_railway_script', { data: s026Line(['RBC1']) });
    await run('place_on_track', { items: [{ id: 'BRD', track: 'T1', type: 'label', at: 22.1, label: 'RBC1 | RBC2 border', side: 'above' }] });
    await run('add_shapes', { edges: [{ from: 'RBC1', to: 'TR1', preset: 'radio' }] });
    const crossed = (): boolean => issues().some((i) => i.rule === 'label-crossed' && i.message.includes('RBC1 | RBC2 border'));
    expect(crossed()).toBe(false);
    const train = absoluteBounds(cell('rs-train:TR1'))!;
    const rbc = absoluteBounds(cell('rs-rbc:RBC1'))!;
    const x = train.x + train.width / 2;
    await run('add_shapes', { edges: [{ from: 'RBC1', to: 'TR1', preset: 'radio', waypoints: [{ x: rbc.x + rbc.width / 2, y: rbc.y + rbc.height + 10 }, { x, y: rbc.y + rbc.height + 10 }] }] });
    expect(crossed()).toBe(true);
  });
});

describe('check_layout: ETCS overlay MA text', () => {
  it('the "MA →" text beyond the SvL marker is reported (ma-label)', async () => {
    t = createTestTarget();
    await run('apply_railway_script', { data: s026Line(['RBC1']) });
    expect((await run('show_etcs_state', { train: 'TR1', routes: ['R2'], mode: 'FS', level: '2', speedKmh: 100 })).ok).toBe(true);
    const layer = cell(ETCS_OVERLAY_LAYER_ID);
    const texts = (layer.getChildren() ?? []).filter((c) => c.isVertex());
    const ma = texts.find((c) => displayedLabel(c).startsWith('MA'))!;
    const svl = texts.find((c) => displayedLabel(c) === 'SvL')!;
    const ok = ma.getGeometry()!.clone();
    ok.x = absoluteBounds(svl)!.x - 3 - 220;
    t.graph.getDataModel().setGeometry(ma, ok);
    expect(issues().filter((i) => i.rule === 'ma-label')).toEqual([]);
    const sg = absoluteBounds(svl)!;
    t.graph.getDataModel().setGeometry(ma, new Geometry(sg.x + 10, ok.y, ok.width, ok.height));
    const hit = issues().find((i) => i.rule === 'ma-label');
    expect(hit?.message).toMatch(/beyond the SvL/);
  });
});
