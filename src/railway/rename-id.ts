/**
 * @file rename-id.ts
 * @brief Renames a railway object's ID (`rdId`) in one undoable edit: the ID must be unique per kind (case
 *        insensitive, like the duplicate-id check) and contain no spaces or commas (refLists are comma
 *        separated); every reference to the old ID follows (ref / refList fields whose kinds include the object's,
 *        e.g. a route's entry/exit signal and sections, a balise's group, a signal's routes; a route's required
 *        points text "W1:normal"). A literal label equal to the old ID becomes the new one; `%rdId%` labels
 *        follow by themselves. Used by the in-place ID editor (double-click on a railway object, text-editor.ts).
 */
import type { Cell, GraphDataModel } from '@maxgraph/core';
import { ID_ATTR, getKind } from './catalogue';
import type { KindId } from './catalogue';
import { allCells, buildDataValue, getCellKind, isElementValue, labelShowsId, readObjectId, usedIds, valueLabel } from './object-data';

export type RenameResult = { ok: true; cells: Cell[]; references: number } | { ok: false; error: string };

/** The railway object a double-click on `cell` means: the cell or its nearest ancestor with a kind. */
export function railwayObjectOf(cell: Cell | null | undefined): Cell | null {
  for (let c: Cell | null | undefined = cell; c; c = c.parent) {
    if (getCellKind(c) && isElementValue(c.getValue())) return c;
  }
  return null;
}

/** Why `next` cannot be the ID of `cell` (null: it can). */
export function idProblem(model: GraphDataModel, cell: Cell, next: string): string | null {
  const kind = getCellKind(cell);
  if (!kind) return 'Not a railway object';
  const id = next.trim();
  if (!id) return 'An ID is required';
  if (/[\s,]/.test(id)) return 'An ID has no spaces or commas';
  const current = readObjectId(cell).toUpperCase();
  if (id.toUpperCase() !== current && usedIds(model, kind).has(id.toUpperCase())) {
    return `${id} is already used by another ${getKind(kind)!.label.toLowerCase()}`;
  }
  return null;
}

/** Renames `cell`'s railway ID to `next` (trimmed) and the references to it; one undoable model edit. */
export function renameObjectId(model: GraphDataModel, cell: Cell, next: string): RenameResult {
  const problem = idProblem(model, cell, next);
  if (problem) return { ok: false, error: problem };
  return renameObjectIds(model, [{ cell, to: next }]);
}

/** A route's railML TVD sections kept from an import (railml/export.ts RAILML_TVD_ATTR): section IDs. */
const RAILML_TVD_ATTR = 'rdRailmlTvdSections';

export interface IdRename {
  cell: Cell;
  to: string;
}

/**
 * Renames several railway objects at once (automatic numbering): all renames are applied
 * simultaneously, so swaps (S1 <-> S2) and chains (S1 -> S2, S2 -> S3) are fine, and every reference to
 * an old ID follows its object (never a chain of replacements). One undoable model edit; `extra` runs
 * inside the same update (e.g. storing the numbering conventions). The caller checks uniqueness
 * (numbering.ts) — this only refuses empty IDs and IDs with spaces or commas.
 */
export function renameObjectIds(model: GraphDataModel, renames: readonly IdRename[], extra?: () => void): RenameResult {
  // kind -> OLD (upper case) -> new ID
  const byKind = new Map<KindId, Map<string, string>>();
  const values = new Map<Cell, unknown>();
  for (const { cell, to: next } of renames) {
    const kind = getCellKind(cell);
    if (!kind) return { ok: false, error: 'Not a railway object' };
    const to = next.trim();
    if (!to) return { ok: false, error: 'An ID is required' };
    if (/[\s,]/.test(to)) return { ok: false, error: 'An ID has no spaces or commas' };
    const old = readObjectId(cell);
    if (to === old) continue;
    const label = valueLabel(cell.getValue());
    const attrs: Record<string, string | null> = { [ID_ATTR]: to };
    if (old && !labelShowsId(cell) && label.trim() === old) attrs.label = to;
    values.set(cell, buildDataValue(cell.getValue(), { attrs }));
    if (!old) continue;
    let map = byKind.get(kind);
    if (!map) byKind.set(kind, (map = new Map()));
    if (!map.has(old.toUpperCase())) map.set(old.toUpperCase(), to);
  }
  const lookup = (kinds: readonly KindId[] | undefined, id: string): string | null => {
    const key = id.trim().toUpperCase();
    for (const k of kinds ?? []) {
      const hit = byKind.get(k)?.get(key);
      if (hit !== undefined) return hit;
    }
    return null;
  };
  const replaceList = (raw: string, kinds: readonly KindId[]): string =>
    raw
      .split(',')
      .map((part) => lookup(kinds, part) ?? part.trim())
      .filter(Boolean)
      .join(', ');
  const replacePoints = (raw: string): string =>
    raw
      .split(',')
      .map((part) => {
        const m = /^(\s*)([^\s:=]+)(.*)$/.exec(part);
        const hit = m ? lookup(['points'], m[2]) : null;
        return m && hit !== null ? `${m[1]}${hit}${m[3]}` : part;
      })
      .join(',');

  let references = 0;
  if (byKind.size > 0) {
    for (const other of allCells(model)) {
      const def = getKind(getCellKind(other));
      if (!def) continue;
      let current = values.get(other) ?? other.getValue();
      if (!isElementValue(current)) continue;
      const changed: Record<string, string | null> = {};
      for (const field of def.fields) {
        const raw = (current as Element).getAttribute(field.attr) ?? '';
        if (!raw.trim()) continue;
        let updated = raw;
        if (field.type === 'ref' && field.refKinds) updated = lookup(field.refKinds, raw) ?? raw;
        else if (field.type === 'refList' && field.refKinds?.some((k) => byKind.has(k))) {
          const next = replaceList(raw, field.refKinds);
          // keep the user's spacing when nothing was renamed
          if (next !== replaceList(raw, [])) updated = next;
        } else if (def.id === 'route' && field.key === 'points' && byKind.has('points')) updated = replacePoints(raw);
        if (updated !== raw) changed[field.attr] = updated;
      }
      if (def.id === 'route' && byKind.has('trackSection')) {
        const raw = (current as Element).getAttribute(RAILML_TVD_ATTR) ?? '';
        if (raw.trim()) {
          const next = replaceList(raw, ['trackSection']);
          if (next !== replaceList(raw, [])) changed[RAILML_TVD_ATTR] = next;
        }
      }
      if (Object.keys(changed).length > 0) {
        references += Object.keys(changed).length;
        current = buildDataValue(current, { attrs: changed });
        values.set(other, current);
      }
    }
  }

  if (values.size === 0 && !extra) return { ok: true, cells: [], references: 0 };
  model.beginUpdate();
  try {
    for (const [c, value] of values) model.setValue(c, value);
    extra?.();
  } finally {
    model.endUpdate();
  }
  return { ok: true, cells: [...values.keys()], references };
}
