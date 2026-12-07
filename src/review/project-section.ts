/**
 * @file project-section.ts
 * @brief The review's part of the project file (services/project-sections.ts): comments and
 *        review statuses as JSON in the main page's `<diagram rdReview="…">` attribute (draw.io
 *        keeps unknown `<diagram>` attributes, so the review travels with the .drawio file; no
 *        attribute when there is nothing). Imported for its registration by ui/saveload.ts (and the
 *        unit test setup); adds the typed `review` to DiagramDocument, ProjectService and ParsedProject.
 */
import { defineSectionAccessor } from '../document/diagram-document';
import { registerProjectSection } from '../services/project-sections';
import { REVIEW_FORMAT_VERSION, ReviewStore, emptyReview, isEmptyReview, sanitizeReview, type ReviewData } from './review-model';

export const REVIEW_SECTION = 'review';
export const REVIEW_ATTR = 'rdReview';

declare module '../document/diagram-document' {
  interface DiagramDocument {
    /** Comments and review statuses of this document (src/review); saved on the main page's `<diagram>`. */
    readonly review: ReviewStore;
  }
}

declare module '../services/project-service' {
  interface ProjectService {
    readonly review: ReviewStore;
  }
  interface ParsedProject {
    /** The main page's review data (`rdReview`). */
    review: ReviewData;
  }
}

/** The attribute value of `data` ('' = nothing to write). */
export function reviewAttributeValue(data: ReviewData): string {
  return isEmptyReview(data) ? '' : JSON.stringify({ v: REVIEW_FORMAT_VERSION, threads: data.threads, statuses: data.statuses });
}

/** Review data of a `<diagram>` element (empty when missing or unreadable). */
export function parseReviewAttribute(value: string | null | undefined): ReviewData {
  if (!value) return emptyReview();
  try {
    return sanitizeReview(JSON.parse(value));
  } catch {
    return emptyReview();
  }
}

registerProjectSection<ReviewStore, ReviewData>({
  key: REVIEW_SECTION,
  order: 40,
  create: () => new ReviewStore(),
  mainPageAttributes: (store): Record<string, string> => {
    const value = reviewAttributeValue(store.peek());
    return value ? { [REVIEW_ATTR]: value } : {};
  },
  parse: (mainPage) => parseReviewAttribute(mainPage?.getAttribute(REVIEW_ATTR)),
  empty: emptyReview,
  load: (store, parsed) => store.replace(parsed ?? emptyReview()),
  toCache: (store) => (store.isEmpty() ? undefined : store.toJSON()),
  fromCache: (store, cached) => store.replace(sanitizeReview(cached)),
  subscribe: (store, listener) => store.subscribe(listener),
});
defineSectionAccessor(REVIEW_SECTION);
