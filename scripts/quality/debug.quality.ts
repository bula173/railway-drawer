/**
 * @file debug.quality.ts
 * @brief Replays one generated case headless and prints the results of extra tool calls
 *        (QUALITY_DEBUG_ROUND, QUALITY_DEBUG_COUNT, QUALITY_DEBUG_ID, QUALITY_DEBUG_EXTRA = JSON list
 *        of {tool, input}); QUALITY_DEBUG_SAVE = path to keep the .drawio file. For investigating a
 *        fault of a quality round (docs/architecture/drawing-quality.md).
 */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'vitest';
import { openDrawioFile } from '../../tools/mcp-local/src/headless-core';
import { generateCases } from './generator';

const ID = process.env.QUALITY_DEBUG_ID;

it.skipIf(!ID)('debug one case', async () => {
  const c = generateCases(Number(process.env.QUALITY_DEBUG_ROUND ?? 1), Number(process.env.QUALITY_DEBUG_COUNT ?? 1000)).find((x) => x.id === ID);
  if (!c) throw new Error(`no case ${ID}`);
  const dir = mkdtempSync(join(tmpdir(), 'rd-qdebug-'));
  const file = join(dir, 'case.drawio');
  const s = openDrawioFile(file, resolve(__dirname, '../../public'));
  try {
    for (const call of c.calls) {
      const out = await s.execute(call.tool, call.input);
      process.stdout.write(`## ${call.tool} ok=${out.ok} ${JSON.stringify(out.result).slice(0, Number(process.env.QUALITY_DEBUG_CHARS ?? 300))}\n`);
    }
    for (const call of JSON.parse(process.env.QUALITY_DEBUG_EXTRA ?? '[]') as Array<{ tool: string; input: Record<string, unknown> }>) {
      const out = await s.execute(call.tool, call.input);
      process.stdout.write(`## EXTRA ${call.tool} ok=${out.ok} ${JSON.stringify(out.result).slice(0, 6000)}\n`);
    }
    if (process.env.QUALITY_DEBUG_SAVE) copyFileSync(file, process.env.QUALITY_DEBUG_SAVE);
  } finally {
    s.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});
