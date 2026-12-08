/**
 * @file script-tools.ts
 * @brief The Railway Script as the front door for railway layouts: the caller sends SEMANTIC data
 *        (tracks, points, signals, sections, balise groups, routes… with km chainages) and the app
 *        does the geometry with the ERTMS library symbols. Tools: apply_railway_script (complete
 *        YAML/JSON text, a JSON object, or a patch = upsert by id + delete list; dryRun),
 *        get_railway_script (YAML text or JSON object of the tab), validate_railway_script (errors
 *        with line:col, nothing drawn) and describe_railway_script (grammar, units, defaults,
 *        worked examples). A patch edits the YAML document in place, so comments and the layout
 *        of untouched items are kept.
 */
import { lintLayout } from '../railway/layout-lint';
import { Document, isSeq, parseDocument } from 'yaml';
import type { KindId } from '../railway/catalogue';
import { collectObjects, validateModel } from '../railway/validation';
import { rerouteRadioLinks } from './step-actions';
import { generateScript } from '../railway-script/generate';
import { LISTS, SCRIPT_VERSION, TRACK_NESTED_LISTS } from '../railway-script/language';
import { parseScript } from '../railway-script/parse';
import type { Diagnostic, ParsedScript } from '../railway-script/parse';
import { SCRIPT_TEMPLATES } from '../railway-script/templates';
import { languageReference } from './system-prompt';
import { nameFreshTab } from './page-tools';
import type { AiTarget } from './target';
import { describeCounts, fail, idsByKind, ok } from './tool-kit';
import type { Executor, Input } from './tool-kit';

const LIST_KEYS = new Set(LISTS.map((l) => l.key));

function diagnosticsOut(list: Diagnostic[], severity: 'error' | 'warning', max = 15): Array<{ line: number; col: number; message: string }> {
  return list
    .filter((d) => d.severity === severity)
    .slice(0, max)
    .map((d) => ({ line: d.line, col: d.col, message: d.message }));
}

/** The tab's script text: the stored one, else one generated from the drawing, else an empty script. */
export function currentScript(target: AiTarget): { text: string; source: 'stored' | 'generated' | 'empty' } {
  const stored = target.scriptStore.get();
  if (stored.trim()) return { text: stored, source: 'stored' };
  const model = target.graph.getDataModel();
  if (collectObjects(model).length > 0) return { text: generateScript(model, target.tabName()).text, source: 'generated' };
  return { text: `railwayScript: ${SCRIPT_VERSION}\nname: ${JSON.stringify(target.tabName())}\n`, source: 'empty' };
}

// ---- patch --------------------------------------------------------------------------------------

type Path = Array<string | number>;

interface Located {
  list: string;
  id: string;
  path: Path;
  /** Id of the track item the object is nested in. */
  track?: string;
}

/** Every object item of the document: top-level lists and the lists nested in track items. */
function locate(value: Record<string, unknown>): Located[] {
  const out: Located[] = [];
  for (const { key } of LISTS) {
    const list = value[key];
    if (!Array.isArray(list)) continue;
    list.forEach((item, i) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      if (rec.id !== undefined) out.push({ list: key, id: String(rec.id), path: [key, i] });
      if (key !== 'tracks') return;
      for (const nested of TRACK_NESTED_LISTS) {
        const inner = rec[nested];
        if (!Array.isArray(inner)) continue;
        inner.forEach((child, j) => {
          if (child && typeof child === 'object' && (child as Record<string, unknown>).id !== undefined) {
            out.push({ list: nested, id: String((child as Record<string, unknown>).id), path: [key, i, nested, j], track: String(rec.id ?? '') });
          }
        });
      }
    });
  }
  return out;
}

/** Deletes paths, the highest indices first (so earlier paths stay valid). */
function deletePaths(doc: Document, paths: Path[]): void {
  const sorted = [...paths].sort((a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] === b[i]) continue;
      return typeof a[i] === 'number' && typeof b[i] === 'number' ? (b[i] as number) - (a[i] as number) : String(b[i]).localeCompare(String(a[i]));
    }
    return b.length - a.length;
  });
  for (const p of sorted) doc.deleteIn(p);
}

export interface PatchOutcome {
  text: string;
  upserted: { added: string[]; updated: string[] };
  deleted: string[];
  notFound: string[];
}

/**
 * Applies a patch to script text: `upsert` = lists of items merged by id (keys set, null removes a
 * key; items of a track's nested lists are found there; new items go to the top-level list; a
 * track's nested lists are upserted item by item), `delete` = object ids ("S1", or "signals:S1"
 * for one list) removed wherever they are, `name` / `page` replace those keys.
 */
export function patchScript(text: string, patch: Record<string, unknown>): PatchOutcome {
  const json = /^\s*[{[]/.test(text);
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length > 0) fail(`the current Railway Script has YAML errors (${doc.errors[0].message.split('\n')[0]}); send a complete script instead`);
  if (doc.contents === null) doc.contents = doc.createNode({ railwayScript: SCRIPT_VERSION }) as never;
  const out: PatchOutcome = { text: '', upserted: { added: [], updated: [] }, deleted: [], notFound: [] };
  const js = (): Record<string, unknown> => (doc.toJS() ?? {}) as Record<string, unknown>;

  // deletions first (an id deleted and upserted in one patch is replaced)
  const del = Array.isArray(patch.delete) ? (patch.delete as unknown[]).map(String) : [];
  if (del.length > 0) {
    const all = locate(js());
    const paths: Path[] = [];
    for (const ref of del) {
      const m = /^([A-Za-z]+):(.+)$/.exec(ref.trim());
      const list = m && LIST_KEYS.has(m[1]) ? m[1] : null;
      const id = (list ? m![2] : ref).trim().toUpperCase();
      const hits = all.filter((l) => l.id.toUpperCase() === id && (!list || l.list === list));
      if (hits.length === 0) out.notFound.push(ref);
      else {
        out.deleted.push(ref);
        paths.push(...hits.map((h) => h.path));
      }
    }
    deletePaths(doc, paths);
  }
  for (const key of ['name', 'page'] as const) if (patch[key] !== undefined) doc.setIn([key], doc.createNode(patch[key]));

  const upsert = (patch.upsert ?? {}) as Record<string, unknown>;
  const upsertItem = (list: string, item: Record<string, unknown>): void => {
    const id = String(item.id ?? '').trim();
    if (!id) fail(`patch.upsert.${list}: every item needs an id`);
    const nestedChildren: Array<[string, Record<string, unknown>]> = [];
    const own: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(item)) {
      if (list === 'tracks' && TRACK_NESTED_LISTS.includes(k) && Array.isArray(v)) {
        for (const child of v) if (child && typeof child === 'object') nestedChildren.push([k, { track: id, ...(child as Record<string, unknown>) }]);
      } else own[k] = v;
    }
    const hit = locate(js()).find((l) => l.list === list && l.id.toUpperCase() === id.toUpperCase());
    if (hit && hit.track && typeof own.track === 'string' && own.track.toUpperCase() !== hit.track.toUpperCase()) {
      // moved to another track: out of the old track's nested list, into the top-level list
      const merged = { ...(doc.getIn(hit.path) as { toJSON(): Record<string, unknown> }).toJSON(), ...own };
      for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
      doc.deleteIn(hit.path);
      addItem(list, merged);
      out.upserted.updated.push(id);
    } else if (hit) {
      for (const [k, v] of Object.entries(own)) {
        if (k === 'id') continue;
        if (hit.track && k === 'track') continue; // implied by the track item it is nested in
        if (v === null) doc.deleteIn([...hit.path, k]);
        else doc.setIn([...hit.path, k], doc.createNode(v));
      }
      out.upserted.updated.push(id);
    } else {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(own)) if (v !== null) clean[k] = v;
      addItem(list, clean);
      out.upserted.added.push(id);
    }
    for (const [nestedList, child] of nestedChildren) upsertItem(nestedList, child);
  };
  const addItem = (list: string, item: Record<string, unknown>): void => {
    const seq = doc.getIn([list], true);
    if (isSeq(seq)) seq.items.push(doc.createNode(item, { flow: !json && !Object.values(item).some((v) => v && typeof v === 'object') }) as never);
    else doc.setIn([list], doc.createNode([item]));
  };
  for (const [list, items] of Object.entries(upsert)) {
    if (!LIST_KEYS.has(list)) fail(`patch.upsert.${list}: unknown list; lists: ${[...LIST_KEYS].join(', ')}`);
    if (!Array.isArray(items)) fail(`patch.upsert.${list} must be a list of objects`);
    for (const item of items as unknown[]) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`patch.upsert.${list}: items must be objects with an id`);
      upsertItem(list, item as Record<string, unknown>);
    }
  }
  out.text = json ? `${JSON.stringify(doc.toJS(), null, 2)}\n` : doc.toString({ lineWidth: 0 });
  return out;
}

// ---- input -> script text ----------------------------------------------------------------------

interface ScriptInput {
  text: string;
  mode: 'script' | 'data' | 'patch';
  patch?: PatchOutcome;
}

/** The complete script text a call asks for (exactly one of script / data / patch). */
export function scriptFromInput(target: AiTarget, input: Input): ScriptInput {
  const given = (['script', 'data', 'patch'] as const).filter((k) => input[k] !== undefined);
  if (given.length !== 1) fail('give exactly one of script (complete YAML/JSON text), data (complete script as a JSON object) or patch ({upsert, delete})');
  if (given[0] === 'script') return { text: String(input.script), mode: 'script' };
  if (given[0] === 'data') {
    const data = { railwayScript: SCRIPT_VERSION, ...(input.data as Record<string, unknown>) };
    const stored = target.scriptStore.get();
    const text = /^\s*[{[]/.test(stored) ? `${JSON.stringify(data, null, 2)}\n` : new Document(data).toString({ lineWidth: 0 });
    return { text, mode: 'data' };
  }
  const p = patchScript(currentScript(target).text, input.patch as Record<string, unknown>);
  return { text: p.text, mode: 'patch', patch: p };
}

/** Object ids by kind of a parsed script. */
function scriptIds(parsed: ParsedScript): Map<string, { kind: KindId; id: string }> {
  const out = new Map<string, { kind: KindId; id: string }>();
  for (const [key, o] of parsed.model?.byMatch ?? []) out.set(key, { kind: o.kind, id: o.id });
  return out;
}

function idsOf(map: Map<string, { kind: KindId; id: string }>): Partial<Record<KindId, string[]>> {
  const out: Partial<Record<KindId, string[]>> = {};
  for (const { kind, id } of map.values()) (out[kind] ??= []).push(id);
  for (const list of Object.values(out)) list!.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return out;
}

/** Validation result of a script text against the tab's current script (nothing drawn). */
function validateText(target: AiTarget, text: string): { parsed: ParsedScript; result: Record<string, unknown> } {
  const parsed = parseScript(text);
  const before = scriptIds(parseScript(currentScript(target).text));
  const after = scriptIds(parsed);
  const label = (k: string): string => `${after.get(k)?.kind ?? before.get(k)?.kind}:${after.get(k)?.id ?? before.get(k)?.id}`;
  const result: Record<string, unknown> = {
    valid: !parsed.hasErrors,
    errors: diagnosticsOut(parsed.diagnostics, 'error'),
    warnings: diagnosticsOut(parsed.diagnostics, 'warning', 10),
    ...(parsed.model
      ? {
          objects: idsOf(after),
          wouldAdd: [...after.keys()].filter((k) => !before.has(k)).map(label),
          wouldRemove: [...before.keys()].filter((k) => !after.has(k)).map(label),
        }
      : {}),
  };
  return { parsed, result };
}

function checksSummary(target: AiTarget): Record<string, unknown> {
  const issues = validateModel(target.graph.getDataModel());
  const errors = issues.filter((i) => i.severity === 'error');
  return {
    errors: errors.length,
    warnings: issues.length - errors.length,
    ...(errors.length > 0 ? { firstErrors: errors.slice(0, 8).map((i) => `${i.objectId ? `${i.objectId}: ` : ''}${i.message}`) } : {}),
  };
}

/** check_layout in short: the count per rule and the first findings (the full list: check_layout). */
function layoutSummary(target: AiTarget): Record<string, unknown> {
  const r = lintLayout(target.graph.getDataModel(), { maxIssues: 5 });
  return { issues: r.total, ...(r.total > 0 ? { counts: r.counts, first: r.issues.map((i) => i.message) } : {}) };
}

// ---- tools ----------------------------------------------------------------------------------------

export const applyRailwayScript: Executor = async (target, input) => {
  const shown = target.pages?.shownIndex() ?? 0;
  if (shown !== 0) fail(`the Railway Script belongs to page 1, but page ${shown + 1} is shown: pages {action: "select", page: 1} first`);
  const { text, mode, patch } = scriptFromInput(target, input);
  const patchInfo = patch ? { patch: { added: patch.upserted.added, updated: patch.upserted.updated, deleted: patch.deleted, ...(patch.notFound.length ? { notFound: patch.notFound } : {}) } } : {};
  const { parsed, result: validation } = validateText(target, text);
  if (parsed.hasErrors) {
    return {
      ok: false,
      summary: `Railway Script has ${parsed.diagnostics.filter((d) => d.severity === 'error').length} error(s): nothing changed`,
      result: { ok: false, applied: false, mode, ...validation, ...patchInfo, ...(mode !== 'script' ? { script: text.slice(0, 4000) } : {}) },
    };
  }
  if (input.dryRun === true) return ok(`Railway Script is valid (dry run, nothing drawn)`, { ok: true, applied: false, dryRun: true, mode, ...validation, ...patchInfo });
  const store = target.scriptStore;
  const previous = store.get();
  // a fresh tab (nothing drawn, no script) takes the script's name
  const wasEmpty = !previous.trim() && collectObjects(target.graph.getDataModel()).length === 0;
  const session = await target.scriptSession();
  store.set(text, 'api');
  const out = await session.apply();
  if (!out.ok) {
    store.set(previous, 'api');
    return {
      ok: false,
      summary: 'Railway Script could not be drawn: nothing changed',
      result: { ok: false, applied: false, mode, errors: diagnosticsOut(out.diagnostics, 'error'), warnings: diagnosticsOut(out.diagnostics, 'warning', 5), ...patchInfo },
    };
  }
  // radio links come down onto the trains clear of their (maybe new) IDs: a consist label, a moved train
  const model = target.graph.getDataModel();
  model.beginUpdate();
  try {
    rerouteRadioLinks(target.graph, collectObjects(model).filter((o) => o.kind.id === 'train').map((o) => o.cell));
  } finally {
    model.endUpdate();
  }
  const objects = session.status().lastApply?.objects ?? {};
  const counts = out.counts ?? { added: 0, updated: 0, replaced: 0, removed: 0 };
  const changed = counts.added + counts.updated + counts.replaced + counts.removed;
  const js = parsed.doc.toJS() as { name?: unknown } | null;
  const tabNamed = nameFreshTab(target, typeof js?.name === 'string' ? js.name : '', wasEmpty);
  return ok(changed ? `Applied Railway Script${mode === 'patch' ? ' patch' : ''}: ${describeCounts(objects)}` : 'Railway Script unchanged (the drawing already matches)', {
    ok: true,
    applied: true,
    mode,
    objects,
    changes: counts,
    ids: idsByKind(collectObjects(target.graph.getDataModel())),
    warnings: diagnosticsOut(out.diagnostics, 'warning', 10),
    checks: checksSummary(target),
    layout: layoutSummary(target),
    ...(tabNamed ? { tabRenamed: tabNamed } : {}),
    ...patchInfo,
  });
};

export const validateRailwayScript: Executor = async (target, input) => {
  const { text, mode, patch } = scriptFromInput(target, input);
  const { parsed, result } = validateText(target, text);
  const errors = parsed.diagnostics.filter((d) => d.severity === 'error').length;
  return {
    ok: true,
    summary: errors ? `Railway Script: ${errors} error(s)` : 'Railway Script is valid',
    result: { mode, ...result, ...(patch ? { patched: { added: patch.upserted.added, updated: patch.upserted.updated, deleted: patch.deleted, notFound: patch.notFound } } : {}), ...(input.returnScript === true ? { script: text } : {}) },
  };
};

export const getRailwayScript: Executor = async (target, input) => {
  const { text, source } = currentScript(target);
  const parsed = parseScript(text);
  const session = source === 'stored' ? await target.scriptSession() : null;
  const result: Record<string, unknown> = {
    source,
    format: input.format === 'json' ? 'json' : 'yaml',
    ...(session ? { inSyncWithDrawing: !session.isDirty() && !session.status().conflict } : {}),
    ids: idsOf(scriptIds(parsed)),
    errors: diagnosticsOut(parsed.diagnostics, 'error', 10),
  };
  if (input.format === 'json') {
    if (parsed.doc.errors.length > 0) fail('the script has YAML errors: read it as yaml');
    result.data = parsed.doc.toJS();
  } else result.text = text.length > 100_000 ? text.slice(0, 100_000) : text;
  return ok(`Read the Railway Script (${source}, ${result.format})`, result);
};

const PATCH_HELP = `Patch (apply_railway_script / validate_railway_script {patch}): {"upsert": {"<list>": [{"id": "...", changed keys...}]}, "delete": ["S3", "signals:S4"], "name"?: "...", "page"?: {...}}.
- upsert merges by id into the item wherever it is (top level or nested in a track); new ids are added to the top-level list; a key set to null is removed; a track item's nested lists are upserted item by item.
- delete removes the objects with these ids (any list, or "list:id" for one list). Remove routes that use a deleted signal too, or the script has errors.
- Examples: move a signal: {"upsert": {"signals": [{"id": "S2", "at": 1.150}]}}; change aspects: {"upsert": {"signals": [{"id": "S1", "aspects": 4}]}}; add points: {"upsert": {"points": [{"id": "W3", "track": "T1", "at": 0.9, "to": "T3", "hand": "left"}]}}; runtime state: {"upsert": {"sections": [{"id": "TC2", "state": "occupied"}]}}.`;

const UNITS_HELP = `Units and defaults:
- km = kilometre chainage: a number in kilometres (1.25 = km 1+250) or a string "1+250". Lengths (train length, platform length) are metres; speeds km/h; gradients ‰.
- Nominal direction = increasing km = left to right on the drawing; direction: nominal|reverse (default nominal). Signals stand on the right-hand side of their direction (the app chooses the side).
- tracks: lane 0 = first row, 1 below, -1 above (default: next free lane); kind main|siding (default main). Points: at = toe km on its track, to = diverging track (its nearer end starts at the points), hand left|right read from the toe.
- Missing optional data gets defaults and comes back as warnings; unknown keys are warnings, not errors. Ids are unique per kind (case-insensitive).`;

export const describeRailwayScript: Executor = async (_target, input) => {
  const topic = typeof input.topic === 'string' ? input.topic : 'all';
  const examples = SCRIPT_TEMPLATES.filter((t) => t.id !== 'simple-line').map((t) => ({ title: t.title, yaml: t.text.replace(/^# yaml-language-server.*\n/, '') }));
  const result: Record<string, unknown> = {};
  if (topic === 'all' || topic === 'grammar') {
    result.grammar = `Railway Script (railwayScript: 1): YAML or JSON. Top level: railwayScript: 1, name, page {scale: drawing units per metre (0.5), laneSpacing (80), origin {x, y}}, and lists. Objects on a track have track (track id) + at (km); inside a track item's nested lists (${TRACK_NESTED_LISTS.join(', ')}) the track is implied. Sections: track + from/to (km or axle counter / joint id) or startKm/endKm. Balise groups: balises: count or list; nidC, nidBg. Routes: from/to signal ids, via {W1: reverse}, overlap; path, sections and length are computed. ETCS borders: borders [{id, track, at, direction, type: level|ntc|rbc|levelAnnouncement|rbcAnnouncement, fromLevel, toLevel, ntc, fromRbc, toRbc}] (boards, not signals; a stop marker is a signal type etcsStopMarker). Any object may have x/y (centre, drawing units) to override the layout.`;
    result.keys = languageReference();
    result.units = UNITS_HELP;
  }
  if (topic === 'all' || topic === 'patch') result.patch = PATCH_HELP;
  if (topic === 'all' || topic === 'examples') result.examples = examples;
  return ok(`Railway Script reference (${topic})`, result);
};

