/** AI tool renumber_objects: PKP parity on a Railway Script layout, route references follow, one undo step, conflicts. */
import { afterEach, describe, expect, it } from 'vitest';
import { readAttr } from '../../railway/object-data';
import { collectObjects } from '../../railway/validation';
import { executeAiTool } from '../tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

const LINE = `railwayScript: 1
name: Parity
tracks:
  - { id: T1, startKm: 0.000, endKm: 2.000 }
signals:
  - { id: A, track: T1, at: 0.200, direction: nominal, type: main }
  - { id: B, track: T1, at: 0.400, direction: reverse, type: main }
  - { id: C, track: T1, at: 1.600, direction: nominal, type: main }
  - { id: D, track: T1, at: 1.800, direction: reverse, type: main }
routes:
  - { id: R1, from: A, to: C }
  - { id: R2, from: D, to: B }
`;

let t: TestTarget;
afterEach(() => t?.destroy());

const byId = (target: TestTarget, kind: string): Map<string, Record<string, string>> =>
  new Map(
    collectObjects(target.graph.getDataModel())
      .filter((o) => o.kind.id === kind)
      .map((o) => [o.id, o.values] as const)
  );

describe('renumber_objects', () => {
  it('PKP parity: odd nominal, even reverse; routes follow; one undo step; dryRun changes nothing', async () => {
    t = createTestTarget();
    expect((await executeAiTool(t, 'apply_railway_script', { script: LINE })).ok).toBe(true);
    const input = { kinds: { signal: { template: 'S{n}', parity: 'oddNominal' } } };
    const dry = await executeAiTool(t, 'renumber_objects', { ...input, dryRun: true });
    expect(dry.ok).toBe(true);
    expect(dry.edits).toHaveLength(0);
    expect((dry.result.renames as Array<{ from: string; to: string }>).map((r) => `${r.from}>${r.to}`)).toEqual(['A>S1', 'B>S2', 'C>S3', 'D>S4']);

    const out = await executeAiTool(t, 'renumber_objects', input);
    expect(out.ok).toBe(true);
    expect(out.edits).toHaveLength(1);
    const routes = byId(t, 'route');
    expect(routes.get('R1')).toMatchObject({ entrySignal: 'S1', exitSignal: 'S3' });
    expect(routes.get('R2')).toMatchObject({ entrySignal: 'S4', exitSignal: 'S2' });
    expect([...byId(t, 'signal').keys()].sort()).toEqual(['S1', 'S2', 'S3', 'S4']);
    // stored on the diagram
    expect(readAttr(t.graph.getDataModel().getRoot(), 'rdNumbering')).toContain('oddNominal');
    t.undo();
    expect([...byId(t, 'signal').keys()].sort()).toEqual(['A', 'B', 'C', 'D']);
    expect(byId(t, 'route').get('R1')).toMatchObject({ entrySignal: 'A', exitSignal: 'C' });
  });

  it('conflicts change nothing and are returned', async () => {
    t = createTestTarget();
    await executeAiTool(t, 'apply_railway_script', { script: LINE });
    const out = await executeAiTool(t, 'renumber_objects', { kinds: { signal: { template: 'SIG' } } });
    expect(out.ok).toBe(false);
    expect(out.edits).toHaveLength(0);
    expect((out.result.conflicts as unknown[]).length).toBe(4);
  });
});
