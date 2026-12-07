/**
 * AI tool get_speed_profile: schema (read-only, in the system prompt), profile + key points +
 * warnings, presets move the curves, curve samples, between two signals, unknown route errors with
 * the valid ids, the drawing unchanged.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { importDrawioXmlIntoModel } from '../../services/drawio-xml';
import { speedLayout } from '../../railway/speed-profile/__tests__/fixtures';
import { getToolDef } from '../tool-defs';
import { buildSystemPrompt } from '../system-prompt';
import { executeAiTool } from '../tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget | null = null;
afterEach(() => {
  t?.destroy();
  t = null;
});

function target(): TestTarget {
  t = createTestTarget();
  importDrawioXmlIntoModel(speedLayout({ tc: { TC1: 'rdSpeedLimit="100" rdGradient="5"', TC2: 'rdSpeedLimit="60"', TC3: 'rdSpeedLimit="80"' } }), t.graph.getDataModel());
  t.fx.commands.clearHistory();
  return t;
}

interface Result {
  path: string;
  eoaM: number;
  svlM: number;
  ssp: Array<{ fromM: number; toM: number; kmh: number | null }>;
  markers: Array<{ kind: string; id: string }>;
  keyPoints: { indicationM: number; ebiM: number; lineSpeedKmh: number };
  warnings: string[];
  train: { preset: string };
  curves?: Array<Record<string, number | null>>;
}

describe('get_speed_profile', () => {
  it('is defined, read-only, mentioned in the system prompt', () => {
    const def = getToolDef('get_speed_profile')!;
    expect(def.mutating).toBe(false);
    expect(buildSystemPrompt()).toContain('get_speed_profile');
  }, 30_000);

  it('returns the profile, key points and warnings; a preset moves the curves; the drawing is unchanged', async () => {
    const tg = target();
    const before = tg.modelXml();
    const out = await executeAiTool(tg, 'get_speed_profile', { routes: ['R1'], curvePoints: 20 });
    expect(out.ok).toBe(true);
    const r = out.result as unknown as Result;
    expect([r.path, r.eoaM, r.svlM, r.train.preset]).toEqual(['R1', 400, 600, 'etcs']);
    expect(r.ssp.map((s) => s.kmh)).toEqual([100, 60, 80]);
    expect(r.markers.map((m) => m.kind)).toContain('eoa');
    expect(r.keyPoints.lineSpeedKmh).toBe(100);
    expect(r.warnings.join('\n')).toMatch(/indication-before-signal/);
    expect(r.curves!.length).toBeGreaterThan(10);
    expect(Object.keys(r.curves![0])).toEqual(['s', 'mrsp', 'ebd', 'ebi', 'sbd', 'sbi', 'warning', 'permitted', 'indication']);
    const freight = (await executeAiTool(tg, 'get_speed_profile', { routes: ['R1'], train: { preset: 'freight' } })).result as unknown as Result;
    expect(freight.train.preset).toBe('freight');
    expect(freight.keyPoints.indicationM).toBeLessThan(r.keyPoints.indicationM);
    expect(tg.modelXml()).toBe(before);
  }, 30_000);

  it('between two signals; unknown route -> error with the valid ids', async () => {
    const tg = target();
    const between = await executeAiTool(tg, 'get_speed_profile', { from: 'S1', to: 'S3' });
    expect((between.result as unknown as Result).path).toBe('S1 → S3');
    const bad = await executeAiTool(tg, 'get_speed_profile', { routes: ['R9'] });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).toMatch(/R9.*routes: .*R1/);
  }, 30_000);
});
