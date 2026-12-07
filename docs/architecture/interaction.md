# Canvas interaction (draw.io 1:1)

The canvas mouse and keyboard mechanics follow draw.io (app.diagrams.net, Help > Keyboard Shortcuts,
`shortcuts.svg`; jgraph/drawio `EditorUi` / `Graph` defaults). Railway extras stay only where draw.io
has nothing on the same gesture or key. Tested by `tests/e2e/drawio-mechanics.spec.ts` (one check per
changed row) plus the specs named below; unit tests in `src/__tests__/ui/pan.test.ts`.

## Audit (action -> draw.io -> before -> now)

| Action | draw.io | Before | Now / where |
| --- | --- | --- | --- |
| Left drag on empty background | rubber band | panned (`isPanningTrigger`) | **rubber band** (`pan.ts`: `useLeftButtonForPanning = false`, no panning trigger) |
| Shift / Ctrl/Cmd+drag on background | rubber band, toggles / adds | same | same (`isToggleEvent`: Shift too, canvas-interaction.ts) |
| Alt+drag | rubber band, also starting over a shape | same | same (maxGraph forced rubber band) |
| Right-drag | pans (also over shapes) | context menu at the press, no pan | **pans** from the press beyond 4 px (`pan.ts`, FIRE_MOUSE_EVENT: the right press is consumed before selection / move / rubber band) |
| Right click (no move) | context menu (on release) | context menu (on press on macOS / Linux) | **context menu on the release**, skipped after a right-drag (`context-menu.ts` `rightPress`) |
| Space+drag, middle-drag | pan, also over shapes | same | same (force panning) |
| Wheel / Shift+wheel | scroll vertical / horizontal | same | same (`canvas-scroll.ts`) |
| Ctrl/Cmd+wheel, pinch | zoom around the pointer | same | same |
| Alt+wheel | zoom | scrolled | **zoom** around the pointer (`canvas-scroll.ts`) |
| Click | select (group first, second click the child) | same | same (maxGraph `getInitialCellForEvent`, group gap hit) |
| Shift / Ctrl/Cmd+click | toggle | Cmd vs Ctrl guessed from the user agent (maxGraph) | same; Cmd / Ctrl by `navigator.platform` (Ctrl+click on a Mac stays the context menu) |
| Alt+click | cell behind | same | same (`isTransparentClickEvent`) |
| Click on empty background | clear selection (4 px tolerance) | same | same (a rubber band below the tolerance is a click) |
| Drag a shape | move; Alt: no grid; Shift: one axis | same | same |
| Ctrl/Cmd+drag a shape | clone (also an unselected one) | Ctrl only (maxGraph); an unselected shape was not dragged (delayed selection) | **Ctrl or Cmd** (`graph.isCloneEvent`); an unselected pressed shape joins the dragged cells (`SelectionHandler.getCells`, canvas-interaction.ts) |
| Shift+resize | keep proportions | same (maxGraph) | same |
| Ctrl/Cmd+resize | resize around the centre | not centred | **centred** (`VertexHandler.isCenteredEvent`, canvas-interaction.ts) |
| Hover arrows | click: connect to the neighbour or clone+connect; Ctrl/Cmd: clone; Shift: connect; drag: connect; Alt hides | same | same (`hover-arrows.ts`) |
| Rest on a railway object (signal, balise group, train, points, track, section) | none | none | **smart suggestions bar** after 400 ms below the object (outside the arrows / badge): click / Enter adds the suggested object(s), one undo step; Esc hides; View > Smart Suggestions (`smart-suggestions.ts`, [suggestions.md](suggestions.md)) |
| New connection | only from connection points / arrows, never by pressing inside a shape | same | same (`connections.ts`) |
| Double-click a shape | edit label | same; railway objects edit their ID | same (railway extra kept: no draw.io conflict) |
| Enter / F2 | edit label | Enter / Space | **Enter / F2**; Space is only pan mode |
| Esc | cancel the edit / deselect | same | same (deselect fix kept: an outside click commits) |
| Arrow / Shift+arrow | move 1 px / grid size | same | same |
| Ctrl/Cmd+arrow, Ctrl/Cmd+Shift+arrow | resize 1 px / grid size | nothing | **resize** (`edit.nudge`, `resizeSelectionBy`) |
| Delete / Backspace | delete | same | same |
| Ctrl/Cmd+A, Ctrl/Cmd+Shift+A / I / E | select all / none / vertices / edges | same | same |
| Ctrl/Cmd+D, Ctrl/Cmd+Enter | duplicate | Ctrl/Cmd+D only | **both** |
| Ctrl/Cmd+G | group | same | same |
| Ctrl/Cmd+Shift+U | ungroup | Ctrl/Cmd+Shift+G | **Ctrl/Cmd+Shift+U** |
| Ctrl/Cmd+Shift+G | grid on/off | ungroup | **View > Grid** |
| Ctrl/Cmd+Shift+H | fit window | Ctrl/Cmd+1 | **Ctrl/Cmd+Shift+H** (Ctrl/Cmd+1 kept) |
| Ctrl/Cmd+R | rotate 90° clockwise | same | same |

Not changed (differences left on purpose or for later): Ctrl/Cmd+H / Ctrl/Cmd+J flip the selection
(railway extra; draw.io: Ctrl+J = Fit Page, Ctrl+Shift+J two pages, which this editor does not have);
Ctrl/Cmd+Shift+R rotates counter-clockwise; Alt+arrow (select neighbour), Alt+Shift+arrow (clone and
connect), arrows with an empty selection (scroll), double-click on the blank canvas (draw.io: insert
picker) and Alt+Ctrl+Shift+drag (insert / remove space) are not implemented; a palette click with
one shape selected adds and connects the new shape (click-insert.ts; draw.io connects on Alt+click).

## Rules worth knowing

- Click tolerance: `graph.tolerance` (4 px) for the rubber band, the right-button pan
  (`installPanning` mouseMove) and the context menu (`CLICK_TOLERANCE`); a pan never ends in a click.
- The right press is consumed in a `FIRE_MOUSE_EVENT` listener, so it neither selects nor moves nor
  starts a rubber band; the context menu selects like a click (`contextSelectionFor`).
- Browsers fire `contextmenu` on the press (macOS, Linux) or after the release (Windows): the menu
  waits for the release of the right button and is skipped when it moved beyond the tolerance. The
  context-menu key (no press) opens it at once.
- Help > Keyboard Shortcuts: the `View`, `Selection` and `Mouse` sections list these gestures
  (`src/ui/commands/help.ts` `GESTURES`), the key rows come from the commands' `help` entries.
