/**
 * @file review-edit.ts
 * @brief Undoable review edits: the new review data is applied as one change of the tab's graph
 *        model (`model.execute`), like DiagramDocument's page settings, so Ctrl+Z / Ctrl+Y undo and
 *        redo comments and status changes together with the drawing's history, and the model's
 *        change event drives the autosave and the remote "unsaved" state.
 */
import type { GraphDataModel } from '@maxgraph/core';
import type { ReviewData, ReviewStore } from './review-model';

/** Swaps the store's data with the held value on every execute (do, undo, redo). */
export class ReviewChange {
  constructor(
    private readonly store: ReviewStore,
    private data: ReviewData
  ) {}

  execute(): void {
    const previous = this.store.get();
    this.store.replace(this.data);
    this.data = previous;
  }
}

/** Replaces the store's data with `next` as one undoable step of `model`. */
export function applyReviewData(model: GraphDataModel, store: ReviewStore, next: ReviewData): void {
  model.beginUpdate();
  try {
    model.execute(new ReviewChange(store, next) as unknown as Parameters<GraphDataModel['execute']>[0]);
  } finally {
    model.endUpdate();
  }
}
