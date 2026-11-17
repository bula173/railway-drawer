/**
 * AI tool generate_test_spec: test cases from a scenario built on the "Level transition" template
 * (state changes in When, requirement IDs set in one undoable edit, file download), errors.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { AI_TOOLS } from '../tool-defs';
import { executeAiTool } from '../tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget | null = null;
afterEach(() => {
  t?.destroy();
  t = null;
});

async function withScenario(): Promise<TestTarget> {
  const target = createTestTarget();
  expect((await executeAiTool(target, 'insert_template', { id: 'ertms-tpl-22', mode: 'intoTab' })).ok).toBe(true);
  const built = await executeAiTool(target, 'build_scenario', {
    name: 'Entry',
    steps: [
      { name: 'Initial' },
      { name: 'Signal clears', states: [{ id: 'TC1', state: 'reserved' }, { id: 'S2', aspect: 'proceed' }], text: '## Expected\nS2 shows proceed' },
      { name: 'Train in TC2', states: [{ id: 'TC2', state: 'occupied' }] },
    ],
  });
  expect(built.ok).toBe(true);
  return target;
}

describe('generate_test_spec', () => {
  it('is a declared, mutating tool', () => {
    expect(AI_TOOLS.find((d) => d.name === 'generate_test_spec')?.mutating).toBe(true);
  });

  it('derives test cases, sets requirement IDs (one undo step) and downloads the file', async () => {
    t = await withScenario();
    const out = await executeAiTool(t, 'generate_test_spec', {
      scenario: 'Entry',
      prefix: 'ATP-',
      format: 'xlsx',
      requirements: ['SRS-1'],
      stepRequirements: [{ step: 2, requirements: ['SRS-2', 'SRS-3'] }],
    });
    expect(out.ok).toBe(true);
    expect(out.edits).toHaveLength(1);
    const cases = out.result.cases as Array<{ id: string; requirements: string[]; steps: Array<{ when: string; changes?: string[]; expected?: string }> }>;
    expect(cases).toHaveLength(1);
    expect(cases[0].id).toBe('ATP-001');
    expect(cases[0].requirements).toEqual(['SRS-1', 'SRS-2', 'SRS-3']);
    expect(cases[0].steps[1].changes?.join('\n')).toMatch(/S2: stop → proceed/);
    expect(cases[0].steps[1].expected).toBe('S2 shows proceed');
    expect(cases[0].steps[2].changes?.join('\n')).toContain('TC2: free → occupied');
    expect(t.downloads).toEqual([{ name: 'Test diagram - test specification.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }]);
    expect(t.scenarioSet.list()[0].requirements).toEqual(['SRS-1']);
    t.undo();
    expect(t.scenarioSet.list()[0].requirements).toBeUndefined();
    expect(t.scenarioSet.list()[0].steps[1].requirements).toBeUndefined();
  });

  it('only returns the cases without "format" and reports bad input without changes', async () => {
    t = await withScenario();
    const plain = await executeAiTool(t, 'generate_test_spec', {});
    expect(plain.ok).toBe(true);
    expect(plain.edits).toHaveLength(0);
    expect(t.downloads).toHaveLength(0);
    const bad = await executeAiTool(t, 'generate_test_spec', { requirements: ['X'] });
    expect(bad.ok).toBe(false);
    expect(String(bad.result.error)).toMatch(/need "scenario"/);
    const step = await executeAiTool(t, 'generate_test_spec', { scenario: 'Entry', stepRequirements: [{ step: 9, requirements: ['X'] }] });
    expect(step.ok).toBe(false);
    expect(step.edits).toHaveLength(0);
  });
});
