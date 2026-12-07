/**
 * @file review-items.ts
 * @brief The review data per object / page for the Review panel and the review record exports:
 *        threads and status history grouped by target, railway names ("Signal S2", "Route R1"),
 *        filters, and the record table (one row per comment / status entry). Pure (no DOM).
 */
import type { Table } from '../railway/report';
import { REVIEW_STATUS_LABELS, targetKey } from './review-model';
import type { ReviewData, ReviewStatus, ReviewStatusEntry, ReviewThread } from './review-model';

export interface NameInfo {
  /** "S2", "Route R1", "Hexagon 5". */
  title: string;
  /** "Signal", "Shape", … */
  kindLabel: string;
}

/** The name of a cell of a page (null: not on the page any more). */
export type NameResolver = (pageId: string, cellId: string) => NameInfo | null;

export interface ReviewPageRef {
  id: string;
  name: string;
}

/** Everything about one target: an object, a page, or a point on a page (one thread). */
export interface ReviewItem {
  key: string;
  pageId: string;
  pageName: string;
  /** '' for page and point items. */
  cellId: string;
  /** Point threads: the point (graph units). */
  point?: { x: number; y: number };
  title: string;
  kindLabel: string;
  /** The object is no longer in the drawing. */
  missing: boolean;
  status: ReviewStatusEntry | null;
  history: ReviewStatusEntry[];
  threads: ReviewThread[];
  openThreads: number;
}

export type ThreadFilter = 'all' | 'open' | 'resolved';
export type StatusFilter = 'all' | 'unset' | ReviewStatus;

export interface ReviewFilter {
  threads: ThreadFilter;
  status: StatusFilter;
  /** Page id, or 'all'. */
  page: string;
}

export const DEFAULT_FILTER: ReviewFilter = { threads: 'all', status: 'all', page: 'all' };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The items of `data` in page order, objects by name, the page item first. */
export function reviewItems(data: Readonly<ReviewData>, pages: readonly ReviewPageRef[], names: NameResolver): ReviewItem[] {
  const pageName = (id: string): string => pages.find((p) => p.id === id)?.name ?? (id ? `Page ${id}` : 'Page');
  const items = new Map<string, ReviewItem>();
  const item = (pageId: string, cellId: string, key: string, point?: { x: number; y: number }): ReviewItem => {
    let it = items.get(key);
    if (!it) {
      const name = cellId ? names(pageId, cellId) : null;
      const page = pageName(pageId);
      it = {
        key,
        pageId,
        pageName: page,
        cellId,
        ...(point ? { point } : {}),
        title: cellId ? (name?.title ?? `Object ${cellId}`) : point ? `Point (${Math.round(point.x)}, ${Math.round(point.y)})` : `Page "${page}"`,
        kindLabel: cellId ? (name?.kindLabel ?? 'Object') : point ? 'Point' : 'Page',
        missing: !!cellId && !name,
        status: null,
        history: [],
        threads: [],
        openThreads: 0,
      };
      items.set(key, it);
    }
    return it;
  };
  for (const record of data.statuses) {
    const it = item(record.target.pageId, record.target.cellId ?? '', targetKey(record.target));
    it.history = record.history.slice();
    it.status = record.history[record.history.length - 1] ?? null;
  }
  for (const thread of data.threads) {
    const t = thread.target;
    const point = !t.cellId && t.x !== undefined && t.y !== undefined ? { x: t.x, y: t.y } : undefined;
    const it = item(t.pageId, t.cellId ?? '', point ? `${t.pageId}\u0000@${thread.id}` : targetKey(t), point);
    it.threads.push(thread);
    if (thread.status === 'open') it.openThreads++;
  }
  const pageOrder = (id: string): number => {
    const i = pages.findIndex((p) => p.id === id);
    return i < 0 ? pages.length : i;
  };
  return [...items.values()].sort(
    (a, b) => pageOrder(a.pageId) - pageOrder(b.pageId) || Number(!!a.cellId || !!a.point) - Number(!!b.cellId || !!b.point) || collator.compare(a.title, b.title)
  );
}

export function filterItems(items: readonly ReviewItem[], filter: ReviewFilter): ReviewItem[] {
  return items.filter((it) => {
    if (filter.page !== 'all' && it.pageId !== filter.page) return false;
    if (filter.status === 'unset' ? it.status !== null : filter.status !== 'all' && it.status?.status !== filter.status) return false;
    if (filter.threads === 'open' && it.openThreads === 0) return false;
    if (filter.threads === 'resolved' && !it.threads.some((t) => t.status === 'resolved')) return false;
    return true;
  });
}

/** Counts for the panel header: open / resolved threads, objects per status. */
export function reviewCounts(items: readonly ReviewItem[]): { open: number; resolved: number; statuses: Record<ReviewStatus, number> } {
  const statuses: Record<ReviewStatus, number> = { toReview: 0, accepted: 0, rejected: 0, needsChange: 0 };
  let open = 0;
  let resolved = 0;
  for (const it of items) {
    open += it.openThreads;
    resolved += it.threads.length - it.openThreads;
    if (it.status) statuses[it.status.status]++;
  }
  return { open, resolved, statuses };
}

/** "2025-03-01 14:05" (local time) of an ISO time ('' when invalid). */
export function formatReviewTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const RECORD_COLUMNS = ['No.', 'Page', 'Object', 'Kind', 'Entry', 'Thread', 'Status', 'Author', 'Time', 'Text'];

/** The review record: per item its status history, then each thread's comments (oldest first). */
export function reviewRecordTable(items: readonly ReviewItem[]): Table {
  const rows: Table['rows'] = [];
  for (const it of items) {
    const base = [it.pageName, `${it.title}${it.missing ? ' (deleted)' : ''}`, it.kindLabel];
    for (const h of it.history) rows.push([rows.length + 1, ...base, 'Status', '', REVIEW_STATUS_LABELS[h.status], h.by, formatReviewTime(h.at), h.note]);
    for (const t of it.threads) {
      const state = t.status === 'open' ? 'Open' : `Resolved${t.resolvedBy ? ` by ${t.resolvedBy}` : ''}`;
      t.comments.forEach((c, i) => rows.push([rows.length + 1, ...base, i === 0 ? 'Comment' : 'Reply', state, it.status ? REVIEW_STATUS_LABELS[it.status.status] : '', c.author, formatReviewTime(c.at), c.text]));
    }
  }
  return { title: 'Review record', columns: RECORD_COLUMNS, rows };
}
