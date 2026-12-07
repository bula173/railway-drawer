# Design report (File › Export › Design Report (PDF)…)

One PDF of the whole design of the active tab, with chosen sections in a chosen order. Everything
is lazy (`src/ui/design-report/`), nothing is added to the main-editor chunk.

## Modules (`src/ui/design-report/`)

| File | Role |
|---|---|
| `report-plan.ts` | Pure planner: section list (Polish / English titles), stored choice normalisation (`normalizeChoice`, `moveSection`, `enabledSections`), numbering (`planReport`), contents entries, contents page count / pagination (`tocPageCount`, `paginateToc`), `resolveTocPages`, `pageLabel` ("Strona 3 z 12"), `reportFileName`. |
| `report-data.ts` | `collectReportData(source, wanted, lang)`: title block + revisions, sheet plans of every page (`print/sheet-plan.ts`), railway tables of the shown page (interlocking table, conflict matrix + pairs, route table, ETCS balise summary, rule checks, speed profiles), scenarios with steps, test specification, appendix object lists (identifying and km columns only). |
| `report-pdf.ts` | `buildDesignReportPdf(data, run, deps)`: the layout. |
| `report-speed.ts` | Speed chart (`speed-chart.ts`) as SVG markup with a fixed print palette (independent of the app theme). |
| `design-report.ts` | `buildDesignReport` / `exportDesignReport` (collect + PDF + download); `setDesignReportDeps` test seam (e2e). |
| `design-report-dialog.ts` (+ `.css`) | Dialog: sections with checkboxes and ▲/▼ order, language, progress bar, Cancel. |
| `ai-report.ts` | AI tool `export_design_report` (via `AiTarget.exportDesignReport`, app-target.ts). |

Command `exportDesignReport` in `src/ui/commands/print.ts`; menu item in `index.html` (File › Export).
The choice is stored in `STORAGE_KEYS.designReport` (`rd.report.design`: `{ order, disabled, lang }`).

## Sections (default order)

1. Cover (fixed): company / logo, project, title, title-block fields, generated date, revision table. No header.
2. Contents (fixed): entries with page numbers and internal links; its page count is computed before
   the sections (`tocPageCount`) and the pages are filled at the end.
3. Drawing sheets: an overview table, then every drawing page as its print sheet in its own paper size
   (`print/ui/sheet-export.ts` `drawSheetPage`, svg2pdf vectors).
4. Interlocking table and conflict matrix (A4 landscape) + conflicting pairs.
5. Route table (A4 landscape).
6. Balise data (ETCS) summary per group (A4 landscape).
7. Rule check results: error / warning / note counts, issue table (rows tinted by severity), notes.
8. Speed profiles (off by default): per route (max 24) the chart, key points (EoA, SvL, overlap,
   indication, permitted, SBI, EBI, EB stop, release speed) and warnings; simplified model disclaimer.
9. Scenarios: every step (drawing, UML, text) via the scenario PDF renderer (`renderScenarioSteps`).
10. Test specification: summary table + per-case sections (`renderTestSpecSection`, [test-spec.md](test-spec.md)).
11. Appendix: signals, points, track sections with km.

Every section starts on a new page. Every page but the cover gets a header (project — report title,
drawing number) and a footer (date, revision, "Strona x z y" / "Page x of y"); sheet pages get only a
small page number (their title block is the header). Language: Polish or English (default: the
title block language). Polish letters print and extract through the embedded DejaVu fonts.

Progress is reported per unit (sheet, scenario step, speed profile); an `AbortSignal` cancels
between units (`ReportCancelled`, name `AbortError`).

No HTML variant (the PDF reuses the existing PDF renderers; an HTML version was not cheap).

## Tests

- Unit: `src/ui/design-report/__tests__/report-plan.test.ts` (planner, contents page numbers),
  `report-pdf.test.ts` (data of a template tab with a 3-step scenario; real PDF with DejaVu fonts:
  page count, contents entries on their pages, headers / footers, Polish letters, sections off, cancel).
- E2E: `tests/e2e/test-spec-report.spec.ts` (dialog, order, speed on, PDF parsed, Cancel, AI tool);
  `theme-contrast.spec.ts` audits the dialog in both themes.
