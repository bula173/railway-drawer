import { afterEach, describe, expect, it } from 'vitest';
import { PlantUmlGroupManager } from '../../services/plantuml-group-manager';
import { detectUmlKind } from '../uml-tools';
import { executeAiTool } from '../tools';
import type { AiPage, AiPages } from '../target';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

let t: TestTarget;
afterEach(() => t?.destroy());

const SEQ = '@startuml\nparticipant Train\nparticipant RBC\nTrain -> RBC: MA request\nRBC --> Train: MA\n@enduml';

/** In-memory pages (the app's are DiagramDocument pages; e2e covers those). */
function fakePages(): AiPages & { shownLog: number[] } {
  const list: AiPage[] = [{ index: 0, id: 'p0', name: 'Main', shown: true }];
  const shownLog: number[] = [];
  return {
    shownLog,
    list: () => list.map((p) => ({ ...p })),
    shownIndex: () => list.findIndex((p) => p.shown),
    add: (name) => {
      list.push({ index: list.length, id: `p${list.length}`, name, shown: false });
      return list.length - 1;
    },
    rename: (index, name) => {
      list[index].name = name;
    },
    show: async (index) => {
      list.forEach((p) => (p.shown = p.index === index));
      shownLog.push(index);
    },
    remove: async (index) => {
      list.splice(index, 1);
      list.forEach((p, i) => (p.index = i));
      if (!list.some((p) => p.shown)) list[0].shown = true;
    },
  };
}

describe('UML tools', () => {
  it('detects the diagram kind', () => {
    expect(detectUmlKind(SEQ)).toBe('sequence');
    expect(detectUmlKind('class Train {\n +speed: int\n}')).toBe('class');
    expect(detectUmlKind('[*] --> Idle\nIdle --> Moving')).toBe('state');
    expect(detectUmlKind('start\n:Set route;\nstop')).toBe('activity');
    expect(detectUmlKind('[IXL] --> [RBC]')).toBe('component');
  });

  it('create_uml_diagram draws an editable group with its source; get / update / undo', async () => {
    t = createTestTarget();
    const out = await executeAiTool(t, 'create_uml_diagram', { plantuml: SEQ, name: 'MA', x: 100, y: 500 });
    expect(out.ok).toBe(true);
    expect(out.edits).toHaveLength(1);
    expect(out.result).toMatchObject({ kind: 'sequence', elements: 2, connections: 2 });
    const id = String(out.result.id);
    const model = t.graph.getDataModel();
    const group = model.getCell(id)!;
    expect(group.getChildCount()).toBeGreaterThan(2);
    expect(group.getGeometry()).toMatchObject({ x: 100, y: 500 });
    const manager = new PlantUmlGroupManager(t.graph);
    expect(manager.getPlantUmlMetadata(group)!.plantumlSource).toBe(SEQ);
    expect(t.modelXml()).toContain('rdPlantUml');

    const list = await executeAiTool(t, 'get_uml_source', {});
    expect(list.result.diagrams).toEqual([expect.objectContaining({ id, kind: 'sequence' })]);
    const src = await executeAiTool(t, 'get_uml_source', { id });
    expect(src.result.plantuml).toBe(SEQ);

    const next = 'Train -> RBC: Position report\nRBC -> IXL: Route request\nIXL --> RBC: Route set';
    const upd = await executeAiTool(t, 'update_uml_diagram', { id, plantuml: next });
    expect(upd.ok).toBe(true);
    expect(upd.edits).toHaveLength(1);
    expect(upd.result).toMatchObject({ elements: 3, connections: 3 });
    expect(manager.getPlantUmlMetadata(group)!.plantumlSource).toContain('Route request');
    t.undo();
    expect(manager.getPlantUmlMetadata(group)!.plantumlSource).toBe(SEQ);

    const bad = await executeAiTool(t, 'update_uml_diagram', { id: 'nope', plantuml: SEQ });
    expect(String(bad.result.error)).toContain(id);
    const empty = await executeAiTool(t, 'create_uml_diagram', { plantuml: '@startuml\n@enduml' });
    expect(empty.ok).toBe(false);
  });

  it('draws class, state, activity and component diagrams', async () => {
    t = createTestTarget();
    const cases: Array<[string, string]> = [
      ['class', 'class Interlocking {\n +setRoute()\n}\nclass RBC\nInterlocking --> RBC'],
      ['state', '[*] --> Free\nFree --> Occupied : train enters\nOccupied --> Free : train leaves'],
      ['activity', 'start\n:Request route;\n:Lock points;\n:Signal proceed;\nstop'],
      ['component', '[Interlocking] --> [RBC]\n[RBC] --> [EVC]'],
    ];
    for (const [kind, text] of cases) {
      const out = await executeAiTool(t, 'create_uml_diagram', { plantuml: text, kind });
      expect(out.result.error).toBeUndefined();
      expect(out.result.kind).toBe(kind);
      expect(out.result.elements as number).toBeGreaterThan(0);
    }
  });

  it('create_uml_diagram on a new page; pages list / add / rename / select / delete (dryRun)', async () => {
    t = createTestTarget();
    const pages = fakePages();
    t.pages = pages;
    const uml = await executeAiTool(t, 'create_uml_diagram', { plantuml: SEQ, page: 'Sequence' });
    expect(uml.result.page).toEqual({ page: 2, name: 'Sequence', created: true });
    expect(pages.shownIndex()).toBe(1);
    const list = await executeAiTool(t, 'pages', { action: 'list' });
    expect(list.result.pages).toEqual([{ page: 1, name: 'Main' }, { page: 2, name: 'Sequence', shown: true }]);
    const add = await executeAiTool(t, 'pages', { action: 'add', name: 'Blocks', select: false });
    expect(add.result.page).toBe(3);
    await executeAiTool(t, 'pages', { action: 'rename', page: 'Blocks', name: 'Block diagram' });
    const sel = await executeAiTool(t, 'pages', { action: 'select', page: 1 });
    expect(sel.ok).toBe(true);
    expect(pages.shownIndex()).toBe(0);
    const dry = await executeAiTool(t, 'pages', { action: 'delete', page: 'Block diagram', dryRun: true });
    expect(dry.result.wouldDelete).toEqual({ page: 3, name: 'Block diagram' });
    expect(pages.list()).toHaveLength(3);
    await executeAiTool(t, 'pages', { action: 'delete', page: 3 });
    expect(pages.list()).toHaveLength(2);
    const main = await executeAiTool(t, 'pages', { action: 'delete', page: 1 });
    expect(String(main.result.error)).toContain('cannot be deleted');
    const missing = await executeAiTool(t, 'pages', { action: 'select', page: 'Zzz' });
    expect(String(missing.result.error)).toContain('"Main"');
    // the Railway Script belongs to page 1
    await executeAiTool(t, 'pages', { action: 'select', page: 2 });
    const script = await executeAiTool(t, 'apply_railway_script', { script: 'railwayScript: 1\n' });
    expect(String(script.result.error)).toContain('page 1');
  });

  it('pages are refused without a pages service (headless)', async () => {
    t = createTestTarget();
    const out = await executeAiTool(t, 'pages', { action: 'list' });
    expect(String(out.result.error)).toContain('not available');
  });
});

describe('scenario step content', () => {
  it('list_scenarios includeContent returns each step\'s UML and text', async () => {
    t = createTestTarget('railwayScript: 1\ntracks:\n  - { id: T1, startKm: 0, endKm: 1 }\n');
    await executeAiTool(t, 'build_scenario', { name: 'S', steps: [{ name: 'one', uml: SEQ, text: '**hello**' }, { name: 'two' }] });
    const plain = await executeAiTool(t, 'list_scenarios', {});
    const steps = (plain.result.scenarios as Array<{ steps: Array<Record<string, unknown>> }>)[0].steps;
    expect(steps[0]).toMatchObject({ uml: true, text: true });
    const full = await executeAiTool(t, 'list_scenarios', { includeContent: true });
    const fsteps = (full.result.scenarios as Array<{ steps: Array<Record<string, unknown>> }>)[0].steps;
    expect(fsteps[0]).toMatchObject({ uml: SEQ, text: '**hello**' });
    expect(fsteps[1]).toMatchObject({ uml: '', text: '' });
  });
});
