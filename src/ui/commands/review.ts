/**
 * @file review.ts
 * @brief Review and compare commands: File > Compare…, Edit > Add Comment (Ctrl/Cmd+Alt+M, like
 *        Word / Google Docs; draw.io has no binding there), Edit > Set Review Status ▸ (family
 *        `reviewStatus:<status>` / `reviewStatus:dialog`), View > Show Comments. The UIs load on
 *        first use (src/ui/review/review-ui.ts, src/ui/compare).
 */
import type { Cell } from '@maxgraph/core';
import { isReviewMarkersOn, setReviewMarkersOn, withReviewUi } from '../review/install-review';
import { isMod } from './keymap';
import type { Command, CommandContext } from './types';

/** The cells a review command acts on: the context menu's, else the selection. */
function targetCells(ctx: CommandContext): Cell[] {
  if (ctx.target) return ctx.target.cells.length ? ctx.target.cells : ctx.target.cell ? [ctx.target.cell] : [];
  return ctx.tab?.graph.getSelectionCells() ?? [];
}

export const reviewCommands: readonly Command[] = [
  {
    id: 'compare',
    label: 'Compare…',
    run: (ctx) => {
      const tab = ctx.tab;
      if (tab) void import('../compare/compare-dialog').then((m) => m.openCompareDialog(tab));
    },
  },
  {
    id: 'addComment',
    label: 'Add Comment',
    shortcut: { mod: true, alt: true, key: 'M' },
    // e.code: Alt changes e.key on macOS
    keys: [{ phase: 'capture', guard: 'graph', match: (e) => isMod(e) && e.altKey && !e.shiftKey && e.code === 'KeyM' }],
    help: [{ section: 'Edit', order: 200, description: 'Add a comment to the selected object (or the page)' }],
    isEnabled: (ctx) => !!ctx.tab,
    run: (ctx) => {
      const tab = ctx.tab;
      if (!tab) return;
      const cells = targetCells(ctx);
      const point = ctx.target && !ctx.target.cell ? { clientX: ctx.target.clientX, clientY: ctx.target.clientY } : null;
      withReviewUi((ui) => ui.addCommentCommand(tab, cells[0] ?? null, point));
    },
  },
  {
    id: 'reviewStatus:',
    label: 'Set Review Status',
    family: true,
    isEnabled: (ctx) => !!ctx.tab,
    run: (ctx) => {
      const tab = ctx.tab;
      const arg = ctx.arg ?? '';
      if (!tab || !arg) return;
      const cells = targetCells(ctx);
      withReviewUi((ui) => ui.reviewStatusCommand(tab, arg, cells));
    },
  },
  {
    id: 'toggleReviewMarkers',
    label: 'Show Comments',
    isChecked: () => isReviewMarkersOn(),
    run: () => setReviewMarkersOn(!isReviewMarkersOn()),
  },
];
