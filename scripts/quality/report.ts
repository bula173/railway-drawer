/**
 * @file report.ts
 * @brief Merges the shard results of a drawing quality round (quality-run.quality.ts) and writes
 *        summary.json (counts per fault category, per family), faults.csv (one row per fault) and
 *        flagged.json (ids of the cases with a fault). Usage:
 *        `node scripts/quality/report.ts <QUALITY_OUT> <round>`.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface Fault {
  category: string;
  detail: string;
  call: number;
}
interface CaseResult {
  id: string;
  family: string;
  params: Record<string, unknown>;
  ok: boolean;
  faults: Fault[];
  ms: number;
}

const isError = (f: Fault): boolean => !f.category.startsWith('drawing-warning:') && !f.category.startsWith('speed-warning:') && !f.category.startsWith('sim-warning:');

const [out, round] = process.argv.slice(2);
const dir = join(out, `round-${round}`);
const results: CaseResult[] = readdirSync(dir)
  .filter((f) => /^results-\d+\.json$/.test(f))
  .flatMap((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as CaseResult[])
  .sort((a, b) => a.id.localeCompare(b.id));

const byCategory = new Map<string, { faults: number; cases: Set<string>; error: boolean; example: string }>();
const byFamily = new Map<string, { cases: number; flagged: number }>();
for (const r of results) {
  const fam = byFamily.get(r.family) ?? { cases: 0, flagged: 0 };
  fam.cases++;
  if (r.faults.some(isError)) fam.flagged++;
  byFamily.set(r.family, fam);
  for (const f of r.faults) {
    const c = byCategory.get(f.category) ?? { faults: 0, cases: new Set<string>(), error: isError(f), example: `${r.id}: ${f.detail}` };
    c.faults++;
    c.cases.add(r.id);
    byCategory.set(f.category, c);
  }
}
const flagged = results.filter((r) => r.faults.some(isError)).map((r) => r.id);
const summary = {
  round: Number(round),
  cases: results.length,
  flagged: flagged.length,
  flaggedPct: results.length ? Math.round((flagged.length / results.length) * 1000) / 10 : 0,
  avgMs: Math.round(results.reduce((a, r) => a + r.ms, 0) / Math.max(1, results.length)),
  categories: [...byCategory.entries()]
    .map(([category, c]) => ({ category, error: c.error, faults: c.faults, cases: c.cases.size, casesPct: Math.round((c.cases.size / results.length) * 1000) / 10, example: c.example.slice(0, 260) }))
    .sort((a, b) => Number(b.error) - Number(a.error) || b.cases - a.cases),
  families: Object.fromEntries([...byFamily.entries()].sort()),
};
writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
writeFileSync(join(dir, 'flagged.json'), JSON.stringify(flagged));
const csv = ['case,family,category,error,call,detail', ...results.flatMap((r) => r.faults.map((f) => [r.id, r.family, f.category, isError(f) ? 1 : 0, f.call, `"${f.detail.replace(/"/g, '""')}"`].join(',')))];
writeFileSync(join(dir, 'faults.csv'), csv.join('\n'));
const lines = [`round ${round}: ${results.length} cases, ${flagged.length} flagged (${summary.flaggedPct}%), avg ${summary.avgMs} ms`];
for (const c of summary.categories) lines.push(`${c.error ? 'E' : 'w'} ${String(c.cases).padStart(5)} ${String(c.casesPct).padStart(5)}% ${String(c.faults).padStart(6)}  ${c.category}  | ${c.example.slice(0, 160)}`);
lines.push('families: ' + Object.entries(summary.families).map(([f, v]) => `${f} ${v.flagged}/${v.cases}`).join(', '));
writeFileSync(join(dir, 'summary.txt'), lines.join('\n'));
process.stdout.write(lines.join('\n') + '\n');
