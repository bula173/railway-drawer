/**
 * @file migrate.ts
 * @brief Brings a drawing made by an older version up to the current one (Railway > Migrate Open Diagrams to
 *        the Latest Version: every open tab). Each step only changes what is out of date, so an up-to-date
 *        drawing gets no edit; all steps of one drawing are one undo step. A new drawing convention that
 *        older files lack gets a step here.
 */
import type { GraphDataModel } from '@maxgraph/core';
import { updateRoutePaths } from './route-store';

interface MigrationStep {
  /** What the step did, for the summary ("3 routes redrawn beside their tracks"). */
  describe: (count: number) => string;
  /** Changes the drawing (inside the caller's update); the number of objects changed. */
  run: (model: GraphDataModel) => number;
}

const STEPS: readonly MigrationStep[] = [
  // routes drawn beside their tracks (route-store.ts ROUTE_OFFSET) instead of over them
  {
    describe: (n) => `${n} route${n === 1 ? '' : 's'} redrawn beside the track`,
    run: (model) => updateRoutePaths(model, { onlyChanged: true }).updated,
  },
];

export interface MigrationResult {
  /** One line per step that changed something. */
  changes: string[];
}

/** Runs every migration step on the drawing (one undoable edit; none when nothing is out of date). */
export function migrateDrawing(model: GraphDataModel): MigrationResult {
  const changes: string[] = [];
  model.beginUpdate();
  try {
    for (const step of STEPS) {
      const count = step.run(model);
      if (count > 0) changes.push(step.describe(count));
    }
  } finally {
    model.endUpdate();
  }
  return { changes };
}
