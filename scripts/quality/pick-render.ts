/**
 * @file pick-render.ts
 * @brief Picks the cases of a drawing quality round to render in the app (render.qspec.ts): all
 *        flagged cases (up to MAX_FLAGGED) and RANDOM clean ones; every 5th in the dark theme.
 *        Usage: `node scripts/quality/pick-render.ts <QUALITY_OUT> <round> [clean=100] [maxFlagged=100000]`
 *        -> <QUALITY_OUT>/round-<n>/render.json (outDir png/).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [out, round, cleanArg, maxArg] = process.argv.slice(2);
const dir = join(out, `round-${round}`);
const cases = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as Array<{ id: string; calls: unknown[] }>;
const flagged = new Set(JSON.parse(readFileSync(join(dir, 'flagged.json'), 'utf8')) as string[]);
const clean = cases.filter((c) => !flagged.has(c.id));
let seed = Number(round) * 7 + 1;
const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pickClean = [...clean].sort(() => rnd() - 0.5).slice(0, Number(cleanArg ?? 100));
const pickFlagged = cases.filter((c) => flagged.has(c.id)).slice(0, Number(maxArg ?? 100000));
const items = [...pickFlagged, ...pickClean].map((c, i) => ({ id: c.id, theme: i % 5 === 4 ? 'dark' : 'light', calls: c.calls }));
writeFileSync(join(dir, 'render.json'), JSON.stringify({ outDir: join(dir, 'png'), items }));
process.stdout.write(`${items.length} cases (${pickFlagged.length} flagged, ${pickClean.length} clean)\n`);
