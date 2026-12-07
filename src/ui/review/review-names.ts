/**
 * @file review-names.ts
 * @brief Railway names of the commented objects of a tab ("S2", "Route R1", "Hexagon 5"), read
 *        from every drawing page that has review entries (the Review panel, the exports, the AI
 *        tool list_comments).
 */
import { parseSnapshotCells } from '../../scenarios/scenario-diff';
import { objectTitle } from '../compare/document-diff';
import { reviewItems, type NameInfo, type ReviewItem } from '../../review/review-items';
import type { TabData } from '../tabs';

/** The names per page id and cell id of the pages with review entries. */
export async function reviewNameMap(tab: TabData): Promise<Map<string, Map<string, NameInfo>>> {
  const data = tab.document.review.peek();
  const wanted = new Set([...data.threads.map((t) => t.target.pageId), ...data.statuses.map((s) => s.target.pageId)]);
  const names = new Map<string, Map<string, NameInfo>>();
  for (const page of tab.document.listPages()) {
    if (!wanted.has(page.id)) continue;
    const xml = await tab.document.getPageModelXml(page.index).catch(() => null);
    const map = new Map<string, NameInfo>();
    if (xml) for (const [id, cell] of parseSnapshotCells(xml)) map.set(id, objectTitle(cell));
    names.set(page.id, map);
  }
  return names;
}

/** The tab's review items with railway names. */
export async function tabReviewItems(tab: TabData): Promise<ReviewItem[]> {
  const names = await reviewNameMap(tab);
  return reviewItems(tab.document.review.peek(), tab.document.listPages(), (pageId, cellId) => names.get(pageId)?.get(cellId) ?? null);
}
