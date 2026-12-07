/**
 * @file uml-tools.ts
 * @brief UML diagrams from PlantUML text, the same way as the PlantUML panel (left panel): the
 *        local parser and renderers (src/services/*-diagram-renderer.ts) draw EDITABLE native
 *        shapes inside a group whose PlantUML source is kept with it (`rdPlantUml` in the saved
 *        file), so selecting the group in the PlantUML panel loads the source again. No PlantUML
 *        server is involved. Tools: create_uml_diagram (optionally on a new page), get_uml_source,
 *        update_uml_diagram. One undo step per call; the source change of an update is undoable too.
 */
import type { Cell, Graph } from '@maxgraph/core';
import { ActivityDiagramRenderer } from '../services/activity-diagram-renderer';
import { ClassDiagramRenderer } from '../services/class-diagram-renderer';
import { ComponentDiagramRenderer } from '../services/component-diagram-renderer';
import { PlantUmlGroupManager } from '../services/plantuml-group-manager';
import type { PlantUmlGroupMetadata } from '../services/plantuml-group-manager';
import { PlantUmlParser } from '../services/plantuml-parser';
import type { DiagramData } from '../services/plantuml-parser';
import { SequenceDiagramRenderer } from '../services/sequence-diagram-renderer';
import { StateDiagramRenderer } from '../services/state-diagram-renderer';
import { contentBounds } from './cell-tools';
import type { AiTarget } from './target';
import { fail, ok } from './tool-kit';
import type { Executor, Input } from './tool-kit';

export const UML_KINDS = ['sequence', 'class', 'state', 'activity', 'component'] as const;
type UmlKind = (typeof UML_KINDS)[number];

/** Kind of PlantUML text (the local renderers' kinds). */
export function detectUmlKind(text: string): UmlKind {
  const lines = text.split('\n').map((l) => l.trim());
  const has = (re: RegExp): boolean => lines.some((l) => re.test(l));
  if (has(/^(abstract\s+class|class|interface|enum)\s+\w/i)) return 'class';
  if (has(/\[\*\]/) || has(/^state\s+\w/i)) return 'state';
  if (has(/^(start|stop|end)$/i) || has(/^:[^;]*;$/) || has(/^if\s*\(/i)) return 'activity';
  if (has(/^(component|package|node)\s+/i) || has(/^\[[^\]]+\]/)) return 'component';
  return 'sequence';
}

function withMarkers(text: string): string {
  const t = text.trim();
  return /^@startuml/i.test(t) ? t : `@startuml\n${t}\n@enduml`;
}

function render(graph: Graph, data: DiagramData, group: Cell): void {
  switch (data.type) {
    case 'sequence':
      new SequenceDiagramRenderer(graph).renderIntoGroup(data, group, { fit: false });
      break;
    case 'class':
      new ClassDiagramRenderer(graph).renderIntoGroup(data, group, { fit: false });
      break;
    case 'state':
      new StateDiagramRenderer(graph).renderIntoGroup(data, group, { fit: false });
      break;
    case 'activity':
      new ActivityDiagramRenderer(graph).renderIntoGroup(data, group, { fit: false });
      break;
    case 'component':
      new ComponentDiagramRenderer(graph).renderIntoGroup(data, group, { fit: false });
      break;
  }
}

/** Grows / shrinks the group to its children (+ margin), keeping its top-left. */
function fitGroup(graph: Graph, group: Cell): void {
  let right = 0;
  let bottom = 0;
  for (const child of group.children ?? []) {
    const g = child.getGeometry();
    if (!g) continue;
    if (child.isEdge()) {
      for (const p of [g.sourcePoint, g.targetPoint, ...(g.points ?? [])]) {
        if (!p) continue;
        right = Math.max(right, p.x);
        bottom = Math.max(bottom, p.y);
      }
    } else {
      right = Math.max(right, g.x + g.width);
      bottom = Math.max(bottom, g.y + g.height);
    }
  }
  const geo = group.getGeometry()!.clone();
  geo.width = Math.max(120, right + 20);
  geo.height = Math.max(80, bottom + 20);
  graph.getDataModel().setGeometry(group, geo);
}

function parse(text: string, kind: unknown): { data: DiagramData; warnings: string[] } {
  const source = withMarkers(text);
  const detected = detectUmlKind(source);
  const wanted = typeof kind === 'string' && (UML_KINDS as readonly string[]).includes(kind) ? (kind as UmlKind) : detected;
  const warnings = wanted !== detected ? [`the text looks like a ${detected} diagram; drawn as ${wanted}`] : [];
  const data = PlantUmlParser.parse(source, wanted);
  if (data.elements.length === 0) fail(`nothing to draw: no ${wanted} diagram elements found (the local renderer draws ${UML_KINDS.join(', ')} diagrams; e.g. sequence: "Train -> RBC: MA request")`);
  return { data, warnings };
}

/** Undoable replacement of a group's PlantUML metadata (model.execute; undo / redo swap). */
class UmlSourceChange {
  constructor(
    private readonly manager: PlantUmlGroupManager,
    private readonly cell: Cell,
    private meta: PlantUmlGroupMetadata
  ) {}

  execute(): void {
    const previous = this.manager.getPlantUmlMetadata(this.cell);
    this.manager.setPlantUmlMetadata(this.cell, this.meta);
    if (previous) this.meta = previous;
  }
}

function umlGroup(target: AiTarget, id: unknown): { cell: Cell; manager: PlantUmlGroupManager; meta: PlantUmlGroupMetadata } {
  const manager = new PlantUmlGroupManager(target.graph);
  const cell = target.graph.getDataModel().getCell(String(id ?? ''));
  const meta = cell ? manager.getPlantUmlMetadata(cell) : null;
  if (!cell || !meta) {
    const ids = manager.getAllPlantUmlGroups().map((g) => g.getId());
    fail(`no UML diagram with id "${String(id)}" on the shown page (UML diagrams: ${ids.join(', ') || 'none'})`);
  }
  return { cell: cell!, manager, meta: meta! };
}

export const createUmlDiagram: Executor = async (target, input) => {
  const text = String(input.plantuml);
  const { data, warnings } = parse(text, input.kind);
  let page: Record<string, unknown> | undefined;
  if (typeof input.page === 'string' && input.page.trim()) {
    if (!target.pages) fail('pages are not available here (headless mode): omit page');
    const pages = target.pages!;
    const existing = pages.list().find((p) => p.name.toLowerCase() === String(input.page).trim().toLowerCase());
    const index = existing ? existing.index : pages.add(String(input.page).trim());
    if (pages.shownIndex() !== index) await pages.show(index);
    page = { page: index + 1, name: pages.list()[index]?.name, created: !existing };
  }
  const graph = target.graph;
  const model = graph.getDataModel();
  const manager = new PlantUmlGroupManager(graph);
  const content = contentBounds(graph);
  const x = typeof input.x === 'number' ? input.x : (content?.x ?? 40);
  const y = typeof input.y === 'number' ? input.y : content ? content.y + content.height + 60 : 40;
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : `${data.type.toUpperCase()} Diagram`;
  let group: Cell;
  model.beginUpdate();
  try {
    group = manager.createPlantUmlGroup(graph.getDefaultParent(), name, withMarkers(text), data.type);
    render(graph, data, group);
    fitGroup(graph, group);
    const geo = group.getGeometry()!.clone();
    geo.x = x;
    geo.y = y;
    model.setGeometry(group, geo);
  } finally {
    model.endUpdate();
  }
  const geo = group.getGeometry()!;
  return ok(`Created ${data.type} diagram "${name}" (${data.elements.length} elements, ${data.connections.length} connections)${page ? ` on page "${String(page.name)}"` : ''}`, {
    id: group.getId(),
    kind: data.type,
    elements: data.elements.length,
    connections: data.connections.length,
    bounds: { x: Math.round(geo.x), y: Math.round(geo.y), w: Math.round(geo.width), h: Math.round(geo.height) },
    ...(page ? { page } : {}),
    ...(warnings.length ? { warnings } : {}),
  });
};

export const getUmlSource: Executor = async (target, input) => {
  if (input.id === undefined) {
    const manager = new PlantUmlGroupManager(target.graph);
    const list = manager.getAllPlantUmlGroups().map((g) => {
      const meta = manager.getPlantUmlMetadata(g)!;
      const label = g.getValue();
      return { id: g.getId(), kind: meta.diagramType, name: typeof label === 'string' ? label : '', lines: meta.plantumlSource.split('\n').length };
    });
    return ok(`${list.length} UML diagram(s) on the shown page`, { diagrams: list });
  }
  const { cell, meta } = umlGroup(target, input.id);
  return ok(`UML source of ${cell.getId()} (${meta.diagramType})`, { id: cell.getId(), kind: meta.diagramType, plantuml: meta.plantumlSource });
};

export const updateUmlDiagram: Executor = async (target, input: Input) => {
  const { cell, manager, meta } = umlGroup(target, input.id);
  const text = String(input.plantuml);
  const { data, warnings } = parse(text, input.kind ?? meta.diagramType);
  const graph = target.graph;
  const model = graph.getDataModel();
  model.beginUpdate();
  try {
    const children = [...(cell.children ?? [])];
    if (children.length > 0) graph.removeCells(children, true);
    model.execute(new UmlSourceChange(manager, cell, { ...meta, plantumlSource: withMarkers(text), diagramType: data.type, lastModified: Date.now() }) as unknown as Parameters<typeof model.execute>[0]);
    render(graph, data, cell);
    fitGroup(graph, cell);
  } finally {
    model.endUpdate();
  }
  return ok(`Updated ${data.type} diagram ${cell.getId()} (${data.elements.length} elements, ${data.connections.length} connections)`, {
    id: cell.getId(),
    kind: data.type,
    elements: data.elements.length,
    connections: data.connections.length,
    ...(warnings.length ? { warnings } : {}),
  });
};

