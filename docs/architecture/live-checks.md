# Live checks on the canvas (problem badges)
- **Run** `src/railway/install-railway-data.ts`: the debounced live checks run (validation + rule checks,
  [rules.md](rules.md)) happens while the Checks panel's Live switch OR View > Show Problems on Canvas is on.
  Every run (live or manual) emits `railway-checks-result` `{ graph, issues, notes }` (event bus); a run made
  only for the badges (panel Live off) leaves the Checks panel and its switch badge as they were (manual
  result kept). Rule notes may carry `cellIds` (e.g. a check skipped for some objects: info badges).
- **Eager part** `src/railway/live-problems.ts` (main chunk, small): the option (localStorage
  `rd.railway.canvasProblems`, default on; `isCanvasProblemsOn` / `toggleCanvasProblems`, event
  `railway-canvas-problems`), the last result, `problemCells` (each cell once, in the Checks panel order:
  errors first, then model order), `nextProblemCell` (wraps; the first / last when the selection is not a
  problem cell), F8 / Shift+F8 = View > Next / Previous Problem (`ui/commands/railway.ts`,
  event `railway-problem-nav`: selects the cell, scrolls to it and opens its popup; with the option off it
  still navigates the last result, running the checks first when there is none). Installed in
  `boot/features.ts` before installRailwayData so it gets the first run.
- **Renderer** `src/railway/live-problems-overlay.ts` (lazy chunk, `live-problems.css`, loaded on the first
  result while the option is on): an HTML layer in the graph's scroll container
  (`data-testid="problems-layer"`), not cells: never saved, exported, printed or undoable. Per problem cell a
  badge diagonally outside its top-right corner (never covering the cell: a press inside still moves it; `problem-badge`, `data-cell-id`, `rd-problem-error|warning|info`, the
  count when several findings, `rd-problem-multi`) and an outline glow; positioned from the view states, so
  it follows zoom / scroll / model changes; only cells in the visible part get a badge (culled again on
  scroll, zoom, change). Hover or focus a badge: popup `.rd-problem-pop` with the object ID, the messages
  per severity and "Show in Checks" (opens the Checks panel on that cell); Esc closes; badges are buttons
  (keyboard focus, `aria-expanded` / `aria-describedby`).
- Theme: colours from the theme tokens in both themes (contrast audited, theme-contrast.spec.ts).
- Tests: `src/railway/__tests__/live-problems.test.ts` (cells order, navigation wrap, renderer culling,
  popup, Show in Checks, option), e2e `tests/e2e/numbering-live-checks.spec.ts` (badge on a violation,
  hover message, F8 / Shift+F8, toggle off / on, the fix removes the error).
