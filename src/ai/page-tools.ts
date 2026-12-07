/**
 * @file page-tools.ts
 * @brief `pages`: the drawing pages (draw.io `<diagram>` pages, View > Pages…) of the active tab:
 *        list, add (and show), rename, select (show), delete (dryRun first). Page 1 is the main page
 *        (project name, Railway Script, scenarios) and cannot be deleted. Like in the app, page
 *        operations are not undoable and showing a page clears the undo history (it is a load).
 */
import type { AiPages } from './target';
import { fail, ok } from './tool-kit';
import type { Executor } from './tool-kit';

/** Index (0-based) of a page given as a 1-based number or a name. */
export function resolvePage(pages: AiPages, ref: unknown): number {
  const list = pages.list();
  if (typeof ref === 'number') {
    if (ref >= 1 && ref <= list.length) return ref - 1;
  } else if (typeof ref === 'string' && ref.trim()) {
    const key = ref.trim().toLowerCase();
    const hit = list.find((p) => p.name.toLowerCase() === key) ?? (/^\d+$/.test(key) ? list[Number(key) - 1] : undefined);
    if (hit) return hit.index;
  }
  return fail(`page ${JSON.stringify(ref ?? null)} not found; pages: ${list.map((p) => `${p.index + 1} "${p.name}"`).join(', ')}`);
}

const rows = (pages: AiPages) => pages.list().map((p) => ({ page: p.index + 1, name: p.name, ...(p.shown ? { shown: true } : {}) }));

export const pagesTool: Executor = async (target, input) => {
  const pages = target.pages ?? fail('pages are not available here (headless mode works on the first page only)');
  const action = String(input.action);
  switch (action) {
    case 'list':
      return ok(`${pages.list().length} page(s)`, { pages: rows(pages) });
    case 'add': {
      const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : `Page ${pages.list().length + 1}`;
      const index = pages.add(name);
      if (input.select !== false) await pages.show(index);
      return ok(`Added page ${index + 1} "${name}"${input.select !== false ? ' (shown)' : ''}`, { page: index + 1, name, pages: rows(pages) });
    }
    case 'rename': {
      const index = resolvePage(pages, input.page);
      const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : fail('rename needs name');
      pages.rename(index, name);
      return ok(`Renamed page ${index + 1} to "${name}"`, { page: index + 1, name, pages: rows(pages) });
    }
    case 'select': {
      const index = resolvePage(pages, input.page);
      await pages.show(index);
      return ok(`Showing page ${index + 1} "${pages.list()[index]?.name ?? ''}"`, { page: index + 1, pages: rows(pages) });
    }
    case 'delete': {
      const index = resolvePage(pages, input.page);
      if (index === 0) fail('page 1 (the main page with the Railway Script and scenarios) cannot be deleted');
      const name = pages.list()[index]?.name ?? '';
      if (input.dryRun === true) return ok(`Would delete page ${index + 1} "${name}" (dry run)`, { dryRun: true, wouldDelete: { page: index + 1, name }, note: 'deleting a page cannot be undone' });
      await pages.remove(index);
      return ok(`Deleted page ${index + 1} "${name}"`, { deleted: { page: index + 1, name }, pages: rows(pages) });
    }
    default:
      return fail(`unknown action ${action}`);
  }
};
