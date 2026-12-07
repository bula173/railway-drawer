/**
 * @file mcp-tools.spec.ts
 * @brief The AI / MCP tool surface end to end in the running app, through the in-app tool executor
 *        (the same `executeAiTool` on the active tab that the chat, the local bridge and the remote
 *        MCP relay call): a station from semantic Railway Script data + library shapes (search,
 *        add relative, connect, update, place on track), get / validate / patch the script, a
 *        2-step scenario, and a UML sequence diagram on a new page. Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

interface Outcome {
  ok: boolean;
  summary: string;
  result: Record<string, unknown>;
  edits: number;
}

async function tool(page: Page, name: string, input: Record<string, unknown> = {}): Promise<Outcome> {
  return page.evaluate(
    async ([name, input]) => {
      const { executeAiTool } = await import('/src/ai/tools.ts' as string);
      const { activeTabTarget } = await import('/src/ai/app-target.ts' as string);
      const registry = await import('/src/services/service-registry.ts' as string);
      const target = activeTabTarget(registry.ServiceRegistry.getTabManager());
      const out = await executeAiTool(target, name, input);
      return { ok: out.ok, summary: out.summary, result: out.result, edits: out.edits.length };
    },
    [name, input] as const
  );
}

const STATION = {
  name: 'Stacja E2E',
  tracks: [
    { id: 'T1', startKm: 10.0, endKm: 11.6 },
    { id: 'T2', startKm: 10.4, endKm: 11.2, kind: 'siding' },
  ],
  points: [
    { id: 'W1', track: 'T1', at: 10.4, to: 'T2', hand: 'right' },
    { id: 'W2', track: 'T1', at: 11.2, to: 'T2', hand: 'left' },
  ],
  signals: [
    { id: 'A', track: 'T1', at: 10.2, direction: 'nominal', type: 'main', aspects: 3 },
    { id: 'B1', track: 'T1', at: 11.0, direction: 'nominal', type: 'main' },
    { id: 'B2', track: 'T2', at: 11.0, direction: 'nominal', type: 'main' },
    { id: 'C', track: 'T1', at: 11.4, direction: 'nominal', type: 'main' },
  ],
  sections: [
    { id: 'TC1', track: 'T1', from: 10.0, to: 10.4 },
    { id: 'TC2', track: 'T1', from: 10.4, to: 11.2 },
    { id: 'TC3', track: 'T2', from: 10.4, to: 11.2 },
  ],
  baliseGroups: [{ id: 'BG1', track: 'T1', at: 10.15, direction: 'nominal', nidC: 353, nidBg: 1, balises: 2 }],
  routes: [
    { id: 'R1', from: 'A', to: 'B1' },
    { id: 'R2', from: 'A', to: 'B2', via: { W1: 'reverse' } },
  ],
};

test.describe('AI / MCP tools in the app', () => {
  test('station from semantic data + library shapes, script round trip, scenario, UML page', async ({ page }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.goto('/');
    await page.locator('#graph-container').waitFor();

    // 1. the railway layout from semantic data (library symbols, standard sizes)
    const applied = await tool(page, 'apply_railway_script', { data: STATION });
    expect(applied.ok, JSON.stringify(applied.result)).toBe(true);
    expect(applied.edits).toBe(1);
    expect(applied.result.ids).toMatchObject({ signal: ['A', 'B1', 'B2', 'C'], route: ['R1', 'R2'] });
    expect((applied.result.checks as { errors: number }).errors).toBe(0);

    // 2. library shapes: libraries, search, add relative, connect, update, trackside
    const libs = await tool(page, 'list_libraries');
    expect((libs.result.libraries as Array<{ id: string }>).map((l) => l.id)).toEqual(expect.arrayContaining(['ertms', 'etcs-extra', 'rail-pl', 'track-layout', 'general']));
    const found = await tool(page, 'search_shapes', { query: 'tarcza manewrowa', library: 'rail-pl', limit: 1 });
    const shunt = (found.result.results as Array<{ id: string; kind?: string }>)[0];
    expect(shunt.kind).toBe('signal');
    const added = await tool(page, 'add_shapes', {
      shapes: [
        { key: 'ixl', shape: 'Rectangle', label: 'Interlocking', x: 40, y: 420 },
        { key: 'rbc', shape: 'Rectangle', label: 'RBC', place: { rightOf: 'ixl', gap: 80 } },
        { key: 'tm', shape: shunt.id, place: { below: 'ixl' } },
      ],
    });
    expect(added.ok, JSON.stringify(added.result)).toBe(true);
    const [ixl, rbc, tm] = added.result.added as Array<{ id: string; objectId?: string; kind?: string }>;
    expect(tm.kind).toBe('signal');
    const conn = await tool(page, 'connect_cells', { connections: [{ from: ixl.id, to: rbc.id, preset: 'bidirectional', label: 'IXL–RBC' }] });
    expect(conn.edits).toBe(1);
    const upd = await tool(page, 'update_cells', { cells: [{ id: rbc.id, label: 'RBC Warszawa', style: 'fillColor=#dae8fc;' }] });
    expect(upd.ok).toBe(true);
    const placed = await tool(page, 'place_on_track', { items: [{ id: 'P1', type: 'platform', track: 'T2', from: 10.6, to: 11.0, label: 'Peron 1' }] });
    expect(placed.ok, JSON.stringify(placed.result)).toBe(true);
    await expect(page.locator('#graph-container').getByText('RBC Warszawa')).toBeVisible();
    await expect(page.locator('#graph-container').getByText('Peron 1')).toBeVisible();

    // 3. Railway Script: get (json), validate a patch, apply it
    const script = await tool(page, 'get_railway_script', { format: 'json' });
    expect((script.result.data as { signals: unknown[] }).signals).toHaveLength(4);
    const bad = await tool(page, 'validate_railway_script', { patch: { upsert: { signals: [{ id: 'D', track: 'T9', at: 1 }] } } });
    expect(bad.result.valid).toBe(false);
    const good = await tool(page, 'validate_railway_script', { patch: { upsert: { signals: [{ id: 'C', at: 11.45 }] } } });
    expect(good.result.valid).toBe(true);
    const patched = await tool(page, 'apply_railway_script', { patch: { upsert: { signals: [{ id: 'C', at: 11.45 }] } } });
    expect(patched.ok).toBe(true);
    expect(patched.result.patch).toMatchObject({ updated: ['C'] });
    const yaml = await tool(page, 'get_railway_script');
    expect(String(yaml.result.text)).toMatch(/id: C\s[^-]*at: 11\.45/);

    // 4. a scenario with 2 steps
    const built = await tool(page, 'build_scenario', {
      name: 'Wjazd na tor 2',
      steps: [
        { name: 'Sytuacja początkowa', text: 'Wszystko **wolne**.' },
        { name: 'Przebieg R2', routes: [{ id: 'R2', action: 'set' }], uml: '@startuml\nIXL -> RBC: route R2 set\nRBC -> Train: MA\n@enduml' },
      ],
    });
    expect(built.ok, JSON.stringify(built.result)).toBe(true);
    const scenarios = await tool(page, 'list_scenarios', { includeContent: true });
    const steps = (scenarios.result.scenarios as Array<{ steps: Array<{ name: string; uml: string }> }>)[0].steps;
    expect(steps.map((s) => s.name)).toEqual(['Sytuacja początkowa', 'Przebieg R2']);
    expect(steps[1].uml).toContain('route R2 set');

    // 5. a UML sequence diagram on a new page
    const uml = await tool(page, 'create_uml_diagram', { plantuml: 'participant Train\nparticipant RBC\nTrain -> RBC: MA request\nRBC --> Train: MA', kind: 'sequence', page: 'Sekwencja' });
    expect(uml.ok, JSON.stringify(uml.result)).toBe(true);
    expect(uml.result.page).toMatchObject({ page: 2, name: 'Sekwencja', created: true });
    await expect(page.locator('#graph-container').getByText('MA request')).toBeVisible();
    const list = await tool(page, 'pages', { action: 'list' });
    expect(list.result.pages).toEqual([{ page: 1, name: expect.any(String) }, { page: 2, name: 'Sekwencja', shown: true }]);
    const source = await tool(page, 'get_uml_source', { id: String(uml.result.id) });
    expect(String(source.result.plantuml)).toContain('MA request');
    const refused = await tool(page, 'apply_railway_script', { patch: { delete: ['C'] } });
    expect(String(refused.result.error)).toContain('page 1');

    // back on page 1 the station, the shapes and the scenario are all there
    expect((await tool(page, 'pages', { action: 'select', page: 1 })).ok).toBe(true);
    const drawing = await tool(page, 'get_drawing', { includeScript: false });
    expect(drawing.result.ids).toMatchObject({ signal: expect.arrayContaining(['A', 'B1', 'B2', 'C', tm.objectId]) });
    expect(drawing.result.trackside).toEqual([expect.objectContaining({ id: 'P1', type: 'platform' })]);
    expect(pageErrors).toEqual([]);
  });
});
