/**
 * @file ai-review.ts
 * @brief The AI tools list_comments / add_comment / set_review_status on a tab
 *        (src/ai/app-target.ts; input already checked against the schemas in src/ai/tool-defs.ts).
 *        Objects are named by their railway id (rdId, e.g. S2) or cell id on the shown page; each
 *        change is one undo step (review-edit.ts).
 */
import type { Cell } from '@maxgraph/core';
import { readObjectId, readAttr } from '../../railway/object-data';
import { KIND_ATTR } from '../../railway/catalogue';
import { applyReviewData } from '../../review/review-edit';
import { filterItems, formatReviewTime } from '../../review/review-items';
import { REVIEW_STATUSES, addThread, replyToThread, setReviewStatus, setThreadStatus } from '../../review/review-model';
import type { ReviewData, ReviewStatus, ReviewTarget } from '../../review/review-model';
import type { TabData } from '../tabs';
import { reviewAuthor } from './review-author';
import { tabReviewItems } from './review-names';

type Input = Record<string, unknown>;

function shownPageId(tab: TabData): string {
  return tab.document.listPages()[tab.document.shownPageIndex()]?.id ?? '';
}

function author(): string {
  return `${reviewAuthor()} (AI)`;
}

/** The cell of `ref` on the shown page: railway id (with `kind` when ambiguous), else cell id. */
function findCell(tab: TabData, ref: string, kind?: string): Cell {
  const model = tab.graph.getDataModel();
  const all = Object.values(model.cells ?? {}) as Cell[];
  const hits = all.filter((c) => readObjectId(c) === ref && (!kind || readAttr(c, KIND_ATTR) === kind));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new Error(`"${ref}" names ${hits.length} objects (${[...new Set(hits.map((c) => readAttr(c, KIND_ATTR)))].join(', ')}): give "kind"`);
  const byId = model.getCell(ref);
  if (byId && byId.getId() !== '0' && byId.getId() !== '1') return byId;
  throw new Error(`no object "${ref}" on the shown page`);
}

function apply(tab: TabData, next: ReviewData): void {
  applyReviewData(tab.graph.getDataModel(), tab.document.review, next);
}

export async function aiListComments(tab: TabData, input: Input): Promise<Record<string, unknown>> {
  const threads = input.threads === 'open' || input.threads === 'resolved' ? input.threads : 'all';
  const page = input.page === 'shown' ? shownPageId(tab) : 'all';
  const items = filterItems(await tabReviewItems(tab), { threads, status: 'all', page });
  return {
    items: items.map((it) => ({
      page: it.pageName,
      object: it.title,
      kind: it.kindLabel,
      ...(it.cellId ? { cellId: it.cellId } : {}),
      ...(it.missing ? { deleted: true } : {}),
      ...(it.status ? { status: it.status.status, statusBy: it.status.by, statusAt: formatReviewTime(it.status.at), ...(it.status.note ? { statusNote: it.status.note } : {}) } : {}),
      threads: it.threads
        .filter((t) => threads === 'all' || t.status === threads)
        .map((t) => ({ id: t.id, status: t.status, comments: t.comments.map((c) => ({ author: c.author, at: formatReviewTime(c.at), text: c.text.slice(0, 2000) })) })),
    })),
  };
}

export function aiAddComment(tab: TabData, input: Input): Record<string, unknown> {
  const text = typeof input.text === 'string' ? input.text : '';
  if (!text.trim()) throw new Error('"text" is empty');
  const ctx = { author: author() };
  let data = tab.document.review.peek() as ReviewData;
  let threadId = typeof input.replyTo === 'string' ? input.replyTo : '';
  let object = '';
  if (threadId) {
    if (!data.threads.some((t) => t.id === threadId)) throw new Error(`no thread "${threadId}" (list_comments gives the ids)`);
    data = replyToThread(data, threadId, text, ctx);
  } else {
    const pageId = shownPageId(tab);
    let target: ReviewTarget = { pageId };
    if (typeof input.object === 'string' && input.object.trim()) {
      const cell = findCell(tab, input.object.trim(), typeof input.kind === 'string' ? input.kind : undefined);
      target = { pageId, cellId: String(cell.getId()) };
      object = readObjectId(cell) || String(cell.getId());
    }
    const added = addThread(data, target, text, ctx);
    data = added.data;
    threadId = added.threadId;
  }
  if (input.resolve === true) data = setThreadStatus(data, threadId, 'resolved', ctx);
  apply(tab, data);
  return { threadId, ...(object ? { object } : {}), resolved: input.resolve === true };
}

export function aiSetReviewStatus(tab: TabData, input: Input): Record<string, unknown> {
  const status = input.status as ReviewStatus;
  if (!REVIEW_STATUSES.includes(status)) throw new Error(`"status" must be one of ${REVIEW_STATUSES.join(', ')}`);
  const note = typeof input.note === 'string' ? input.note : '';
  const pageId = shownPageId(tab);
  const refs = Array.isArray(input.objects) ? (input.objects as unknown[]).filter((r): r is string => typeof r === 'string' && !!r.trim()) : [];
  const kind = typeof input.kind === 'string' ? input.kind : undefined;
  const targets = refs.length ? refs.map((r) => ({ pageId, cellId: String(findCell(tab, r.trim(), kind).getId()) })) : [{ pageId }];
  let data = tab.document.review.peek() as ReviewData;
  for (const t of targets) data = setReviewStatus(data, t, status, note, { author: author() });
  apply(tab, data);
  return { status, objects: refs.length ? refs : ['(page)'] };
}
