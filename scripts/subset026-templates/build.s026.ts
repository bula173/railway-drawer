/**
 * @file build.s026.ts
 * @brief Generator of the built-in "ETCS – SUBSET-026 rozdz. 5" templates (docs/architecture/templates.md):
 *        replays every procedure of procedures.mjs in the running app (the in-app executeAiTool, the core
 *        the chat, the MCP bridge and the remote relay call; in the browser, so labels are placed with real
 *        text metrics) and writes public/templates/subset-026/<nn>-<slug>.drawio (the drawing with its
 *        scenario steps) and index.json (names, sizes and the first page's model, compressed, for the template tiles; pages compressed as draw.io
 *        writes them; the
 *        .drawio is fetched when a template is opened).
 *
 *        On top of the recorded tool calls, so the templates open without a problem badge (as the ERTMS
 *        templates; src/railway/__tests__/rule-checks.test.ts): a balise group that recompute_balise_data
 *        leaves linked (Q_LINK = 1) without a linking packet 5 (the last group of a line: nothing ahead to
 *        link to) gets Q_LINK = 0 (rule etcs-linking-missing).
 *
 *        Not part of the CI e2e list. Run (a few minutes; S026_ONLY=01,05 rebuilds some procedures and keeps
 *        the others in index.json; S026_OUT=<dir> writes elsewhere; S026_PNG=<dir> also saves a PNG per step):
 *          npx playwright test -c scripts/subset026-templates/playwright.s026.config.ts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { deflateRawSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { procs } from './procedures.mjs';
import { S026_GROUP, S026_NAMES } from './names';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.env.S026_OUT ?? join(ROOT, 'public', 'templates', 'subset-026');
const PNG = process.env.S026_PNG ?? '';
const ONLY = process.env.S026_ONLY ? new Set(process.env.S026_ONLY.split(',')) : null;
/** Calls of the recorded runs that need their own tab or only produce exports. */
const SKIP = new Set(['tabs', 'export_drawing', 'export_scenario', 'get_drawing']);
/** Fixed timestamp: the generated files depend only on the procedures and the app code. */
const MODIFIED = '2026-12-08T00:00:00.000Z';

type R = Record<string, unknown>;
interface Call { tool: string; input?: R }
interface Proc { key: string; dir: string; title: string; calls: Call[] }

interface IndexEntry {
  id: string;
  key: string;
  name: string;
  description: string;
  file: string;
  width: number;
  height: number;
  steps: number;
  /** First page `<mxGraphModel>`, compressed as a draw.io page (tile thumbnail, Insert into diagram). */
  model: string;
}

async function tool(page: Page, name: string, input: R = {}): Promise<{ ok: boolean; result: R; image: string }> {
  return page.evaluate(
    async ([name, input]) => {
      const { executeAiTool } = await import('/src/ai/tools.ts' as string);
      const { activeTabTarget } = await import('/src/ai/app-target.ts' as string);
      const registry = await import('/src/services/service-registry.ts' as string);
      const out = await executeAiTool(activeTabTarget(registry.ServiceRegistry.getTabManager()), name, input);
      return { ok: out.ok, result: out.result, image: out.image?.data ?? '' };
    },
    [name, input] as const
  );
}

/** The tab as a .drawio file, its first page model and the drawing's size. */
async function exportTab(page: Page): Promise<{ project: string; model: string; width: number; height: number }> {
  return page.evaluate(async () => {
    const { activeTabTarget } = await import('/src/ai/app-target.ts' as string);
    const registry = await import('/src/services/service-registry.ts' as string);
    const target = activeTabTarget(registry.ServiceRegistry.getTabManager());
    const graph = target.graph;
    const cells = graph.getDefaultParent().children ?? [];
    const box = graph.getBoundingBoxFromGeometry(cells, true);
    return { project: target.projectXml(), model: target.modelXml(), width: Math.ceil(box?.width ?? 800), height: Math.ceil(box?.height ?? 400) };
  });
}

/** draw.io's page compression (Graph.compress): base64( deflateRaw( encodeURIComponent(xml) ) ). */
const compress = (xml: string): string => deflateRawSync(Buffer.from(encodeURIComponent(xml), 'utf8'), { level: 9 }).toString('base64');
/** Every page of the file compressed as draw.io writes it (about a sixth of the plain size). */
const compressPages = (mxfile: string): string =>
  mxfile.replace(/(<diagram\b[^>]*>)\s*(<mxGraphModel\b[\s\S]*?<\/mxGraphModel>)\s*(<\/diagram>)/g, (_m, open: string, model: string, close: string) => `${open}${compress(model)}${close}`);

const entriesDir = process.env.S026_ENTRIES ?? join(tmpdir(), 's026-entries');
const issuesOf = (r: R): Array<{ rule: string; object: string; severity: string; message: string }> =>
  ((r.issues ?? []) as R[]).map((i) => ({ rule: String(i.rule ?? ''), object: String(i.object ?? i.objectId ?? ''), severity: String(i.severity ?? ''), message: String(i.message ?? '') }));

for (const p of procs as Proc[]) {
  if (ONLY && !ONLY.has(p.key)) continue;
  test(`${p.key} ${p.title}`, async ({ page }) => {
    test.setTimeout(600_000);
    mkdirSync(entriesDir, { recursive: true });
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.locator('#graph-container').waitFor();
    const log: string[] = [];
    const run = async (name: string, input: R): Promise<{ ok: boolean; result: R; image: string }> => {
      const out = await tool(page, name, input);
      if (!out.ok) log.push(`FAILED ${name} ${JSON.stringify(input).slice(0, 200)}: ${JSON.stringify(out.result).slice(0, 300)}`);
      return out;
    };
    let steps = 0;
    const stepNames: string[] = [];
    for (const c of p.calls) {
      if (SKIP.has(c.tool)) continue;
      const { result } = await run(c.tool, c.input ?? {});
      if (c.tool === 'add_scenario_step') {
        steps++;
        stepNames.push(String(c.input?.name ?? '').replace(/^\d+\s+/, ''));
        if (PNG) {
          mkdirSync(join(PNG, p.dir), { recursive: true });
          const png = await tool(page, 'export_drawing', { format: 'png' });
          if (png.image) writeFileSync(join(PNG, p.dir, `step-${String(steps).padStart(2, '0')}.png`), Buffer.from(png.image, 'base64'));
        }
      }
      if (c.tool === 'check_layout' && Number(result.total ?? 0) > 0) log.push(`layout ${String(result.total)}: ${JSON.stringify(result.issues).slice(0, 300)}`);
      if (c.tool === 'recompute_balise_data') {
        // the last group of a line has nothing ahead to link to: not linked
        for (const i of issuesOf((await run('check_drawing', {})).result)) {
          if (i.rule !== 'etcs-linking-missing' || !i.object) continue;
          await run('set_balise_packets', { group: i.object, mode: 'append', header: { Q_LINK: 0 }, packets: [] });
          log.push(`fix: ${i.object} Q_LINK = 0`);
        }
      }
    }
    for (const i of issuesOf((await run('check_drawing', {})).result)) log.push(`check_drawing ${i.severity} ${i.rule} ${i.object}: ${i.message}`);
    const exported = await exportTab(page);
    const file = `${p.dir}.drawio`;
    writeFileSync(join(OUT, file), compressPages(exported.project).replace(/ modified="[^"]*"/, ` modified="${MODIFIED}"`));
    const names = S026_NAMES[p.key];
    const entry: IndexEntry = {
      id: `s026-${p.key}`,
      key: p.key,
      name: names?.name ?? p.title,
      description: names?.description ?? stepNames.slice(0, 3).join(', '),
      file,
      width: exported.width,
      height: exported.height,
      steps,
      model: compress(exported.model),
    };
    writeFileSync(join(entriesDir, `${p.key}.json`), JSON.stringify({ entry, log }));
    expect(log.filter((l) => l.startsWith('FAILED') || l.startsWith('check_drawing'))).toEqual([]);
  });
}

test.afterAll(() => {
  const indexFile = join(OUT, 'index.json');
  const previous: IndexEntry[] = existsSync(indexFile) ? (JSON.parse(readFileSync(indexFile, 'utf8')) as { templates: IndexEntry[] }).templates : [];
  const entries: IndexEntry[] = [];
  const report: string[] = [];
  for (const p of procs as Proc[]) {
    const f = join(entriesDir, `${p.key}.json`);
    if ((!ONLY || ONLY.has(p.key)) && existsSync(f)) {
      const { entry, log } = JSON.parse(readFileSync(f, 'utf8')) as { entry: IndexEntry; log: string[] };
      entries.push(entry);
      report.push(`${p.key} ${entry.name}: ${entry.steps} steps${log.length ? `\n  ${log.join('\n  ')}` : ''}`);
    } else {
      const kept = previous.find((e) => e.key === p.key);
      if (kept) entries.push(kept);
    }
  }
  writeFileSync(indexFile, `${JSON.stringify({ version: 1, group: S026_GROUP, templates: entries }, null, 1)}\n`);
  writeFileSync(join(entriesDir, 'report.txt'), report.join('\n') + '\n');
});
