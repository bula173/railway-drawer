/**
 * @file etcs-overlay-follow.ts
 * @brief The lazy part of etcs-overlay-hook.ts: draws the ETCS overlay again from the input kept on its
 *        layer when a train it shows has moved. The moved trains' km is brought up to date from the
 *        drawing first (as auto-occupancy does; a no-op when it already ran). A front or LRBG given by
 *        hand for the moved train no longer holds and is dropped; everything else (routes / EoA, mode,
 *        speed, chart, …) is kept, so the MA stays and the curves start at the new front.
 */
import type { Cell, Graph } from '@maxgraph/core';
import { ChildChange, GeometryChange, RootChange, ValueChange } from '@maxgraph/core';
import { logger } from '../drawio/logger';
import { refreshTrainKm } from '../railway/auto-occupancy';
import { getCellKind, readObjectId } from '../railway/object-data';
import { drawEtcsOverlay, readOverlayInput } from './etcs-overlay-tool';

/** The overlay layer (etcs-overlay-tool.ts ETCS_OVERLAY_LAYER_ID). */
const LAYER_ID = 'rd-etcs-overlay';
/** Train attributes whose change moves or turns it. */
const MOVE_ATTRS = ['rdKm', 'rdTrackId', 'rdDirection'] as const;

const attrOf = (value: unknown, name: string): string => (value instanceof Element ? (value.getAttribute(name) ?? '') : '');

/** The train cell itself, or the train a moved cell belongs to (a train inside a group). */
function trainOf(cell: Cell | null | undefined): Cell | null {
  for (let c = cell ?? null, depth = 0; c && depth < 4; c = c.getParent(), depth++) if (getCellKind(c) === 'train') return c;
  return null;
}

function inOverlay(cell: Cell | null | undefined): boolean {
  for (let c = cell ?? null; c; c = c.getParent()) if (String(c.getId()) === LAYER_ID) return true;
  return false;
}

export interface MovedTrains {
  trains: Cell[];
  /** Moved in the drawing without the edit setting their km (a drag): the km follows the drawing first. */
  refreshKm: Cell[];
}

/** The trains an edit moved (null: none, or the edit loads a drawing / draws the overlay itself). Exported for tests. */
export function movedTrains(changes: readonly unknown[]): MovedTrains | null {
  const moved = new Set<Cell>();
  const kmSet = new Set<Cell>();
  for (const change of changes) {
    if (change instanceof RootChange) return null;
    if (change instanceof ChildChange) {
      if (inOverlay(change.child) || inOverlay(change.parent) || inOverlay(change.previous)) return null;
      continue;
    }
    if (change instanceof GeometryChange) {
      if (inOverlay(change.cell)) return null;
      const train = trainOf(change.cell);
      if (train) moved.add(train);
    } else if (change instanceof ValueChange) {
      if (inOverlay(change.cell)) return null;
      if (getCellKind(change.cell) === 'train' && MOVE_ATTRS.some((a) => attrOf(change.value, a) !== attrOf(change.previous, a))) {
        moved.add(change.cell);
        kmSet.add(change.cell);
      }
    }
  }
  return moved.size > 0 ? { trains: [...moved], refreshKm: [...moved].filter((c) => !kmSet.has(c)) } : null;
}

const upper = (s: unknown): string => String(s ?? '').trim().toUpperCase();

/** The input to draw the overlay again with after `moved` trains moved (null: none of them is in it). */
export function followInput(input: Record<string, unknown>, movedIds: readonly string[]): Record<string, unknown> | null {
  const ids = new Set(movedIds.map(upper));
  const others = Array.isArray(input.trains) ? (input.trains as unknown[]) : [];
  const mainMoved = ids.has(upper(input.train));
  const otherMoved = others.some((o) => o && typeof o === 'object' && ids.has(upper((o as Record<string, unknown>).train)));
  if (!mainMoved && !otherMoved) return null;
  const next: Record<string, unknown> = { ...input };
  if (mainMoved) {
    delete next.frontKm;
    delete next.lastBalise;
  }
  if (otherMoved) {
    next.trains = others.map((o) => {
      if (!o || typeof o !== 'object' || !ids.has(upper((o as Record<string, unknown>).train))) return o;
      const copy = { ...(o as Record<string, unknown>) };
      delete copy.frontKm;
      return copy;
    });
  }
  return next;
}

/** Draws the overlay again when one of `trains` is in it (`refreshKm`: their km follows the drawing first); true when it did. */
export function followTrains(graph: Graph, trains: readonly Cell[], refreshKm: readonly Cell[] = []): boolean {
  const model = graph.getDataModel();
  const input = readOverlayInput(model);
  if (!input) return false;
  const next = followInput(input, trains.map((t) => readObjectId(t)).filter(Boolean));
  if (!next) return false;
  model.beginUpdate();
  try {
    if (refreshKm.length > 0) refreshTrainKm(model, refreshKm);
    // the model changes before the promise settles (drawEtcsOverlay has no await); a failure (e.g. no
    // signal ahead any more) leaves the overlay as it was
    void drawEtcsOverlay(graph, next).catch((e: unknown) => logger.warn('Railway', 'ETCS overlay not redrawn', e instanceof Error ? e.message : e));
  } finally {
    model.endUpdate();
  }
  return true;
}
