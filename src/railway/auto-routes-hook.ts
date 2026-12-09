/**
 * @file auto-routes-hook.ts
 * @brief Auto-create routes, the eager part (small): the per-diagram setting (Railway > Auto-create
 *        Routes, Data panel: root attribute `rdAutoRoutes`, project-settings.ts; default on) and the graph installer (setup-graph.ts
 *        'auto-routes', editor graphs only).
 *
 * The installer listens to the model's BEFORE_UNDO: an edit that inserted, moved or deleted a
 * signal, or changed its ID, type or direction, gets the route pass of auto-routes.ts appended to
 * the SAME edit (one Ctrl+Z). Like auto-sections-hook.ts the pass is added as a one-shot listener
 * while the event fires, so it runs last (after snap to track and the section split). Loading a
 * file (RootChange) and inserting content together with its routes (a template, a paste) are left
 * alone. Undo / redo replay edits without BEFORE_UNDO. The logic is lazy (import() when installed);
 * an edit made before it loaded gets its pass as a separate edit.
 */
import type { Cell, EventObject, EventSource, Graph, GraphDataModel } from '@maxgraph/core';
import { ChildChange, GeometryChange, InternalEvent, RootChange, ValueChange } from '@maxgraph/core';
import { reportLoadFailure } from '../core/load-failure';
import { getCellKind } from './object-data';
import { AUTO_ROUTES_ATTR, isDiagramAutoOn, setDiagramAuto } from './project-settings';

type RoutesModule = typeof import('./auto-routes');

let logic: RoutesModule | null = null;
let loading: Promise<RoutesModule | null> | null = null;

/** Whether the diagram (`rdAutoRoutes` on its root cell, missing = on) creates routes between consecutive signals automatically. */
export function isAutoRoutesOn(model: GraphDataModel): boolean {
  return isDiagramAutoOn(model, AUTO_ROUTES_ATTR);
}

/** Switches it for the diagram (one undoable edit, saved with the file). */
export function toggleAutoRoutes(model: GraphDataModel): void {
  const on = !isAutoRoutesOn(model);
  setDiagramAuto(model, AUTO_ROUTES_ATTR, on);
  if (on) void loadAutoRoutes();
}

/** Loads the route logic (once); resolves null when the chunk failed to load. */
export function loadAutoRoutes(): Promise<RoutesModule | null> {
  loading ??= import('./auto-routes').then(
    (m) => (logic = m),
    (e: unknown) => {
      loading = null;
      reportLoadFailure('warn', 'Railway', 'auto-create routes could not be loaded', e);
      return null;
    }
  );
  return loading;
}

const ROUTE_ATTRS = ['rdId', 'rdDirection', 'rdSignalType'];
const attr = (value: unknown, name: string): string => (value instanceof Element ? value.getAttribute(name) ?? '' : '');

/** The signals an edit inserted, moved, deleted or re-typed; null: nothing to do. Exported for tests. */
export function classifyRouteEdit(changes: readonly unknown[]): Cell[] | null {
  const signals = new Set<Cell>();
  for (const change of changes) {
    if (change instanceof RootChange) return null;
    if (change instanceof ChildChange) {
      // content inserted with its routes (template, paste) keeps them as drawn
      if (change.parent && !change.previous && getCellKind(change.child) === 'route') return null;
      if (getCellKind(change.child) === 'signal') signals.add(change.child);
    } else if (change instanceof GeometryChange) {
      if (getCellKind(change.cell) === 'signal') signals.add(change.cell);
    } else if (change instanceof ValueChange) {
      if (getCellKind(change.cell) === 'signal' && ROUTE_ATTRS.some((a) => attr(change.value, a) !== attr(change.previous, a))) signals.add(change.cell);
    }
  }
  return signals.size > 0 ? [...signals] : null;
}

/** setup-graph.ts installer: the route pass after edits that change signals; returns the uninstaller. */
export function installAutoRoutes(graph: Graph): () => void {
  const model = graph.getDataModel();
  let busy = false;
  const run = (m: RoutesModule, changed: Cell[]): void => {
    busy = true;
    try {
      m.createRoutes(graph, { changed });
    } finally {
      busy = false;
    }
  };
  const onBeforeUndo = (_sender: EventSource, evt: EventObject): void => {
    if (busy || !isAutoRoutesOn(model) || !graph.isEnabled()) return;
    const edit = evt.getProperty('edit') as { changes?: unknown[] } | undefined;
    const changed = classifyRouteEdit(edit?.changes ?? []);
    if (!changed) return;
    if (!logic) {
      void loadAutoRoutes().then((m) => {
        if (m && isAutoRoutesOn(model) && graph.container) run(m, changed);
      });
      return;
    }
    const loaded = logic;
    // last in this dispatch: after snap to track and the section split
    const late = (): void => {
      model.removeListener(late);
      run(loaded, changed);
    };
    model.addListener(InternalEvent.BEFORE_UNDO, late);
  };
  model.addListener(InternalEvent.BEFORE_UNDO, onBeforeUndo);
  // the files a tab opens later set the diagram setting: load the (small) logic anyway
  void loadAutoRoutes();
  return () => model.removeListener(onBeforeUndo);
}
