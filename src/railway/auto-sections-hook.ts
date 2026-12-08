/**
 * @file auto-sections-hook.ts
 * @brief Auto-split tracks into sections, the eager part (small): the setting (Railway > Auto-split
 *        Tracks into Sections, localStorage `rd.railway.autoSections`, default on) and the graph
 *        installer (setup-graph.ts 'auto-sections', editor graphs only).
 *
 * The installer listens to the model's BEFORE_UNDO: an edit that inserted, moved or deleted an
 * insulated rail joint (TC marker) or an axle counter, or changed its track, gets the split of
 * track-sections.ts for the tracks near the point's old and new position appended to the SAME
 * edit, so one Ctrl+Z undoes both. The pass runs at the end of that BEFORE_UNDO dispatch (a
 * listener added while maxGraph's EventSource fires is still called in the same loop), after snap to
 * track has put the point onto its line. Undo / redo replay edits without BEFORE_UNDO. Loading a
 * file (RootChange) and inserting content together with its track sections (a template, a paste)
 * are left alone: they keep their sections as drawn.
 *
 * The logic is lazy (import() when the installer runs while the setting is on, or when it is turned
 * on); an edit made before it loaded gets its pass as a separate edit once it has.
 */
import type { Cell, EventObject, EventSource, Geometry, Graph } from '@maxgraph/core';
import { ChildChange, GeometryChange, InternalEvent, RootChange, ValueChange } from '@maxgraph/core';
import { readFlag, writeFlag } from '../core/safe-storage';
import { STORAGE_KEYS } from '../core/storage-keys';
import { reportLoadFailure } from '../core/load-failure';
import { getCellKind } from './object-data';

export const AUTO_SECTIONS_KEY = STORAGE_KEYS.railwayAutoSections;

/** A detection point the edit changed, with where it was before (null: inserted). */
export interface ChangedPoint {
  cell: Cell;
  /** Parent and geometry before the edit (a deleted point: its old parent). */
  previousParent: Cell | null;
  previousGeometry: Geometry | null;
}

type SectionsModule = typeof import('./track-sections');

let enabled: boolean | null = null;
let logic: SectionsModule | null = null;
let loading: Promise<SectionsModule | null> | null = null;

/** Whether tracks are split into sections at their detection points automatically (default on). */
export function isAutoSectionsOn(): boolean {
  enabled ??= readFlag(AUTO_SECTIONS_KEY, true);
  return enabled;
}

export function toggleAutoSections(): void {
  enabled = !isAutoSectionsOn();
  writeFlag(AUTO_SECTIONS_KEY, enabled);
  if (enabled) void loadAutoSections();
}

/** Tests: forget the cached flag (the next read goes to storage). */
export function resetAutoSectionsCache(): void {
  enabled = null;
}

/** Loads the split logic (once); resolves null when the chunk failed to load. */
export function loadAutoSections(): Promise<SectionsModule | null> {
  loading ??= import('./track-sections').then(
    (m) => (logic = m),
    (e: unknown) => {
      loading = null;
      reportLoadFailure('warn', 'Railway', 'auto-split into track sections could not be loaded', e);
      return null;
    }
  );
  return loading;
}

const POINT_KINDS: ReadonlySet<string> = new Set(['insulatedJoint', 'axleCounter']);
const isPoint = (cell: Cell | null | undefined): cell is Cell => !!cell && POINT_KINDS.has(getCellKind(cell) ?? '');
const trackOf = (value: unknown): string => (value instanceof Element ? value.getAttribute('rdTrackId') ?? '' : '');

/** The detection points an edit inserted, moved, deleted or put on another track; null: nothing to do. Exported for tests. */
export function classifySectionEdit(changes: readonly unknown[]): ChangedPoint[] | null {
  const points = new Map<Cell, ChangedPoint>();
  const add = (cell: Cell, previousParent: Cell | null, previousGeometry: Geometry | null): void => {
    if (!points.has(cell)) points.set(cell, { cell, previousParent, previousGeometry });
  };
  for (const change of changes) {
    if (change instanceof RootChange) return null;
    if (change instanceof ChildChange) {
      // content inserted with its sections (template, paste) keeps them as drawn
      if (change.parent && !change.previous && getCellKind(change.child) === 'trackSection') return null;
      if (isPoint(change.child)) add(change.child, change.parent ? null : change.previous, change.parent ? null : change.child.getGeometry());
    } else if (change instanceof GeometryChange) {
      if (isPoint(change.cell)) add(change.cell, change.cell.getParent(), change.previous ?? null);
    } else if (change instanceof ValueChange) {
      if (isPoint(change.cell) && trackOf(change.value) !== trackOf(change.previous)) add(change.cell, null, null);
    }
  }
  return points.size > 0 ? [...points.values()] : null;
}

/** setup-graph.ts installer: the split after edits that change detection points; returns the uninstaller. */
export function installAutoSections(graph: Graph): () => void {
  const model = graph.getDataModel();
  let busy = false;
  const run = (m: SectionsModule, points: ChangedPoint[]): void => {
    busy = true;
    try {
      m.runAutoSections(model, points);
    } finally {
      busy = false;
    }
  };
  const onBeforeUndo = (_sender: EventSource, evt: EventObject): void => {
    if (busy || !isAutoSectionsOn() || !graph.isEnabled()) return;
    const edit = evt.getProperty('edit') as { changes?: unknown[] } | undefined;
    const points = classifySectionEdit(edit?.changes ?? []);
    if (!points) return;
    if (!logic) {
      // not loaded yet: its own edit once it is
      void loadAutoSections().then((m) => {
        if (m && isAutoSectionsOn() && graph.container) run(m, points);
      });
      return;
    }
    const loaded = logic;
    // last in this dispatch: after snap to track (installed later) has placed the points
    const late = (): void => {
      model.removeListener(late);
      run(loaded, points);
    };
    model.addListener(InternalEvent.BEFORE_UNDO, late);
  };
  model.addListener(InternalEvent.BEFORE_UNDO, onBeforeUndo);
  if (isAutoSectionsOn()) void loadAutoSections();
  return () => model.removeListener(onBeforeUndo);
}
