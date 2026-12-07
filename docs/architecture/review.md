# Comments & approvals (review)

Comment threads and review statuses on objects and pages, stored in the `.drawio` file.

## Data and file format

- `src/review/review-model.ts`: `ReviewData = { threads, statuses }`. A thread has a target
  (`pageId` + `cellId`, or a point `x`/`y`, or just the page), status open / resolved (who, when)
  and comments (`author`, ISO `at`, Markdown `text`). A status record keeps the history per object /
  page (`toReview`, `accepted`, `rejected`, `needsChange`, who, when, note); the last entry is the
  current status. `sanitizeReview` cleans untrusted data (limits in `REVIEW_LIMITS`).
- `src/review/project-section.ts`: JSON in the main page's `<diagram rdReview="…">` attribute
  (`{ v: 1, threads, statuses }`; none when empty). draw.io keeps unknown `<diagram>` attributes,
  so the review survives draw.io saves; the tab cache stores it too. Review data is not a drawing
  change for File > Compare….
- `src/review/review-edit.ts`: every edit replaces the store's data as one `model.execute` change of
  the tab's graph model: one undo step, autosave and remote "unsaved" like any edit.
- `src/review/review-items.ts`: items per target for the panel / exports, filters, counts, the
  record table.

## UI (`src/ui/review`)

| File | Role |
|---|---|
| `install-review.ts` | Eager, small: View > Show Comments flag (`rd.review.markers`, default on); loads `review-ui.ts` when the active tab has threads, the right panel "Review" is shown, or a review command runs. |
| `review-author.ts` | Author: the Cloudflare Access email (`currentAccessIdentity`, access-identity.ts), else the name set in the Review panel (`rd.review.author`), else "Anonymous". |
| `review-ui.ts` | Lazy chunk: markers, thread popover, status dialog, Review panel, commands. |
| `review-names.ts` | Railway names of commented objects from every page with entries. |
| `review-export.ts` | Review record CSV / XLSX (record + summary) / PDF (A4 landscape, DejaVu fonts when needed). |
| `ai-review.ts` | AI tools `list_comments`, `add_comment`, `set_review_status`. |

- **Markers**: an HTML layer in the active tab's scroll container (like the problem badges of
  live-problems-overlay.ts), one marker per commented object just outside its **top-left** corner
  (problem badges sit top-right, so they never overlap), or at the point of a point thread; the
  number of open threads, ✓ when all are resolved. Not cells: never saved, printed or exported.
- **Popover** (marker click, Add Comment, panel jump): target name, review status select and
  history, threads (author, time, sanitized Markdown via `scenarios/markdown.ts`), reply, resolve /
  reopen, delete, new thread (Ctrl+Enter posts). Esc closes.
- **Review panel** (right panel tab "Review"): author name, filters (page, comments open /
  resolved, status), counts, items per object / page with status chip and thread count; a click
  shows the page, selects the object and opens its popover; "Comment on page"; Export ▾ CSV / XLSX
  / PDF of the filtered items.
- **Commands** (`src/ui/commands/review.ts`): `addComment` (Edit menu, context menu,
  **Ctrl/Cmd+Alt+M** like Word / Google Docs; matched by `e.code`, no clash with the draw.io keymap
  or the Alt+key state shortcuts; on the empty canvas the context menu comments on that point),
  family `reviewStatus:<status>` (Edit > Set Review Status ▸, on the selection or the page) and
  `reviewStatus:dialog` (with a note; context menu "Set Review Status…"), `toggleReviewMarkers`.

## Tests

`src/review/__tests__/review-model.test.ts`, `review-items.test.ts` (items, filters, record,
exports), `src/__tests__/ui/review-ui.test.ts` (shortcut, popover, markers, undo, status dialog,
panel, save round trip), `src/__tests__/ui/compare-view.test.ts` (AI tools), e2e
`tests/e2e/compare-review.spec.ts`, contrast in `theme-contrast.spec.ts`.
