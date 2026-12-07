# Version comparison (File > Compare…)

Compares the drawing pages of two versions of a `.drawio` file and shows the differences on the
canvas and as a change list ("lista zmian") for a protocol.

## Modules

| File | Role |
|---|---|
| `src/ui/compare/document-diff.ts` | Pure engine: `readComparable` / `comparableFromParts` (drawing pages of a file; compressed pages inflated; scenario step pages are not drawing pages), `matchPages` (by `<diagram id>`, then unique name, then the main pages), `diffDocuments` (per page the cell diff of `scenarios/scenario-diff.ts`, grouped per object with railway wording: "S2: aspects 3 → 4", "TC3 removed", route points), `pageHighlightXml`, `changeBounds`, `objectTitle`. |
| `src/ui/compare/change-list.ts` | Change list as table / CSV / XLSX / Markdown / self-contained HTML (CSP meta, no scripts, before / after SVG images per changed page). |
| `src/ui/compare/compare-dialog.ts` | Lazy chunk: the dialog and `showComparison`. |
| `src/ui/compare/compare-view.ts` | Lazy chunk: the view and the side-list model (`filterChanges`, `changeKinds`, `groupByPage`). |
| `src/ui/compare/compare-keys.ts` | Eager, tiny: the view's key interceptor slot (added to the app keymap in `boot/features.ts`). |
| `src/ui/commands/review.ts` | Command `compare` (File > Compare…). |

## Sources

- **A file…**: any `.drawio` / `.xml` the app opens; before = the file, after = the current drawing.
- **The last saved version**:
  - a tab bound to a remote file whose provider implements `listVersions` / `readVersion`
    (`StorageProvider`, `share/providers/types.ts`): GitLab = commits that changed the file,
    SharePoint = file versions, the dev fake provider = its saved history. The list is newest first,
    the version the binding knows is preselected. `RemoteSession.boundProvider(tabId)` gives the
    provider (registered as service `remoteSession`).
  - otherwise the drawing **as opened in this tab**: `DiagramDocument.openedSnapshot()` keeps the
    main page model and the kept pages exactly as the file / autosave restore delivered them
    (`rememberOpened` in `applyParsedProject` and `TabManager.restoreFromCache`; no serialisation).
    A new tab has none (the option is disabled).
- **Between two GitLab commits** (providers with `versionKind === 'commit'` and two or more
  versions): older and newer commit; the view then shows the newer commit, not the live drawing.

## View

The active tab's graph div is hidden (never changed); a read-only view graph
(`setupGraph(graph, 'view')`, disabled) shows the newer page plus the highlight layer of the
scenario engine (`rd-diff-layer`, style key `rdDiff`): added green, removed red ghost, moved /
resized blue, changed orange (`DIFF_COLORS`). `body.rd-compare-viewing` dims and disables the menu
bar, toolbar and side panels. The bar: both version labels, page picker (status / renamed),
legend, counts, Export ▾ (CSV, XLSX, Markdown, HTML with images; the filtered list), Close. The side
list groups the changes per page (page added / removed / renamed rows first), filters by object
kind and change type; a click shows the page and zooms to the object with a dashed ring.
Keys: Esc closes (an open Export menu first), Ctrl/Cmd+S passes, other editing keys are swallowed.
Switching tabs closes the view.

## Tests

`src/__tests__/ui/compare-diff.test.ts` (engine, exports), `src/__tests__/ui/compare-view.test.ts`
(side-list model, dialog / view on a tab, CSV, keys), `src/share/__tests__/provider-versions.test.ts`
(GitLab / SharePoint / fake versions), e2e `tests/e2e/compare-review.spec.ts`, contrast in
`theme-contrast.spec.ts`.
