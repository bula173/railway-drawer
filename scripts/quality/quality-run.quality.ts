/**
 * @file quality-run.quality.ts
 * @brief Drawing quality round runner (docs/architecture/drawing-quality.md): generates the cases of
 *        a round (generator.ts), runs each tool sequence through the headless tool core (the same
 *        executeAiTool the chat, the MCP bridge and the remote relay call), then check_drawing and
 *        check_layout, and writes results.json / faults.csv / cases.json to QUALITY_OUT/round-<n>.
 *        Not part of `npm run test:run`: run with
 *        `QUALITY_ROUND=1 QUALITY_COUNT=1000 npx vitest run -c scripts/quality/vitest.quality.config.ts`.
 *        QUALITY_SHARD=i/n runs every n-th case (parallel processes), merged by report.ts;
 *        QUALITY_CASES=<cases.json> replays the cases of an earlier round (before / after a fix).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'vitest';
import { openDrawioFile } from '../../tools/mcp-local/src/headless-core';
import { generateCases } from './generator';
import type { QualityCase } from './generator';

const PUBLIC = resolve(__dirname, '../../public');
const ROUND = Number(process.env.QUALITY_ROUND ?? 1);
const COUNT = Number(process.env.QUALITY_COUNT ?? 50);
const OUT = process.env.QUALITY_OUT ?? resolve(__dirname, '../../.quality');
const [SHARD_I, SHARD_N] = (process.env.QUALITY_SHARD ?? '0/1').split('/').map(Number);
const ONLY = process.env.QUALITY_ONLY ? new Set(process.env.QUALITY_ONLY.split(',')) : null;

export interface Fault {
  category: string;
  detail: string;
  /** Call index (-1 = final checks). */
  call: number;
}

export interface CaseResult {
  id: string;
  family: string;
  params: Record<string, unknown>;
  ok: boolean;
  faults: Fault[];
  ms: number;
}

type R = Record<string, unknown>;

function drawingIssues(r: R): Array<{ severity: string; rule: string; message: string }> {
  const list = (r.issues ?? r.problems ?? []) as Array<R>;
  return list.map((i) => ({ severity: String(i.severity ?? ''), rule: String(i.rule ?? i.code ?? i.id ?? 'unknown'), message: String(i.message ?? '') }));
}

/** Kinds involved in a layout issue ("signal / label") from its message, for sub-categories. */
function layoutDetail(issue: R): string {
  const msg = String(issue.message ?? '');
  const kinds = [...msg.matchAll(/\b(signal|balise|baliseGroup|axleCounter|insulatedJoint|leu|bufferStop|levelCrossing|train|rbc|points|track|trackSection|route|shape|label)\b/g)].map((m) => m[1]);
  return [...new Set(kinds)].sort().join('+') || 'other';
}

async function runCase(c: QualityCase, dir: string): Promise<CaseResult> {
  const t0 = Date.now();
  const faults: Fault[] = [];
  const s = openDrawioFile(join(dir, `${c.id}.drawio`), PUBLIC);
  const lint = async (call: number): Promise<void> => {
    const out = await s.execute('check_layout', { maxIssues: 300 });
    const r = out.result as R;
    for (const i of (r.issues ?? []) as R[]) faults.push({ category: `layout:${String(i.rule)}`, detail: `${layoutDetail(i)} | ${String(i.message)}`, call });
  };
  try {
    for (const [idx, call] of c.calls.entries()) {
      let out;
      try {
        out = await s.execute(call.tool, call.input);
      } catch (e) {
        faults.push({ category: `tool-exception:${call.tool}`, detail: String(e).slice(0, 300), call: idx });
        continue;
      }
      const r = out.result as R;
      if (!out.ok) {
        faults.push({ category: `tool-failed:${call.tool}`, detail: JSON.stringify(r).slice(0, 400), call: idx });
        continue;
      }
      if (call.tool === 'apply_railway_script') {
        for (const w of (r.warnings ?? []) as Array<R | string>) {
          const text = typeof w === 'string' ? w : String(w.message ?? JSON.stringify(w));
          faults.push({ category: `script-warning:${warningKind(text)}`, detail: text.slice(0, 300), call: idx });
        }
      }
      if (call.tool === 'routes' && (call.input as R).action === 'list') {
        for (const rt of (r.routes ?? []) as R[]) {
          if (rt.path === false || (Array.isArray(rt.sections) && rt.sections.length === 0)) faults.push({ category: 'route-without-path', detail: String(rt.id), call: idx });
        }
      }
      if (call.tool === 'simulate_train_run' || call.tool === 'get_speed_profile') {
        for (const w of (r.warnings ?? []) as Array<R | string>) {
          const text = typeof w === 'string' ? w : String(w.message ?? JSON.stringify(w));
          faults.push({ category: `${call.tool === 'simulate_train_run' ? 'sim' : 'speed'}-warning:${warningKind(text)}`, detail: text.slice(0, 300), call: idx });
        }
      }
      if (call.lintAfter) await lint(idx);
    }
    const check = (await s.execute('check_drawing', {})).result as R;
    for (const i of drawingIssues(check)) {
      if (i.severity === 'error') faults.push({ category: `drawing-error:${i.rule}`, detail: i.message.slice(0, 300), call: -1 });
      else if (i.severity === 'warning') faults.push({ category: `drawing-warning:${i.rule}`, detail: i.message.slice(0, 300), call: -1 });
    }
    await lint(-1);
  } finally {
    s.destroy();
  }
  return { id: c.id, family: c.family, params: c.params, ok: !faults.some(isError), faults, ms: Date.now() - t0 };
}

/** What counts as a fault of the drawing (warnings of the data checks are reported, not counted). */
export function isError(f: Fault): boolean {
  return !f.category.startsWith('drawing-warning:') && !f.category.startsWith('speed-warning:') && !f.category.startsWith('sim-warning:');
}

function warningKind(text: string): string {
  return text
    .replace(/"[^"]*"/g, 'X')
    .replace(/\b[A-Z]+[A-Z0-9_]*\d+\b/g, 'ID')
    .replace(/\b(Route|Points|Signal|Track|Crossover|Balise group|Train)\s+\S+/g, '$1 ID')
    .replace(/[\d.]+/g, 'n')
    .slice(0, 80)
    .trim();
}

it(
  `quality round ${ROUND}`,
  async () => {
    // QUALITY_CASES: replay the cases of an earlier round (cases.json) on the current app
    const all = process.env.QUALITY_CASES ? (JSON.parse(readFileSync(process.env.QUALITY_CASES, 'utf8')) as QualityCase[]).slice(0, COUNT) : generateCases(ROUND, COUNT);
    const cases = all.filter((c, i) => i % SHARD_N === SHARD_I && (!ONLY || ONLY.has(c.id)));
    const outDir = join(OUT, `round-${ROUND}`);
    mkdirSync(outDir, { recursive: true });
    if (SHARD_I === 0) writeFileSync(join(outDir, 'cases.json'), JSON.stringify(all));
    const dir = mkdtempSync(join(tmpdir(), 'rd-quality-'));
    const results: CaseResult[] = [];
    try {
      for (const c of cases) {
        try {
          results.push(await runCase(c, dir));
        } catch (e) {
          results.push({ id: c.id, family: c.family, params: c.params, ok: false, faults: [{ category: 'runner-exception', detail: String(e).slice(0, 300), call: -1 }], ms: 0 });
        }
        if (results.length % 50 === 0) writeFileSync(join(outDir, `results-${SHARD_I}.json`), JSON.stringify(results));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    writeFileSync(join(outDir, `results-${SHARD_I}.json`), JSON.stringify(results));
  },
  24 * 3600_000
);
