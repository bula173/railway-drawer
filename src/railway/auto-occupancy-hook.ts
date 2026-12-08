/**
 * @file auto-occupancy-hook.ts
 * @brief Auto-occupy under trains, the eager part (small): the setting (Railway > Object State >
 *        Auto-occupy Under Trains, localStorage `rd.railway.autoOccupancy`, default on) and the graph
 *        installer (setup-graph.ts 'auto-occupancy', editor graphs only).
 *
 * The installer listens to the model's BEFORE_UNDO: an edit that moved, inserted or deleted a train
 * or a track section (drag, arrow keys, a train dropped / pasted, place_on_track, …) gets the occupancy pass
 * of auto-occupancy.ts appended to the SAME edit (like snap to track), so one Ctrl+Z undoes the move
 * and the occupancy together; undo / redo replay edits without BEFORE_UNDO, so they never re-run it.
 * An edit that sets track section states itself (MCP `set_states {follow: true}`, train run "Keep
 * final state", route commands with a move) only gets the ownership markers (`adopt`): it decides
 * the states. Loading a file / switching pages (RootChange) and inserting a drawing together with its
 * track sections (a template, a pasted layout) are left alone: they keep their states as drawn.
 *
 * The logic is lazy (import() when the installer runs while the setting is on, or when it is turned
 * on); an edit made before it loaded gets its pass as a separate edit once it has.
 */
import type { Cell, EventObject, EventSource, Graph } from '@maxgraph/core';
import { ChildChange, GeometryChange, InternalEvent, RootChange, ValueChange } from '@maxgraph/core';
import { readFlag, writeFlag } from '../core/safe-storage';
import { STORAGE_KEYS } from '../core/storage-keys';
import { reportLoadFailure } from '../core/load-failure';
import { getCellKind } from './object-data';

export const AUTO_OCCUPANCY_KEY = STORAGE_KEYS.railwayAutoOccupancy;

/** `run`: occupy / free; `adopt`: the edit set section states itself, only record ownership. */
export type AutoOccupancyMode = 'run' | 'adopt';

export interface AutoOccupancyTrigger {
  mode: AutoOccupancyMode;
  /** Trains moved in the edit whose km the edit did not set (their rdKm / rdTrackId follow the drawing). */
  movedTrains: Cell[];
}

type AutoOccupancyModule = typeof import('./auto-occupancy');

let enabled: boolean | null = null;
let logic: AutoOccupancyModule | null = null;
let loading: Promise<AutoOccupancyModule | null> | null = null;

/** Whether sections under trains are occupied automatically (default on). */
export function isAutoOccupancyOn(): boolean {
  enabled ??= readFlag(AUTO_OCCUPANCY_KEY, true);
  return enabled;
}

export function setAutoOccupancyOn(value: boolean): void {
  enabled = value;
  writeFlag(AUTO_OCCUPANCY_KEY, value);
  if (value) void loadAutoOccupancy();
}

export function toggleAutoOccupancy(): void {
  setAutoOccupancyOn(!isAutoOccupancyOn());
}

/** Tests: forget the cached flag (the next read goes to storage). */
export function resetAutoOccupancyCache(): void {
  enabled = null;
}

/** Loads the occupancy logic (once); resolves null when the chunk failed to load. */
export function loadAutoOccupancy(): Promise<AutoOccupancyModule | null> {
  loading ??= import('./auto-occupancy').then(
    (m) => (logic = m),
    (e: unknown) => {
      loading = null;
      reportLoadFailure('warn', 'Railway', 'auto-occupy under trains could not be loaded', e);
      return null;
    }
  );
  return loading;
}

const STATE_ATTR = 'rdState';

/** The cell or one of its descendants is of `kind`. */
function hasKind(cell: Cell | null | undefined, kinds: ReadonlySet<string>, depth = 0): boolean {
  if (!cell) return false;
  const kind = getCellKind(cell);
  if (kind && kinds.has(kind)) return true;
  if (depth > 4) return false;
  return (cell.children ?? []).some((c) => hasKind(c, kinds, depth + 1));
}

const attrOf = (value: unknown, name: string): string => (value instanceof Element ? value.getAttribute(name) ?? '' : '');

const TRIGGER_KINDS: ReadonlySet<string> = new Set(['train', 'trackSection']);
const TRAIN: ReadonlySet<string> = new Set(['train']);
const SECTION: ReadonlySet<string> = new Set(['trackSection']);

/** What an edit asks of the occupancy pass (null: nothing). Exported for tests. */
export function classifyEdit(changes: readonly unknown[]): AutoOccupancyTrigger | null {
  let relevant = false;
  let setsSectionStates = false;
  const moved = new Set<Cell>();
  const kmSet = new Set<Cell>();
  for (const change of changes) {
    if (change instanceof RootChange) return null;
    if (change instanceof GeometryChange) {
      if (!hasKind(change.cell, TRIGGER_KINDS)) continue;
      relevant = true;
      if (getCellKind(change.cell) === 'train') moved.add(change.cell);
    } else if (change instanceof ChildChange) {
      // a drawing inserted with its sections (template, paste of a layout) keeps its states as drawn,
      // like a file opened or a template opened as a tab
      if (change.parent && !change.previous && hasKind(change.child, SECTION)) return null;
      if (hasKind(change.child, TRIGGER_KINDS)) relevant = true;
    } else if (change instanceof ValueChange) {
      const kind = getCellKind(change.cell);
      if (kind === 'trackSection' && attrOf(change.value, STATE_ATTR) !== attrOf(change.previous, STATE_ATTR)) setsSectionStates = true;
      if (hasKind(change.cell, TRAIN)) relevant = true;
      if (kind === 'train' && (attrOf(change.value, 'rdKm') !== attrOf(change.previous, 'rdKm') || attrOf(change.value, 'rdTrackId') !== attrOf(change.previous, 'rdTrackId'))) {
        kmSet.add(change.cell);
      }
    }
  }
  if (!relevant) return null;
  return { mode: setsSectionStates ? 'adopt' : 'run', movedTrains: [...moved].filter((c) => !kmSet.has(c)) };
}

/** setup-graph.ts installer: the occupancy pass after edits that move trains / sections; returns the uninstaller. */
export function installAutoOccupancy(graph: Graph): () => void {
  const model = graph.getDataModel();
  let busy = false;
  const run = (m: AutoOccupancyModule, trigger: AutoOccupancyTrigger): void => {
    busy = true;
    try {
      m.runAutoOccupancy(graph, trigger);
    } finally {
      busy = false;
    }
  };
  const onBeforeUndo = (_sender: EventSource, evt: EventObject): void => {
    if (busy || !isAutoOccupancyOn() || !graph.isEnabled()) return;
    const edit = evt.getProperty('edit') as { changes?: unknown[] } | undefined;
    const trigger = classifyEdit(edit?.changes ?? []);
    if (!trigger) return;
    if (logic) {
      run(logic, trigger);
      return;
    }
    // not loaded yet: its own edit once it is
    void loadAutoOccupancy().then((m) => {
      if (m && isAutoOccupancyOn() && graph.container) run(m, trigger);
    });
  };
  model.addListener(InternalEvent.BEFORE_UNDO, onBeforeUndo);
  if (isAutoOccupancyOn()) void loadAutoOccupancy();
  return () => model.removeListener(onBeforeUndo);
}
