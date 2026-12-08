/**
 * @file render.qspec.ts
 * @brief Visual review of a drawing quality round (docs/architecture/drawing-quality.md): replays
 *        the tool sequence of each listed case in the running app (the in-app executeAiTool), then
 *        saves export_drawing png (light, routes hidden) as <id>.png and, for cases marked dark, a
 *        screenshot of the fitted canvas in the dark theme as <id>-dark.png. Input: QUALITY_RENDER =
 *        JSON file {outDir, items: [{id, theme, calls}]} (made by pick-render.ts). Run with
 *        `npx playwright test -c scripts/quality/playwright.quality.config.ts`.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';
import type { Page } from '@playwright/test';

interface Item {
  id: string;
  theme: 'light' | 'dark';
  calls: Array<{ tool: string; input: Record<string, unknown> }>;
}

const spec = process.env.QUALITY_RENDER ? (JSON.parse(readFileSync(process.env.QUALITY_RENDER, 'utf8')) as { outDir: string; items: Item[] }) : { outDir: '', items: [] };

async function tool(page: Page, name: string, input: Record<string, unknown> = {}): Promise<{ ok: boolean; result: Record<string, unknown>; image: string }> {
  return page.evaluate(
    async ([name, input]) => {
      const { executeAiTool } = await import('/src/ai/tools.ts' as string);
      const { activeTabTarget } = await import('/src/ai/app-target.ts' as string);
      const registry = await import('/src/services/service-registry.ts' as string);
      const target = activeTabTarget(registry.ServiceRegistry.getTabManager());
      const out = await executeAiTool(target, name, input);
      return { ok: out.ok, result: out.result, image: out.image?.data ?? '' };
    },
    [name, input] as const
  );
}

test.describe.configure({ mode: 'parallel' });

for (const item of spec.items) {
  test(`render ${item.id}`, async ({ page }) => {
    test.setTimeout(180_000);
    mkdirSync(spec.outDir, { recursive: true });
    if (item.theme === 'dark') await page.addInitScript(() => localStorage.setItem('rd.theme', 'dark'));
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/');
    await page.locator('#graph-container').waitFor();
    const log: string[] = [];
    for (const call of item.calls) {
      if (call.tool === 'export_scenario' || call.tool === 'export_drawing') continue;
      const out = await tool(page, call.tool, call.input);
      if (!out.ok) log.push(`${call.tool}: ${JSON.stringify(out.result).slice(0, 200)}`);
    }
    const lint = await tool(page, 'check_layout', { maxIssues: 300 });
    log.push(`check_layout total ${String(lint.result.total)}`);
    const png = await tool(page, 'export_drawing', { format: 'png' });
    if (png.image) writeFileSync(join(spec.outDir, `${item.id}.png`), Buffer.from(png.image, 'base64'));
    if (item.theme === 'dark') {
      await page.evaluate(async () => {
        const { activeTabTarget } = await import('/src/ai/app-target.ts' as string);
        const registry = await import('/src/services/service-registry.ts' as string);
        activeTabTarget(registry.ServiceRegistry.getTabManager()).graph.fit(10);
      });
      await page.waitForTimeout(300);
      await page.locator('#graph-container').screenshot({ path: join(spec.outDir, `${item.id}-dark.png`) });
    }
    writeFileSync(join(spec.outDir, `${item.id}.log`), log.join('\n'));
  });
}
