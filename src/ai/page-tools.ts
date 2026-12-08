/**
 * @file page-tools.ts
 * @brief `pages`: the drawing pages (draw.io `<diagram>` pages, View > Pages…) of the active tab:
 *        list, add (and show), rename, select (show), delete (dryRun first). Page 1 is the main page
 *        (project name, Railway Script, scenarios) and cannot be deleted. Like in the app, page
 *        operations are not undoable and showing a page clears the undo history (it is a load).
 */
import type { AiPages, AiTab, AiTabs, AiTarget } from './target';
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

/** A tab given as its 1-based number, id or name (case-insensitive). */
export function resolveTab(tabs: AiTabs, ref: unknown): AiTab {
  const list = tabs.list();
  const key = typeof ref === 'number' ? String(ref) : typeof ref === 'string' ? ref.trim() : '';
  const hit =
    list.find((t) => t.id === key) ??
    list.find((t) => t.name.toLowerCase() === key.toLowerCase()) ??
    (/^\d+$/.test(key) ? list[Number(key) - 1] : undefined);
  return hit ?? fail(`tab ${JSON.stringify(ref ?? null)} not found; tabs: ${list.map((t, i) => `${i + 1} "${t.name}"`).join(', ')}`);
}

/** Tabs named through the `tabs` tool (new with a name, rename) -> that name: apply_railway_script keeps it. */
const namedTabs = new Map<string, string>();

const tabRows = (tabs: AiTabs) => tabs.list().map((t, i) => ({ tab: i + 1, id: t.id, name: t.name, ...(t.active ? { active: true } : {}) }));

/**
 * `tabs`: the app's diagram tabs (each one a project of its own): list, new (blank tab named `name`,
 * shown), rename, select. The active tab is the target of every later tool call.
 */
export const tabsTool: Executor = async (target, input) => {
  const tabs = target.tabs ?? fail('tabs are not available here (headless mode works on one file)');
  const action = String(input.action);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  switch (action) {
    case 'list':
      return ok(`${tabs.list().length} tab(s)`, { tabs: tabRows(tabs) });
    case 'new': {
      const wanted = name || `Diagram ${tabs.list().length + 1}`;
      const created = tabs.create(wanted);
      if (name) namedTabs.set(created.id, created.name);
      return ok(`Opened blank tab "${wanted}" (active)`, { tab: created.name, id: created.id, tabs: tabRows(tabs), note: 'The new tab is now the active tab; later tool calls act on it.' });
    }
    case 'rename': {
      const tab = input.tab === undefined ? (tabs.list().find((t) => t.active) ?? fail('no active tab')) : resolveTab(tabs, input.tab);
      if (!name) fail('rename needs name');
      tabs.rename(tab.id, name);
      namedTabs.set(tab.id, name);
      return ok(`Renamed tab "${tab.name}" to "${name}"`, { id: tab.id, name, tabs: tabRows(tabs) });
    }
    case 'select': {
      const tab = resolveTab(tabs, input.tab);
      tabs.select(tab.id);
      return ok(`Active tab: "${tab.name}"`, { id: tab.id, name: tab.name, tabs: tabRows(tabs) });
    }
    default:
      return fail(`unknown action ${action}`);
  }
};

/**
 * A fresh tab (no railway objects, no stored script, a default or template name) is named after the
 * Railway Script applied to it: tab label and project name, so tabs do not all keep a template name.
 * A tab the client named with the `tabs` tool keeps its name.
 */
export function nameFreshTab(target: AiTarget, scriptName: string, wasEmpty: boolean): string | null {
  const name = scriptName.trim();
  if (!target.tabs || !name || !wasEmpty) return null;
  const active = target.tabs.list().find((t) => t.active);
  if (!active || active.name === name || namedTabs.get(active.id) === active.name) return null;
  target.tabs.rename(active.id, name);
  return name;
}
