import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, vi, beforeAll } from 'vitest';
import { installUserObjectLabels, registerDrawioCodecs, registerDrawioNamedStyles } from '../../services/drawio-xml';
import { createTabDocument, SaveLoadController } from '../../ui/saveload';
import { registerErtmsShapes } from '../../shapes/ertms';
import { createTestGraph } from '../../__tests__/setup';
import { validateModelReport } from '../validation';

const SRC = process.env.S026_SRC ?? '/private/tmp/claude-502/s/255537826744/scratchpad/s026-r3';

describe('probe', () => {
  beforeAll(() => {
    registerDrawioCodecs();
    registerErtmsShapes();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  it('reports', async () => {
    const out: string[] = [];
    for (const dir of readdirSync(SRC).filter((d) => /^\d\d-/.test(d)).sort()) {
      const f = resolve(SRC, dir, 'scenario.drawio');
      if (!existsSync(f)) continue;
      const graph = createTestGraph();
      registerDrawioNamedStyles(graph.getStylesheet());
      installUserObjectLabels(graph);
      const c = new SaveLoadController(createTabDocument(graph));
      await c.loadProjectXml(readFileSync(f, 'utf8'), 'x.drawio', { quiet: true });
      const r = validateModelReport(graph.getDataModel());
      out.push(`== ${dir}`);
      for (const i of r.issues) out.push(`  ${i.severity} ${i.rule} [${i.cellId}]: ${i.message}`);
      for (const n of r.notes) out.push(`  note${n.cellIds?.length ? '*' : ''} ${n.rule}: ${n.message}`);
    }
    writeFileSync(process.env.S026_OUT ?? '/private/tmp/claude-502/s/255537826744/scratchpad/s026-templates/probe.txt', out.join('\n'));
  }, 600_000);
});
