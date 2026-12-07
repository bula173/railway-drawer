/**
 * @file undo-edits.ts
 * @brief Undo of the AI's own edits (chat "Undo AI turn", "Scenario from Description…" Undo):
 *        an edit is undone only while it is the next one on its tab's undo history, so later
 *        edits of the user are never thrown away.
 */
import type { AiTarget } from './target';

/** The edits of one tool call on one tab (undo order: newest first). */
export interface TurnEdits {
  target: AiTarget;
  edits: object[];
}

/** Undoes `edits` (newest first) while each is the next one on the tab's undo history. */
export function undoOwnEdits(target: AiTarget, edits: object[]): number {
  let n = 0;
  for (let i = edits.length - 1; i >= 0; i--) {
    if (!target.nextUndoEdit || target.nextUndoEdit() !== edits[i]) break;
    target.undo();
    n++;
  }
  return n;
}

/** Undoes every entry's edits, newest first; stops at the first edit that is no longer next. */
export function undoTurnEdits(turns: readonly TurnEdits[]): { undone: number; total: number } {
  let undone = 0;
  const total = turns.reduce((sum, t) => sum + t.edits.length, 0);
  for (let i = turns.length - 1; i >= 0; i--) {
    const n = undoOwnEdits(turns[i].target, turns[i].edits);
    undone += n;
    if (n < turns[i].edits.length) break;
  }
  return { undone, total };
}
