# Test specification (scenarios as test cases)

Scenarios (see [scenarios.md](scenarios.md)) double as test cases: a test specification is derived
from their steps and exported as XLSX, CSV, Markdown or PDF.

## Modules (`src/scenarios/`)

| File | Role |
|---|---|
| `test-spec.ts` | Pure derivation (DOMParser on the step snapshots, no maxGraph): `buildTestSpec(scenarios, { prefix, ids, includeUml, diagramName })`. |
| `test-spec-export.ts` | Tables: XLSX summary sheet + one sheet per test case, CSV (one row per step), Markdown. |
| `test-spec-files.ts` | Lazy: spec -> `{ blob, fileName }` for `xlsx` / `csv` / `md` / `pdf` (XLSX writer `railway/xlsx.ts`, PDF modules loaded on demand). |
| `test-spec-pdf.ts` | PDF on the scenario PDF infrastructure (jsPDF, PdfFlow, `pdf-table.ts`, DejaVu fonts). `renderTestSpecSection` is shared with the design report. |
| `test-spec-dialog.ts` (+ `test-spec.css`) | Lazy dialog: scenarios, test IDs / prefix, requirement IDs, include UML, live preview, format. |
| `src/ai/test-spec-tool.ts` | AI tool `generate_test_spec`. |

## Derivation

One test case per scenario with steps:

- **ID**: prefix (default `TC-`) + 3-digit number over the chosen scenarios, or an ID edited in the dialog.
- **Title / objective**: scenario name / description.
- **Preconditions**: the non-default object states of step 1.
- **Requirements**: requirement IDs of the scenario and of each step (saved in the scenario data, so
  they round-trip through the file and draw.io export).
- **Steps**: one Given / When / Then row per step:
  - Given: step 1 = the preconditions; later steps = the state after the previous step;
  - When: step name (+ description) and the state changes against the previous step
    (`TC3: free → occupied`, `S2: stop → proceed`, `W1: normal → reverse`, `R1: not set → set`);
  - Then: the changed objects' new states plus the text of an `## Expected` section of the step Markdown.

Every export has empty `Result (Pass/Fail)` and comment columns for the test run.

## Entry points

- Scenario row ⋯ / view banner Export ▾ › "Test specification…".
- File › Export › Scenario › Test Specification… (`scenario-export-request` with `format: 'testspec'`).
- AI tool `generate_test_spec` (requirement IDs set in one undoable edit; optional file download).
- Design report section "Test specification" ([design-report.md](design-report.md)).

Options are stored in `STORAGE_KEYS.scenarioTestSpec` (`rd.scenario.testSpec`).

## Tests

- Unit: `src/scenarios/__tests__/test-spec.test.ts`, `src/ai/__tests__/test-spec-tool.test.ts`.
- E2E: `tests/e2e/test-spec-report.spec.ts` (XLSX parsed: summary + case sheet, Given / When / Then).
