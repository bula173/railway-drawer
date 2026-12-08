/**
 * @file mcp-skills.spec.ts
 * @brief The guided workflows (MCP prompts / get_skill) end to end in the running app: every skill's
 *        worked example runs through the in-app tool executor (the same executeAiTool the chat, the
 *        local bridge and the remote MCP relay call) with 0 data errors, 0 layout issues and a PNG
 *        export; get_skill serves the skills and the references; the ETCS overlay of the SUBSET-026
 *        Start of Mission example is visible on the canvas. Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

interface Outcome {
  ok: boolean;
  summary: string;
  result: Record<string, unknown>;
  image: boolean;
}

async function tool(page: Page, name: string, input: Record<string, unknown> = {}): Promise<Outcome> {
  return page.evaluate(
    async ([name, input]) => {
      const { executeAiTool } = await import('/src/ai/tools.ts' as string);
      const { activeTabTarget } = await import('/src/ai/app-target.ts' as string);
      const registry = await import('/src/services/service-registry.ts' as string);
      const target = activeTabTarget(registry.ServiceRegistry.getTabManager());
      const out = await executeAiTool(target, name, input);
      return { ok: out.ok, summary: out.summary, result: out.result, image: !!out.image?.data };
    },
    [name, input] as const
  );
}

async function example(page: Page, name: string): Promise<Array<{ tool: string; input: Record<string, unknown> }>> {
  return page.evaluate(async (n) => {
    const { getSkill } = await import('/src/ai/skills/index.ts' as string);
    return getSkill(n).example;
  }, name);
}

const SKILLS = ['draw-station', 'draw-line-section', 'etcs-l2-section', 'build-scenario', 'etcs-train-movement-scenario', 'subset026-procedure-scenario', 'scenario-from-description', 'interlocking-review', 'uml-message-flow', 'pkp-numbering'];

function errorCount(r: Record<string, unknown>): number {
  if (typeof r.errors === 'number') return r.errors;
  if (Array.isArray(r.errors)) return r.errors.length;
  const counts = r.counts as Record<string, number> | undefined;
  return counts && typeof counts.error === 'number' ? counts.error : 0;
}

test.describe('MCP skills in the app', () => {
  test('get_skill lists the skills, renders one with arguments and serves the references', async ({ page }) => {
    await page.goto('/');
    await page.locator('#graph-container').waitFor();
    const list = await tool(page, 'get_skill');
    expect((list.result.skills as Array<{ name: string }>).map((s) => s.name)).toEqual(SKILLS);
    const one = await tool(page, 'get_skill', { name: 'draw-station', args: { tracks: '2' } });
    expect(one.result.text as string).toContain('- tracks: 2');
    expect(one.result.text as string).toContain('check_layout');
    const ref = await tool(page, 'get_skill', { resource: 'etcs-glossary' });
    expect(ref.result.text as string).toContain('Start of Mission');
  });

  for (const name of SKILLS) {
    test(`worked example of ${name}: no data errors, no layout issues, PNG export`, async ({ page }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      await page.goto('/');
      await page.locator('#graph-container').waitFor();
      for (const call of await example(page, name)) {
        const out = await tool(page, call.tool, call.input);
        expect(out.ok, `${call.tool}: ${JSON.stringify(out.result).slice(0, 400)}`).toBe(true);
        if (call.tool === 'check_layout') expect(out.result.total, JSON.stringify(out.result.issues)).toBe(0);
        if (call.tool === 'export_drawing') expect(out.image).toBe(true);
      }
      const check = await tool(page, 'check_drawing');
      expect(errorCount(check.result), JSON.stringify(check.result).slice(0, 600)).toBe(0);
      expect((await tool(page, 'check_layout')).result.total).toBe(0);
      if (name === 'subset026-procedure-scenario') {
        await expect(page.locator('#graph-container').getByText('Full Supervision')).toBeVisible();
        const scenarios = await tool(page, 'list_scenarios');
        expect(JSON.stringify(scenarios.result)).toContain('Start of Mission L2');
      }
      expect(pageErrors).toEqual([]);
    });
  }
});
