import { afterEach, describe, expect, it } from 'vitest';
import { collectObjects } from '../../railway/validation';
import { TRACKSIDE_TYPES } from '../track-tools';
import { TRACKSIDE_TYPE_IDS } from '../tool-defs';
import { executeAiTool } from '../tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget;
afterEach(() => t?.destroy());

/**
 * What a model would write for "draw a two-track station" without looking at any geometry:
 * 2 tracks, 2 points, 4 signals, 3 track sections, 2 routes, 2 balise groups, line speed.
 */
export const LLM_STATION = {
  name: 'Stacja Testowa',
  tracks: [
    { id: 'T1', name: 'Tor 1', startKm: 10.0, endKm: 11.6, kind: 'main', speedLimit: 120 },
    { id: 'T2', name: 'Tor 2', startKm: 10.4, endKm: 11.2, kind: 'siding' },
  ],
  points: [
    { id: 'W1', track: 'T1', at: 10.4, to: 'T2', hand: 'right' },
    { id: 'W2', track: 'T1', at: 11.2, to: 'T2', hand: 'left' },
  ],
  signals: [
    { id: 'A', track: 'T1', at: 10.2, direction: 'nominal', type: 'main', aspects: 3 },
    { id: 'B1', track: 'T1', at: 11.0, direction: 'nominal', type: 'main' },
    { id: 'B2', track: 'T2', at: 11.0, direction: 'nominal', type: 'main' },
    { id: 'C', track: 'T1', at: 11.4, direction: 'nominal', type: 'main' },
  ],
  sections: [
    { id: 'TC1', track: 'T1', from: 10.0, to: 10.4 },
    { id: 'TC2', track: 'T1', from: 10.4, to: 11.2 },
    { id: 'TC3', track: 'T2', from: 10.4, to: 11.2 },
  ],
  baliseGroups: [
    { id: 'BG1', track: 'T1', at: 10.15, direction: 'nominal', nidC: 353, nidBg: 1, balises: 2 },
    { id: 'BG2', track: 'T1', at: 10.95, direction: 'nominal', nidC: 353, nidBg: 2, balises: 2 },
  ],
  routes: [
    { id: 'R1', from: 'A', to: 'B1' },
    { id: 'R2', from: 'A', to: 'B2', via: { W1: 'reverse' } },
  ],
};

const EXPECTED_IDS = {
  track: ['T1', 'T2'],
  points: ['W1', 'W2'],
  signal: ['A', 'B1', 'B2', 'C'],
  trackSection: ['TC1', 'TC2', 'TC3'],
  baliseGroup: ['BG1', 'BG2'],
  route: ['R1', 'R2'],
};

describe('Railway Script front door (semantic data in, geometry out)', () => {
  it('an LLM-shaped JSON station is drawn from library symbols, checks clean, read back with the same ids', async () => {
    t = createTestTarget();
    const out = await executeAiTool(t, 'apply_railway_script', { data: LLM_STATION });
    expect(out.result.errors ?? []).toEqual([]);
    expect(out.ok).toBe(true);
    expect(out.edits).toHaveLength(1);
    expect(out.result.mode).toBe('data');
    expect(out.result.ids).toMatchObject(EXPECTED_IDS);
    expect((out.result.checks as { errors: number }).errors).toBe(0);
    // the symbols come from the ERTMS library (not fallback boxes)
    const signal = collectObjects(t.graph.getDataModel()).find((o) => o.id === 'A')!;
    expect(signal.cell.getChildCount()).toBeGreaterThan(0);

    const check = await executeAiTool(t, 'check_drawing', {});
    expect(check.result.errors).toBe(0);

    const read = await executeAiTool(t, 'get_drawing', { scriptFormat: 'json' });
    expect(read.result.ids).toMatchObject(EXPECTED_IDS);
    const data = (read.result.railwayScript as { data: typeof LLM_STATION & { railwayScript: number } }).data;
    expect(data.railwayScript).toBe(1);
    expect(data.signals.map((s) => s.id)).toEqual(['A', 'B1', 'B2', 'C']);
    expect(data.routes.map((r) => r.id)).toEqual(['R1', 'R2']);

    // round trip: the read model applied again changes nothing
    const again = await executeAiTool(t, 'apply_railway_script', { data });
    expect(again.ok).toBe(true);
    expect(again.summary).toContain('unchanged');
  });

  it('patch: move a signal, change aspects, add points + track, delete, comments kept; one undo step', async () => {
    t = createTestTarget();
    await executeAiTool(t, 'apply_railway_script', {
      script: `railwayScript: 1
name: Line # my comment
tracks:
  - id: T1
    startKm: 0
    endKm: 2
    signals:
      - { id: S1, at: 0.2, direction: nominal, type: main }
      - { id: S2, at: 1.0, direction: nominal, type: main }
  - { id: T2, startKm: 0.6, endKm: 1.4, kind: siding }
signals:
  - { id: S3, track: T1, at: 1.8, direction: nominal, type: main }
routes:
  - { id: R1, from: S1, to: S2 }
`,
    });
    const patch = await executeAiTool(t, 'apply_railway_script', {
      patch: {
        upsert: {
          signals: [
            { id: 'S2', at: 1.1, aspects: 4 },
            { id: 'S4', track: 'T2', at: 1.2, direction: 'nominal', type: 'shunting' },
          ],
          points: [{ id: 'W1', track: 'T1', at: 0.6, to: 'T2', hand: 'right' }],
        },
        delete: ['S3'],
      },
    });
    expect(patch.result.errors ?? []).toEqual([]);
    expect(patch.ok).toBe(true);
    expect(patch.edits).toHaveLength(1);
    expect(patch.result.patch).toMatchObject({ added: ['S4', 'W1'], updated: ['S2'], deleted: ['S3'] });
    const text = t.scriptStore.get();
    expect(text).toContain('# my comment');
    expect(text).toMatch(/id: S2, at: 1\.1, direction: nominal, type: main, aspects: 4/);
    expect(text).not.toContain('S3');
    expect(patch.result.ids).toMatchObject({ signal: ['S1', 'S2', 'S4'], points: ['W1'] });
    t.undo();
    expect(collectObjects(t.graph.getDataModel()).some((o) => o.id === 'S3')).toBe(true);
  });

  it('validate_railway_script / dryRun report errors with line:col and what an apply would change, drawing nothing', async () => {
    t = createTestTarget();
    const bad = await executeAiTool(t, 'validate_railway_script', { script: 'railwayScript: 1\ntracks:\n  - { id: T1, startKm: 0, endKm: 1 }\nsignals:\n  - { id: S1, track: T9, at: 0.5 }\n' });
    expect(bad.ok).toBe(true);
    expect(bad.result.valid).toBe(false);
    const errors = bad.result.errors as Array<{ line: number; message: string }>;
    expect(errors[0].line).toBe(5);
    expect(errors[0].message).toContain('T9');
    const dry = await executeAiTool(t, 'apply_railway_script', { data: LLM_STATION, dryRun: true });
    expect(dry.ok).toBe(true);
    expect(dry.result.applied).toBe(false);
    expect(dry.result.wouldAdd).toEqual(expect.arrayContaining(['signal:A', 'route:R2']));
    expect(dry.edits).toHaveLength(0);
    expect(collectObjects(t.graph.getDataModel())).toHaveLength(0);
    const two = await executeAiTool(t, 'apply_railway_script', { data: LLM_STATION, script: 'railwayScript: 1' });
    expect(String(two.result.error)).toContain('exactly one of');
  });

  it('get_railway_script returns YAML text or a JSON object; describe_railway_script gives grammar, patch and examples', async () => {
    t = createTestTarget();
    await executeAiTool(t, 'apply_railway_script', { data: LLM_STATION });
    const yaml = await executeAiTool(t, 'get_railway_script', {});
    expect(String(yaml.result.text)).toContain('railwayScript: 1');
    expect(yaml.result.inSyncWithDrawing).toBe(true);
    const json = await executeAiTool(t, 'get_railway_script', { format: 'json' });
    expect((json.result.data as { tracks: unknown[] }).tracks).toHaveLength(2);
    expect(json.result.ids).toMatchObject(EXPECTED_IDS);
    const ref = await executeAiTool(t, 'describe_railway_script', {});
    expect(String(ref.result.units)).toContain('kilometre');
    expect(String(ref.result.keys)).toContain('signals');
    expect(String(ref.result.patch)).toContain('upsert');
    expect(ref.result.examples).toHaveLength(2);
    const only = await executeAiTool(t, 'describe_railway_script', { topic: 'patch' });
    expect(Object.keys(only.result)).toEqual(['patch']);
  });

  it('place_on_track puts platforms and km posts at km positions, upserts by id, get_drawing lists them', async () => {
    expect([...TRACKSIDE_TYPE_IDS]).toEqual([...TRACKSIDE_TYPES]);
    t = createTestTarget();
    await executeAiTool(t, 'apply_railway_script', { data: LLM_STATION });
    const out = await executeAiTool(t, 'place_on_track', {
      items: [
        { id: 'P1', type: 'platform', track: 'T2', from: 10.6, to: 11.0, label: 'Peron 1' },
        { id: 'KM11', type: 'kmPost', track: 'T1', at: '11+000' },
      ],
    });
    expect(out.ok).toBe(true);
    expect(out.edits).toHaveLength(1);
    const placed = out.result.placed as Array<{ id: string; cell: string; w: number; x: number }>;
    const model = t.graph.getDataModel();
    const platform = model.getCell(placed[0].cell)!;
    expect((platform.getValue() as Element).getAttribute('label')).toBe('Peron 1');
    expect(placed[0].w).toBeGreaterThan(50); // 400 m at 0.5 units per metre = 200
    const read = await executeAiTool(t, 'get_drawing', { includeScript: false });
    expect(read.result.trackside).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'P1', type: 'platform', track: 'T2', from: 10.6, to: 11 }), expect.objectContaining({ id: 'KM11', type: 'kmPost', at: 11, label: '11+000' })])
    );
    const again = await executeAiTool(t, 'place_on_track', { items: [{ id: 'P1', type: 'platform', track: 'T2', from: 10.5, to: 11.1 }], remove: ['KM11'] });
    expect(again.result.removed).toEqual(['KM11']);
    const after = await executeAiTool(t, 'get_drawing', { includeScript: false });
    expect(after.result.trackside).toHaveLength(1);
    const bad = await executeAiTool(t, 'place_on_track', { items: [{ id: 'X', track: 'T9', at: 1 }] });
    expect(String(bad.result.error)).toContain('T1, T2');
  });
});
