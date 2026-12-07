/**
 * @file install-review.ts
 * @brief Comments & approvals, the eager part (small): View > Show Comments (persisted, default on),
 *        and the triggers that load the review UI chunk (review-ui.ts): the active tab has comment
 *        threads (markers), the right panel view "Review" is shown, or a review command runs.
 *        Nothing of the review UI is downloaded before.
 */
import { emit, on } from '../../core/event-bus';
import { reportLoadFailure } from '../../core/load-failure';
import { readFlag, writeFlag } from '../../core/safe-storage';
import { STORAGE_KEYS } from '../../core/storage-keys';
import { RIGHT_PANEL_EVENT } from '../../scenarios/scenarios-panel';
import type { TabManager } from '../tabs';

declare module '../../core/event-bus' {
  interface AppEventMap {
    /** View > Show Comments changed. */
    'review-markers': boolean;
  }
}

export const REVIEW_PANEL_ID = 'review-panel';

let markersOn: boolean | null = null;

/** Whether the comment markers are shown on the canvas (default on). */
export function isReviewMarkersOn(): boolean {
  markersOn ??= readFlag(STORAGE_KEYS.reviewMarkers, true);
  return markersOn;
}

export function setReviewMarkersOn(value: boolean): void {
  markersOn = value;
  writeFlag(STORAGE_KEYS.reviewMarkers, value);
  emit('review-markers', value);
}

type ReviewUiModule = typeof import('./review-ui');
let tabs: TabManager | null = null;
let loading: Promise<ReviewUiModule> | null = null;

/** Loads the review UI chunk (once) and attaches it to the tabs. */
export function withReviewUi(run: (ui: ReviewUiModule) => unknown): void {
  if (!tabs) return;
  const manager = tabs;
  loading ??= import('./review-ui').then((m) => {
    m.attachReviewUi(manager);
    return m;
  });
  loading.then(run).catch((error: unknown) => {
    loading = null;
    reportLoadFailure('error', 'Review', 'comments could not be loaded', error);
  });
}

export function installReview(tabManager: TabManager): void {
  tabs = tabManager;
  // a new TabManager (tests): attach the loaded UI to it again
  loading = null;
  let unsubscribe: (() => void) | null = null;
  const check = (): void => {
    if (loading) return;
    const store = tabManager.getActiveTab()?.document.review;
    if (store && isReviewMarkersOn() && store.peek().threads.length > 0) withReviewUi(() => undefined);
  };
  const follow = (): void => {
    unsubscribe?.();
    unsubscribe = tabManager.getActiveTab()?.document.review.subscribe(check) ?? null;
    check();
  };
  on('tab-changed', follow);
  on('review-markers', check);
  on(RIGHT_PANEL_EVENT, (detail) => {
    if (detail?.view === 'review') withReviewUi((ui) => ui.showReviewPanel());
  });
  follow();
}
