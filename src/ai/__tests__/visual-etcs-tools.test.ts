/**
 * Tools added while learning to draw through MCP: check_layout (visual lint), show_etcs_state (on-board
 * overlay: confidence, MA, EoA / SvL, DMI, chart), trains moved by set_states, recompute_balise_data
 * create, png/svg exports without the routes layer, crossovers from partner points, signal ID labels,
 * trackside items choosing the freer side.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ROUTES_LAYER_ID } from '../../railway/route-store';
import { confidenceInterval } from '../etcs-overlay-tool';
import { L2_LINE_SCRIPT } from '../skills/skills-etcs';
import { STATION_SCRIPT } from '../skills/skills-layout';
import { executeAiTool, withoutLayer } from '../tools';
import { clearGap, itemBlocked } from '../track-tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget | null = null;
afterEach(() => {
  t?.destroy();
  t = null;
});

async function run(name: string, input: Record<string, unknown> = {}): Promise<{ ok: boolean; summary: string; result: Record<string, unknown> }> {
  const r = await executeAiTool(t!, name, input);
  return { ok: r.ok, summary: r.summary, result: r.result as Record<string, unknown> };
}
const overlayCells = (): string[] => t!.modelXml().match(/<mxCell id="rd-etcs-overlay-[^"]+"/g) ?? [];

describe('check_layout', () => {
  it('a clean station has no issues; a shape on a signal and a shape off the page are found; skip leaves rules out', async () => {
    t = createTestTarget();
    const applied = await run('apply_railway_script', { data: STATION_SCRIPT });
    expect(applied.result.layout).toEqual({ issues: 0 });
    expect((await run('check_layout')).result.total).toBe(0);
    const s1 = t.graph.getDataModel().getCell('rs-signal:S1')!.getGeometry()!;
    await run('add_shapes', { shapes: [{ shape: 'Rectangle', label: 'Box', x: s1.x + 30, y: s1.y + 5, width: 40, height: 20 }, { shape: 'Rectangle', label: 'Off', x: -200, y: -200, width: 40, height: 20 }] });
    const lint = await run('check_layout');
    const counts = lint.result.counts as Record<string, number>;
    expect(counts['off-page']).toBe(1);
    expect((counts['symbol-overlap'] ?? 0) + (counts['label-overlap'] ?? 0)).toBeGreaterThan(0);
    expect(lint.summary).toMatch(/^Layout: \d+ issue\(s\) \(/);
    const skipped = await run('check_layout', { skip: ['off-page', 'symbol-overlap', 'label-overlap', 'label-on-track', 'edge-through-symbol'] });
    expect((skipped.result.counts as Record<string, number>)['off-page']).toBeUndefined();
  });
});

describe('Railway Script drawing', () => {
  it('crossover from partner points, routes through it, signal ID labels by direction', async () => {
    t = createTestTarget();
    await run('apply_railway_script', { data: STATION_SCRIPT });
    const routes = (await run('routes', { action: 'list' })).result.routes as Array<{ id: string; points?: unknown }>;
    expect(routes.map((r) => r.id)).toEqual(['R1', 'R2', 'R3']);
    const r3 = JSON.stringify(routes.find((r) => r.id === 'R3'));
    expect(r3).toContain('W1');
    const xml = t.modelXml();
    expect(xml).toMatch(/label="%rdId%"[^>]*rdId="S1"[^>]*rdDirection="nominal"[\s\S]*?verticalLabelPosition=bottom/);
    const s2 = xml.slice(xml.indexOf('rdId="S2"'));
    expect(s2.slice(0, 900)).toMatch(/verticalLabelPosition=top/);
    // the crossover is the two partner points only (no connector track)
    expect((await run('get_drawing')).result).toMatchObject({ railwayObjects: { track: 2, points: 2 } });
  });
});

describe('ETCS on-board overlay and train moves', () => {
  it('confidence grows with the distance from the LRBG', () => {
    expect(confidenceInterval(0)).toBe(5);
    expect(confidenceInterval(900)).toBe(50);
    expect(confidenceInterval(1000, 2, 1)).toBe(12);
  });

  it('set_states moves the train (script follows, route states kept); show_etcs_state draws, replaces and clears the overlay', async () => {
    t = createTestTarget();
    await run('apply_railway_script', { data: L2_LINE_SCRIPT });
    await run('routes', { action: 'set', id: 'R1' });
    expect((await run('set_states', { items: [{ id: 'TR1', at: 21.6 }] })).ok).toBe(true);
    const script = (await run('get_railway_script', { format: 'json' })).result as { data: { trains: Array<{ at: number }>; sections: Array<{ id: string; state?: string }> } };
    expect(script.data.trains[0].at).toBe(21.6);
    expect(script.data.sections.find((s) => s.id === 'TS1')?.state).toBe('reserved');

    const fs = await run('show_etcs_state', { train: 'TR1', routes: ['R1'], mode: 'FS', level: '2', speedKmh: 100 });
    expect(fs.summary).toBe('ETCS state of TR1 (FS, L2): front 21+600 ±50 m, MA to MB3');
    expect(fs.result).toMatchObject({ lrbg: 'BG1', sinceLrbgM: 900, confidenceM: 50, minSafeFrontKm: 21.55, maxSafeFrontKm: 21.65, ma: { eoa: 'MB3', eoaKm: 23, lengthM: 1400, lineSpeedKmh: 120 }, mode: 'FS', modeName: 'Full Supervision' });
    expect((fs.result.ma as { svlKm: number }).svlKm).toBeGreaterThan(23);
    const n = overlayCells().length;
    expect(n).toBe(fs.result.cells);
    expect(t.modelXml()).toContain('Full Supervision');

    const sb = await run('show_etcs_state', { train: 'TR1', mode: 'SB', level: '2', confidence: false, message: 'position unknown' });
    expect(sb.summary).toBe('ETCS state of TR1 (SB, L2): front 21+600, no MA');
    expect(sb.result.ma).toBeUndefined();
    expect(overlayCells().length).toBe(sb.result.cells);
    expect(overlayCells().length).toBeLessThan(n);

    expect((await run('show_etcs_state', { clear: true })).result).toEqual({ cleared: true });
    expect(overlayCells()).toEqual([]);
    expect((await run('show_etcs_state', { train: 'NOPE' })).ok).toBe(false);
  });

  it('recompute_balise_data create adds linking, gradient and speed profile packets; the last group cannot link', async () => {
    t = createTestTarget();
    await run('apply_railway_script', { data: L2_LINE_SCRIPT });
    const r = await run('recompute_balise_data', { create: [5, 21, 27], apply: true });
    const groups = r.result.groups as Array<{ group: string; created: number[]; notCreated?: string[] }>;
    expect(groups.find((g) => g.group === 'BG1')!.created).toEqual([5, 21, 27]);
    expect(groups.find((g) => g.group === 'BG2')!.created).toEqual([5, 21, 27]);
    const last = groups.find((g) => g.group === 'BG3')!;
    expect(last.created).toEqual([21, 27]);
    expect(last.notCreated![0]).toMatch(/^packet 5/);
    const bg1 = (await run('get_balise_data', { group: 'BG1' })).result as { packets: Array<{ nid: number }> };
    expect(bg1.packets.map((p) => p.nid)).toEqual(expect.arrayContaining([5, 21, 27]));
  });
});

describe('helpers', () => {
  it('withoutLayer drops the routes layer and keeps the rest', () => {
    const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="${ROUTES_LAYER_ID}" parent="0"/><mxCell id="a" parent="${ROUTES_LAYER_ID}" edge="1"/><mxCell id="b" parent="1" vertex="1"/></root></mxGraphModel>`;
    const out = withoutLayer(xml, ROUTES_LAYER_ID);
    expect(out).toContain('id="b"');
    expect(out).not.toContain(`id="${ROUTES_LAYER_ID}"`);
    expect(out).not.toContain('id="a"');
  });

  it('trackside items: clearGap leaves room for symbols, itemBlocked sees a symbol on one side', () => {
    const signalBelow = { x: 100, y: 108, w: 40, h: 20 };
    expect(clearGap([signalBelow], 110, 10, 100, 'below')).toBeGreaterThan(10);
    expect(clearGap([], 110, 10, 100, 'below')).toBe(10);
    expect(itemBlocked([signalBelow], 110, 10, 100, 'below', 10, 20)).toBe(true);
    expect(itemBlocked([signalBelow], 110, 10, 100, 'above', 10, 20)).toBe(false);
  });
});
