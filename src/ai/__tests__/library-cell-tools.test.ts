import { afterEach, describe, expect, it } from 'vitest';
import { getCellKind } from '../../railway/object-data';
import { SYMBOL_SIZES } from '../../railway/symbol-sizes';
import { CONNECTOR_PRESET_NAMES } from '../cell-tools';
import { CONNECTOR_PRESET_IDS } from '../tool-defs';
import { executeAiTool } from '../tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget;
afterEach(() => t?.destroy());

type Row = { id: string; title: string; library: string; kind?: string; standardSize?: { w: number; h: number }; ports?: number[][] };

describe('library tools', () => {
  it('list_libraries lists the railway and general libraries with counts', async () => {
    t = createTestTarget();
    const out = await executeAiTool(t, 'list_libraries', {});
    expect(out.ok).toBe(true);
    const libs = out.result.libraries as Array<{ id: string; title: string; group: string; count: number }>;
    expect(libs.map((l) => l.id)).toEqual(['ertms', 'etcs-extra', 'rail-pl', 'track-layout', 'general']);
    expect(libs.find((l) => l.id === 'rail-pl')).toMatchObject({ title: 'Polish signalling (PKP PLK)', group: 'railway' });
    for (const l of libs) expect(l.count).toBeGreaterThan(0);
    expect(String(out.result.more)).toContain('includeDrawio');
  });

  it('list_libraries includes the draw.io More shapes libraries on request', async () => {
    t = createTestTarget();
    const out = await executeAiTool(t, 'list_libraries', { includeDrawio: true, query: 'uml' });
    const drawio = out.result.drawioLibraries as Array<{ id: string; count: number }>;
    expect(drawio.some((l) => l.id === 'drawio:uml' && l.count > 10)).toBe(true);
  });

  it('list_library_shapes pages one library and filters by words', async () => {
    t = createTestTarget();
    const all = await executeAiTool(t, 'list_library_shapes', { library: 'track-layout', limit: 5 });
    expect(all.result.total as number).toBeGreaterThan(20);
    expect(all.result.shapes).toHaveLength(5);
    expect(all.result.next).toBe(5);
    const pl = await executeAiTool(t, 'list_library_shapes', { library: 'rail-pl', query: 'semafor wjazdowy' });
    const rows = pl.result.shapes as Row[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({ library: 'rail-pl', kind: 'signal' });
    expect(rows[0].standardSize).toEqual({ w: SYMBOL_SIZES.signal.w, h: SYMBOL_SIZES.signal.h });
    const bad = await executeAiTool(t, 'list_library_shapes', { library: 'nope' });
    expect(bad.ok).toBe(false);
    expect(String(bad.result.error)).toContain('track-layout');
  });

  it('search_shapes returns library, id, size, kind and searches one library', async () => {
    t = createTestTarget();
    const out = await executeAiTool(t, 'search_shapes', { query: 'platform', library: 'track-layout' });
    const rows = out.result.results as Row[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.library === 'track-layout')).toBe(true);
    const balise = await executeAiTool(t, 'search_shapes', { query: 'balise', limit: 5 });
    expect((balise.result.results as Row[]).some((r) => r.kind === 'balise' || r.kind === 'baliseGroup')).toBe(true);
    const uml = await executeAiTool(t, 'search_shapes', { query: 'actor', library: 'drawio:uml', limit: 3 });
    expect((uml.result.results as Row[])[0].library).toBe('drawio:uml');
  });
});

describe('cell tools', () => {
  it('connector presets match the schema enum', () => {
    expect([...CONNECTOR_PRESET_IDS].sort()).toEqual([...CONNECTOR_PRESET_NAMES].sort());
  });

  it('add_shapes places library shapes relative to each other, railway symbols in the standard size', async () => {
    t = createTestTarget();
    const search = await executeAiTool(t, 'search_shapes', { query: 'semafor wjazdowy prawy', library: 'rail-pl', limit: 1 });
    const signalId = (search.result.results as Row[])[0].id;
    const out = await executeAiTool(t, 'add_shapes', {
      shapes: [
        { key: 'box', shape: 'Rectangle', label: 'Interlocking', x: 100, y: 300, width: 120, height: 60 },
        { key: 'rbc', shape: 'Rectangle', label: 'RBC', place: { rightOf: 'box', gap: 50 } },
        { key: 'sig', shape: signalId, place: { below: 'box' } },
        { key: 'plat', shape: 'Platform', library: 'track-layout' },
      ],
      edges: [{ from: 'box', to: 'rbc', preset: 'bidirectional', label: 'IXL-RBC' }],
    });
    expect(out.ok).toBe(true);
    expect(out.edits).toHaveLength(1);
    const added = out.result.added as Array<{ key: string; id: string; x: number; y: number; w: number; h: number; kind?: string; objectId?: string; library?: string }>;
    const [box, rbc, sig, plat] = added;
    expect(rbc.x).toBe(box.x + box.w + 50);
    expect(rbc.y + rbc.h / 2).toBe(box.y + box.h / 2);
    expect(sig).toMatchObject({ kind: 'signal', library: 'rail-pl', w: SYMBOL_SIZES.signal.w, h: SYMBOL_SIZES.signal.h });
    expect(sig.objectId).toMatch(/^S\d+$/);
    expect(sig.y).toBe(box.y + box.h + 40);
    expect(plat.library).toBe('track-layout');
    expect(plat.x).toBeGreaterThan(sig.x);
    const model = t.graph.getDataModel();
    expect(getCellKind(model.getCell(sig.id)!)).toBe('signal');
    const edge = model.getCell((out.result.edges as string[])[0])!;
    expect((edge.getStyle() as Record<string, unknown>).startArrow).toBe('classic');
    t.undo();
    expect(model.getCell(box.id)).toBeFalsy();
  });

  it('connect_cells, update_cells and arrange_cells: one undo step each, ids back', async () => {
    t = createTestTarget();
    const add = await executeAiTool(t, 'add_shapes', {
      shapes: [
        { shape: 'Rectangle', label: 'A', x: 0, y: 0 },
        { shape: 'Rectangle', label: 'B', x: 300, y: 40 },
        { shape: 'Rectangle', label: 'C', x: 500, y: 90 },
      ],
    });
    const [a, b, c] = (add.result.added as Array<{ id: string }>).map((x) => x.id);
    const model = t.graph.getDataModel();

    const conn = await executeAiTool(t, 'connect_cells', { connections: [{ from: a, to: b, preset: 'uml-dependency', fromPort: 'right', toPort: 'left', label: 'uses' }] });
    expect(conn.ok).toBe(true);
    expect(conn.edits).toHaveLength(1);
    const edge = model.getCell((conn.result.edges as string[])[0])!;
    expect(edge.getTerminal(true)!.getId()).toBe(a);
    expect(edge.getStyle()).toMatchObject({ dashed: true, exitX: 1, exitY: 0.5, entryX: 0, entryY: 0.5 });
    const badPreset = await executeAiTool(t, 'connect_cells', { connections: [{ from: a, to: 'nope' }] });
    expect(badPreset.ok).toBe(false);

    const upd = await executeAiTool(t, 'update_cells', {
      cells: [
        { id: a, label: 'Alpha', style: 'fillColor=#dae8fc;rounded=;', data: { rdNote: 'x' } },
        { id: b, dx: 20, dy: -40, width: 200 },
      ],
    });
    expect(upd.ok).toBe(true);
    expect(upd.edits).toHaveLength(1);
    const ca = model.getCell(a)!;
    expect((ca.getValue() as Element).getAttribute('label')).toBe('Alpha');
    expect((ca.getValue() as Element).getAttribute('rdNote')).toBe('x');
    expect((ca.getStyle() as Record<string, unknown>).fillColor).toBe('#dae8fc');
    expect((ca.getStyle() as Record<string, unknown>).rounded).toBeUndefined();
    expect(model.getCell(b)!.getGeometry()).toMatchObject({ x: 320, y: 0, width: 200 });
    const badKey = await executeAiTool(t, 'update_cells', { cells: [{ id: a, label: 'Z', data: { 'bad key': 1 } }] });
    expect(badKey.ok).toBe(false);
    expect((model.getCell(a)!.getValue() as Element).getAttribute('label')).toBe('Alpha');

    const row = await executeAiTool(t, 'arrange_cells', { action: 'row', ids: [a, b, c], gap: 10, x: 0, y: 500 });
    expect(row.edits).toHaveLength(1);
    expect(model.getCell(b)!.getGeometry()!.x).toBe(130);
    const align = await executeAiTool(t, 'arrange_cells', { action: 'align', ids: [a, b, c], align: 'top' });
    expect(align.ok).toBe(true);
    const group = await executeAiTool(t, 'arrange_cells', { action: 'group', ids: [a, b, c], label: 'Group' });
    const gid = group.result.group as string;
    expect(model.getCell(a)!.getParent()!.getId()).toBe(gid);
    const ungroup = await executeAiTool(t, 'arrange_cells', { action: 'ungroup', ids: [gid] });
    expect(ungroup.result.children).toEqual(expect.arrayContaining([a, b, c]));
    t.undo();
    expect(model.getCell(a)!.getParent()!.getId()).toBe(gid);
  });
});
