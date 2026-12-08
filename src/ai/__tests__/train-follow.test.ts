/**
 * SUBSET-026 skill gaps (s026 run): tabs via MCP, one way to move a train (set_states at +
 * follow) that drives sections / signals / routes / points, the train-on-free-section check.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { executeAiTool, withPointsFade } from '../tools';
import { collectObjects, validateModel } from '../../railway/validation';
import { readStates } from '../../railway/state-apply';
import { readAttr } from '../../railway/object-data';
import type { AiTab, AiTabs } from '../target';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget;
afterEach(() => t?.destroy());

/** A short main-signal line with a siding (procedure 06 shunting). */
const LINE = {
  name: '06 Shunting by driver',
  page: { scale: 0.25 },
  tracks: [
    { id: 'T1', startKm: 20.0, endKm: 25.0 },
    { id: 'T2', startKm: 21.5, endKm: 22.4, bufferStops: ['end'] },
  ],
  points: [{ id: 'W1', track: 'T1', at: 21.5, to: 'T2', hand: 'right' }],
  signals: [
    { id: 'S1', track: 'T1', at: 21.0, direction: 'nominal', type: 'main' },
    { id: 'S3', track: 'T1', at: 23.0, direction: 'nominal', type: 'main' },
    { id: 'S5', track: 'T1', at: 24.5, direction: 'nominal', type: 'main' },
  ],
  axleCounters: [
    { id: 'AC0', track: 'T1', at: 20.2 },
    { id: 'AC1', track: 'T1', at: 21.0 },
    { id: 'AC2', track: 'T1', at: 23.0 },
    { id: 'AC3', track: 'T1', at: 24.5 },
  ],
  sections: [
    { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' },
    { id: 'TS1', track: 'T1', from: 'AC1', to: 'AC2' },
    { id: 'TS2', track: 'T1', from: 'AC2', to: 'AC3' },
    { id: 'TS21', track: 'T2', from: 21.5, to: 22.4 },
  ],
  trains: [{ id: 'TR1', track: 'T1', at: 20.6, direction: 'nominal', etcsLevel: '2', length: 200 }],
  routes: [
    { id: 'R1', from: 'S1', to: 'S3' },
    { id: 'R2', from: 'S3', to: 'S5' },
  ],
};

const objectsOf = (target: TestTarget) => collectObjects(target.graph.getDataModel());
const stateOf = (target: TestTarget, id: string) => {
  const o = objectsOf(target).find((x) => x.id === id);
  if (!o) throw new Error(`${id} missing`);
  return readStates(o.cell);
};

function fakeTabs(initial: string): AiTabs & { all: AiTab[] } {
  const all: AiTab[] = [{ id: 'tab-1', name: initial, active: true }];
  return {
    all,
    list: () => all.map((x) => ({ ...x })),
    create: (name) => {
      all.forEach((x) => (x.active = false));
      const tab = { id: `tab-${all.length + 1}`, name, active: true };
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

describe('tabs tool', () => {
  it('lists, opens a blank named tab, renames and selects tabs', async () => {
    t = createTestTarget();
    const tabs = fakeTabs('MA length and speed');
    t.tabs = tabs;
    const created = await executeAiTool(t, 'tabs', { action: 'new', name: '21 RBC/RBC handover' });
    expect(created.ok).toBe(true);
    expect(tabs.all.find((x) => x.active)?.name).toBe('21 RBC/RBC handover');
    await executeAiTool(t, 'tabs', { action: 'rename', tab: 1, name: '06 Shunting' });
    expect(tabs.all[0].name).toBe('06 Shunting');
    await executeAiTool(t, 'tabs', { action: 'select', tab: '06 shunting' });
    expect(tabs.all[0].active).toBe(true);
    const list = await executeAiTool(t, 'tabs', { action: 'list' });
    expect(list.result.tabs).toEqual([
      { tab: 1, id: 'tab-1', name: '06 Shunting', active: true },
      { tab: 2, id: 'tab-2', name: '21 RBC/RBC handover' },
    ]);
    const missing = await executeAiTool(t, 'tabs', { action: 'select', tab: 'Zzz' });
    expect(String(missing.result.error)).toContain('"06 Shunting"');
  });

  it('apply_railway_script names a fresh tab after the script, not a used one', async () => {
    t = createTestTarget();
    const tabs = fakeTabs('MA length and speed');
    t.tabs = tabs;
    const out = await executeAiTool(t, 'apply_railway_script', { data: LINE });
    expect(out.result.tabRenamed).toBe('06 Shunting by driver');
    expect(tabs.all[0].name).toBe('06 Shunting by driver');
    tabs.rename('tab-1', 'Mine');
    await executeAiTool(t, 'apply_railway_script', { data: { ...LINE, name: 'Other' } });
    expect(tabs.all[0].name).toBe('Mine');
  });

  it('is refused headless', async () => {
    t = createTestTarget();
    const out = await executeAiTool(t, 'tabs', { action: 'list' });
    expect(String(out.result.error)).toContain('not available');
  });
});

describe('set_states follow: the train drives the infrastructure', () => {
  it('occupies / frees sections, puts passed signals to stop, uses and releases routes', async () => {
    t = createTestTarget();
    await executeAiTool(t, 'apply_railway_script', { data: LINE });
    await executeAiTool(t, 'routes', { action: 'set', id: 'R1' });
    expect(stateOf(t, 'S1').aspect).toBe('proceed');
    let out = await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 20.9, follow: true }] });
    expect((out.result.follow as Record<string, Record<string, unknown>>).TR1.occupied).toEqual(['TS0']);
    out = await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.4, follow: true }] });
    const step2 = (out.result.follow as Record<string, Record<string, unknown>>).TR1;
    expect(step2.signalsToStop).toEqual(['S1']);
    expect(step2.routesInUse).toEqual(['R1']);
    expect(stateOf(t, 'S1').aspect).toBe('stop');
    expect(stateOf(t, 'TS1').state).toBe('occupied');
    expect(stateOf(t, 'TS0').state).toBe('free');
    expect(stateOf(t, 'R1').state).toBe('occupied');
    // on into TS2: TS1 left, R1 released
    await executeAiTool(t, 'routes', { action: 'set', id: 'R2' });
    out = await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 23.4, follow: true }] });
    const step3 = (out.result.follow as Record<string, Record<string, unknown>>).TR1;
    expect(step3.freed).toContain('TS1');
    expect(step3.routesReleased).toEqual(['R1']);
    expect(step3.signalsToStop).toEqual(['S3']);
    expect(stateOf(t, 'R1').state).toBe('free');
    expect(stateOf(t, 'R2').state).toBe('occupied');
    expect(validateModel(t.graph.getDataModel()).filter((i) => i.rule === 'train-section-state')).toEqual([]);
  });

  it('procedure 06: shunting into the siding runs over W1 (reverse) onto T2', async () => {
    t = createTestTarget();
    await executeAiTool(t, 'apply_railway_script', { data: LINE });
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.2, follow: true }] });
    expect(stateOf(t, 'TS1').state).toBe('occupied');
    const out = await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.6, track: 'T2', follow: true }] });
    expect(out.ok).toBe(true);
    const report = (out.result.follow as Record<string, Record<string, unknown>>).TR1;
    expect(report.points).toEqual({ W1: 'reverse' });
    expect(report.occupied).toEqual(['TS21']);
    expect(stateOf(t, 'W1').position).toBe('reverse');
    // the points position shows in image exports (the reverse fade overlay as cells)
    expect(withPointsFade(t.modelXml(), t.graph.getDataModel())).toContain('rd-points-fade-1');
    // 100 m on T2, the other 100 m of the 200 m train still on T1 (TS1 stays occupied)
    expect(stateOf(t, 'TS1').state).toBe('occupied');
    const train = objectsOf(t).find((o) => o.id === 'TR1')!;
    expect(readAttr(train.cell, 'rdTrackId')).toBe('T2');
    const t1y = objectsOf(t).find((o) => o.id === 'TS1')!.cell.getGeometry()!;
    expect(train.cell.getGeometry()!.y).toBeGreaterThan(Number(t1y.y) + 20);
    // the whole train in the siding: TS1 freed
    const deeper = await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.9, follow: true }] });
    expect((deeper.result.follow as Record<string, Record<string, unknown>>).TR1.freed).toEqual(['TS1']);
    expect(validateModel(t.graph.getDataModel()).filter((i) => i.rule === 'train-section-state')).toEqual([]);
  });

  it('a train left on a free section is reported once states are in use', async () => {
    t = createTestTarget();
    await executeAiTool(t, 'apply_railway_script', { data: LINE });
    expect(validateModel(t.graph.getDataModel()).filter((i) => i.rule === 'train-section-state')).toEqual([]);
    // moved without follow, one section state set elsewhere
    await executeAiTool(t, 'set_states', { items: [{ id: 'TR1', at: 21.4 }, { id: 'TS2', state: 'reserved' }] });
    const issues = validateModel(t.graph.getDataModel()).filter((i) => i.rule === 'train-section-state');
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain('TS1');
  });
});

describe('routes past a shunting signal (procedure 06)', () => {
  it('a train route runs past a shunting signal; a main signal in between is named in the problem', async () => {
    t = createTestTarget();
    const withShunt = { ...LINE, signals: [...LINE.signals, { id: 'SH1', track: 'T1', at: 21.35, direction: 'nominal', type: 'shunting' }] };
    await executeAiTool(t, 'apply_railway_script', { data: withShunt });
    expect(validateModel(t.graph.getDataModel()).filter((i) => i.rule === 'route-path')).toEqual([]);
    t.destroy();
    t = createTestTarget();
    const withMain = { ...LINE, signals: [...LINE.signals, { id: 'S2', track: 'T1', at: 22.0, direction: 'nominal', type: 'main' }] };
    await executeAiTool(t, 'apply_railway_script', { data: withMain });
    const found = await executeAiTool(t, 'routes', { action: 'find', from: 'S1', to: 'S3' });
    expect(String(found.result.problem)).toContain('S2');
  });
});
