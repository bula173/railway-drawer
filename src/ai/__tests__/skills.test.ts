/**
 * Guided workflows (src/ai/skills): content lint (every tool named exists, every example input is
 * valid), the worked examples run through the headless core (check_drawing 0 errors, check_layout
 * 0 issues), the lessons doc is in sync, and the get_skill tool.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDrawioFile } from '../../../tools/mcp-local/src/headless-core';
import { checkInput } from '../schema-check';
import { SKILLS, SKILL_NAMES, getSkill, renderSkill } from '../skills';
import { LESSONS_MD } from '../skills/lessons';
import { DESCRIPTION_EXAMPLE } from '../skills/skills-description';
import { RESOURCES, getResource } from '../skills/resources';
import { AI_TOOLS } from '../tool-defs';
import { executeAiTool } from '../tools';
import { createTestTarget } from './helpers';

const PUBLIC = resolve(__dirname, '../../../public');
const TOOL_NAMES = new Set<string>(AI_TOOLS.map((t) => t.name));
/** Not available headless (png rendering, browser downloads). */
const BROWSER_ONLY = new Set(['export_drawing', 'export_scenario', 'view_scenario']);

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('skills content', () => {
  it('has every named skill once, with title, description, body and an example', () => {
    expect(SKILLS.map((s) => s.name)).toEqual([...SKILL_NAMES]);
    for (const s of SKILLS) {
      expect(s.title.length, s.name).toBeGreaterThan(5);
      expect(s.description.length, s.name).toBeGreaterThan(30);
      expect(s.example.length, s.name).toBeGreaterThan(1);
      expect(s.body, s.name).not.toContain('`');
    }
  });

  it('names only existing tools; every example call is valid against its schema', () => {
    for (const s of SKILLS) {
      const text = renderSkill(s);
      for (const word of new Set(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])) expect(TOOL_NAMES.has(word), `${s.name}: "${word}" is not a tool`).toBe(true);
      for (const call of [...s.example, ...(s.moreExamples ?? []).flatMap((x) => x.calls)]) {
        const def = AI_TOOLS.find((t) => t.name === call.tool);
        expect(def, `${s.name}: ${call.tool}`).toBeTruthy();
        expect(checkInput(call.input, def!.input_schema), `${s.name}: ${call.tool}`).toEqual([]);
      }
    }
  });

  it('every skill ends with the three-way verification and the references', () => {
    for (const s of SKILLS) {
      const text = renderSkill(s, { [s.args[0].name]: 'X1' });
      expect(text).toContain(`- ${s.args[0].name}: X1`);
      expect(text).toMatch(/check_drawing[\s\S]*check_layout[\s\S]*export_drawing \{"format": "png"\} and look at the image/);
      expect(text).toContain('railway-drawer://docs/lessons');
      expect(text).toContain('~~~json');
    }
  });

  const EXAMPLES = SKILLS.flatMap((s) => [[s.name, 'main'], ...(s.moreExamples ?? []).map((x) => [s.name, x.title])]);
  it.each(EXAMPLES)('worked example of %s (%s) runs headless with no data errors and no layout issues', async (name, title) => {
    const skill = getSkill(name)!;
    const calls = title === 'main' ? skill.example : skill.moreExamples!.find((x) => x.title === title)!.calls;
    dir = mkdtempSync(join(tmpdir(), 'rd-skill-'));
    const s = openDrawioFile(join(dir, `${name}.drawio`), PUBLIC);
    try {
      for (const call of calls) {
        if (BROWSER_ONLY.has(call.tool)) continue;
        let out = await s.execute(call.tool, call.input);
        // headless has one page: draw the UML on it (the browser creates the named page)
        if (!out.ok && /headless mode/.test(JSON.stringify(out.result)) && 'page' in call.input) out = await s.execute(call.tool, { ...call.input, page: undefined });
        expect(out.ok, `${call.tool}: ${JSON.stringify(out.result).slice(0, 400)}`).toBe(true);
        const r = out.result as Record<string, unknown>;
        if (call.tool === 'check_layout') expect(r.total, JSON.stringify(r.issues)).toBe(0);
      }
      const check = (await s.execute('check_drawing', {})).result as Record<string, unknown>;
      expect(errorCount(check), JSON.stringify(check).slice(0, 800)).toBe(0);
    } finally {
      s.destroy();
    }
  });
});

function errorCount(r: Record<string, unknown>): number {
  if (typeof r.errors === 'number') return r.errors;
  if (Array.isArray(r.errors)) return r.errors.length;
  const counts = r.counts as Record<string, number> | undefined;
  if (counts && typeof counts.error === 'number') return counts.error;
  const issues = (r.issues ?? r.problems) as Array<{ severity?: string }> | undefined;
  return (issues ?? []).filter((i) => i.severity === 'error').length;
}

describe('scenario-from-description', () => {
  it('renders the pasted description and routes to the detailed scenario skills', () => {
    const text = renderSkill(getSkill('scenario-from-description')!, { description: DESCRIPTION_EXAMPLE, language: 'pl' });
    expect(text).toContain(`- description: ${DESCRIPTION_EXAMPLE}`);
    for (const name of ['subset026-procedure-scenario', 'etcs-train-movement-scenario', 'build-scenario']) expect(text).toContain(name);
    expect(text).toMatch(/set_states[\s\S]*show_etcs_state[\s\S]*add_scenario_step/);
    expect(text).toMatch(/check_drawing[\s\S]*check_layout[\s\S]*view_scenario/);
  });

  it('worked example: the description becomes one 4-step scenario (names, UML and Expected text per step)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'rd-skill-'));
    const s = openDrawioFile(join(dir, 'description.drawio'), PUBLIC);
    for (const call of getSkill('scenario-from-description')!.example) {
      if (!BROWSER_ONLY.has(call.tool)) expect((await s.execute(call.tool, call.input)).ok, call.tool).toBe(true);
    }
    const list = (await s.execute('list_scenarios', { includeContent: true })).result as { scenarios: Array<{ name: string; description?: string; steps: Array<{ name: string; text?: string; uml?: string }> }> };
    expect(list.scenarios).toHaveLength(1);
    const [scenario] = list.scenarios;
    expect(scenario.description).toBe(DESCRIPTION_EXAMPLE);
    expect(scenario.steps.map((st) => st.name)).toEqual(['1 Start w SR (stacja A)', '2 Mija BG1', '3 MA od RBC do S4', '4 Przejście L1→L2 (km 12.3)']);
    for (const st of scenario.steps) {
      expect(st.text, st.name).toContain('**Expected:**');
      expect(st.uml, st.name).toContain('@startuml');
    }
  });
});

describe('resources', () => {
  it('serves every resource by uri and id', () => {
    for (const r of RESOURCES) {
      expect(getResource(r.uri)).toBe(r);
      expect(getResource(r.id)).toBe(r);
      expect(r.text().length, r.id).toBeGreaterThan(500);
    }
    expect(getResource('railway-script')!.text()).toContain('Keys per list');
    expect(getResource('etcs-glossary')!.text()).toMatch(/155 initiation of a communication session/);
    expect(getResource('symbols')!.text()).toContain('kmPost');
  });

  it('docs/architecture/ai-lessons.md is the lessons resource', () => {
    expect(readFileSync(resolve(__dirname, '../../../docs/architecture/ai-lessons.md'), 'utf8')).toBe(LESSONS_MD);
  });
});

describe('get_skill tool', () => {
  it('lists skills, renders one with arguments, returns a resource and refuses unknown names', async () => {
    const t = createTestTarget();
    try {
      const list = await executeAiTool(t, 'get_skill', {});
      expect((list.result as { skills: unknown[] }).skills).toHaveLength(SKILL_NAMES.length);
      const one = await executeAiTool(t, 'get_skill', { name: 'subset026-procedure-scenario', args: { procedure: 'Start of Mission' } });
      expect(one.ok).toBe(true);
      expect((one.result as { text: string }).text).toContain('- procedure: Start of Mission');
      const res = await executeAiTool(t, 'get_skill', { resource: 'etcs-glossary' });
      expect((res.result as { text: string }).text).toContain('Modes');
      const bad = await executeAiTool(t, 'get_skill', { name: 'nope' });
      expect(bad.ok).toBe(false);
    } finally {
      t.destroy();
    }
  });
});
