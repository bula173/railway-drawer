/**
 * @file numbering.ts
 * @brief Automatic numbering of railway objects (Railway > Renumber Objects…, AI tool renumber_objects):
 *        conventions per kind (template with `{n}` / `{side}` / `{track}` / route `{entry}` `{exit}`, start,
 *        step, digits, prefix / suffix, a station prefix, direction parity for signals and balise groups:
 *        PKP style odd numbers for one direction, even for the other), ordering (km ascending = the nominal
 *        direction, tie-break track lane top -> bottom; or by x), a plan (old -> new, conflicts) and its
 *        application as ONE undoable edit through rename-id.ts (`renameObjectIds`: every reference follows).
 *        The conventions are stored on the diagram (root attribute `rdNumbering`) when applied. Pure model
 *        code: the dialog (numbering-dialog.ts) and the AI tool share it.
 */
import type { Cell, GraphDataModel } from '@maxgraph/core';
import type { KindId } from './catalogue';
import { getKind, parseNumber } from './catalogue';
import { centerOf, trackPolyline } from './geometry';
import { kmAtPoint, kmScaleOf } from './km';
import { allCells, getCellKind, nextFreeId, usedIds } from './object-data';
import { readRootAttribute, setRootAttribute } from './project-settings';
import { railwayObjectOf, renameObjectIds } from './rename-id';
import type { RenameResult } from './rename-id';
import { projectPoint } from './topology';
import type { RailObject } from './validation';
import { collectObjects } from './validation';

/** Kinds the numbering handles, in dialog order. */
export const NUMBERING_KINDS = ['signal', 'points', 'trackSection', 'baliseGroup', 'axleCounter', 'insulatedJoint', 'route'] as const;
export type NumberingKind = (typeof NUMBERING_KINDS)[number];

/** Kinds with a direction field: direction parity and `{side}` apply. */
export const DIRECTED_KINDS: ReadonlySet<NumberingKind> = new Set<NumberingKind>(['signal', 'baliseGroup']);

export type NumberingOrder = 'km' | 'x';
/** Direction parity: `oddNominal` = nominal direction odd numbers, reverse even (PKP style); `evenNominal` the opposite. */
export type Parity = 'none' | 'oddNominal' | 'evenNominal';
export type NumberingScope = 'selection' | 'page';

export interface KindConvention {
  enabled: boolean;
  /** `{n}` number, `{side}` direction token, `{track}` the object's track ID; routes also `{entry}` / `{exit}`. */
  template: string;
  start: number;
  step: number;
  /** Minimum digits of `{n}` (zero padded). */
  digits: number;
  prefix: string;
  suffix: string;
  parity: Parity;
  /** `{side}` of nominal / reverse objects. */
  sideNominal: string;
  sideReverse: string;
}

export interface NumberingSettings {
  scope: NumberingScope;
  order: NumberingOrder;
  /** Prepended to every new ID (e.g. a station code `KR`). */
  station: string;
  /** Objects locked with Arrange > Lock (style `locked=1` on them, a group or the layer) keep their ID. */
  keepLocked: boolean;
  /** Numbers whose ID is taken by an object that keeps its ID are skipped (else: a conflict). */
  skipTaken: boolean;
  kinds: Record<NumberingKind, KindConvention>;
}

/** Root cell attribute with the diagram's conventions (JSON, without the scope). */
export const NUMBERING_ATTR = 'rdNumbering';

const base = (template: string, enabled = true): KindConvention => ({
  enabled,
  template,
  start: 1,
  step: 1,
  digits: 0,
  prefix: '',
  suffix: '',
  parity: 'none',
  sideNominal: 'N',
  sideReverse: 'R',
});

export interface ConventionPreset {
  id: string;
  label: string;
  convention: Partial<KindConvention>;
}

/** Built-in presets per kind (the first is the default). */
export const KIND_PRESETS: Record<NumberingKind, readonly ConventionPreset[]> = {
  signal: [
    { id: 'S-seq', label: 'S{n}: S1, S2, S3 …', convention: { template: 'S{n}', parity: 'none' } },
    { id: 'S-pkp', label: 'S{n}, PKP parity: odd nominal / even reverse', convention: { template: 'S{n}', parity: 'oddNominal' } },
    { id: 'n-pkp', label: '{n}, PKP parity: odd nominal / even reverse', convention: { template: '{n}', parity: 'oddNominal' } },
    { id: 'side', label: '{side}{n}: N1, R2 … (direction letter)', convention: { template: '{side}{n}', parity: 'none', sideNominal: 'N', sideReverse: 'R' } },
  ],
  points: [
    { id: 'W', label: 'W{n}: W1, W2 …', convention: { template: 'W{n}' } },
    { id: 'Zw', label: 'Zw{n}: Zw1, Zw2 …', convention: { template: 'Zw{n}' } },
    { id: 'n', label: '{n}: 1, 2 …', convention: { template: '{n}' } },
  ],
  trackSection: [
    { id: 'TC', label: 'TC{n}: TC1, TC2 …', convention: { template: 'TC{n}' } },
    { id: 'nT', label: '{n}T: 1T, 2T …', convention: { template: '{n}T' } },
    { id: 'TS', label: 'TS{n}: TS1, TS2 …', convention: { template: 'TS{n}' } },
  ],
  baliseGroup: [
    { id: 'BG', label: 'BG{n}: BG1, BG2 …', convention: { template: 'BG{n}', parity: 'none' } },
    { id: 'BG-parity', label: 'BG{n}, odd nominal / even reverse', convention: { template: 'BG{n}', parity: 'oddNominal' } },
  ],
  axleCounter: [
    { id: 'AC', label: 'AC{n}: AC1, AC2 …', convention: { template: 'AC{n}' } },
    { id: 'n', label: '{n}: 1, 2 …', convention: { template: '{n}' } },
  ],
  insulatedJoint: [
    { id: 'J', label: 'J{n}: J1, J2 …', convention: { template: 'J{n}' } },
    { id: 'IJ', label: 'IJ{n}: IJ1, IJ2 …', convention: { template: 'IJ{n}' } },
  ],
  route: [
    { id: 'R', label: 'R{n}: R1, R2 …', convention: { template: 'R{n}' } },
    { id: 'entry-exit', label: '{entry}-{exit}: S1-S3 …', convention: { template: '{entry}-{exit}' } },
  ],
};

const DEFAULT_ENABLED: ReadonlySet<NumberingKind> = new Set<NumberingKind>(['signal', 'points', 'trackSection', 'baliseGroup']);

export function defaultConvention(kind: NumberingKind): KindConvention {
  return { ...base('', DEFAULT_ENABLED.has(kind)), ...KIND_PRESETS[kind][0].convention };
}

export function defaultNumberingSettings(): NumberingSettings {
  const kinds = Object.fromEntries(NUMBERING_KINDS.map((k) => [k, defaultConvention(k)])) as Record<NumberingKind, KindConvention>;
  return { scope: 'page', order: 'km', station: '', keepLocked: true, skipTaken: true, kinds };
}

const int = (v: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};
const text = (v: unknown, fallback: string, max = 40): string => (typeof v === 'string' ? v.slice(0, max) : fallback);

/** Settings from untrusted JSON (diagram attribute, user presets, AI input), missing values = defaults. */
export function normalizeNumberingSettings(raw: unknown): NumberingSettings {
  const d = defaultNumberingSettings();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  const out: NumberingSettings = {
    scope: r.scope === 'selection' ? 'selection' : 'page',
    order: r.order === 'x' ? 'x' : 'km',
    station: text(r.station, '', 20).trim(),
    keepLocked: typeof r.keepLocked === 'boolean' ? r.keepLocked : d.keepLocked,
    skipTaken: typeof r.skipTaken === 'boolean' ? r.skipTaken : d.skipTaken,
    kinds: d.kinds,
  };
  const kinds = r.kinds && typeof r.kinds === 'object' ? (r.kinds as Record<string, unknown>) : {};
  for (const k of NUMBERING_KINDS) {
    const c = kinds[k];
    if (!c || typeof c !== 'object') continue;
    const v = c as Record<string, unknown>;
    const def = d.kinds[k];
    out.kinds[k] = {
      enabled: typeof v.enabled === 'boolean' ? v.enabled : def.enabled,
      template: text(v.template, def.template).trim() || def.template,
      start: int(v.start, def.start, 0, 999_999),
      step: int(v.step, def.step, 1, 1000),
      digits: int(v.digits, def.digits, 0, 6),
      prefix: text(v.prefix, '', 20).trim(),
      suffix: text(v.suffix, '', 20).trim(),
      parity: v.parity === 'oddNominal' || v.parity === 'evenNominal' ? v.parity : 'none',
      sideNominal: text(v.sideNominal, def.sideNominal, 10).trim(),
      sideReverse: text(v.sideReverse, def.sideReverse, 10).trim(),
    };
  }
  return out;
}

/** The stored form (no scope: that is chosen per run). */
export function serializeNumberingSettings(s: NumberingSettings): string {
  const { scope: _scope, ...rest } = s;
  return JSON.stringify(rest);
}

/** The diagram's conventions (root attribute), defaults when none / invalid. */
export function readNumberingSettings(model: GraphDataModel): NumberingSettings {
  const raw = readRootAttribute(model, NUMBERING_ATTR);
  if (!raw) return defaultNumberingSettings();
  try {
    return normalizeNumberingSettings(JSON.parse(raw));
  } catch {
    return defaultNumberingSettings();
  }
}

// ---- locks (draw.io `locked=1` on the cell, a group or the layer; ui/cell-lock.ts reads the same style key)

function hasLockedStyle(cell: Cell): boolean {
  const raw = cell.getStyle() as unknown;
  if (typeof raw === 'string') return /(^|;)\s*locked\s*=\s*(1|true)\s*(;|$)/.test(raw);
  if (!raw || typeof raw !== 'object') return false;
  const v = (raw as Record<string, unknown>).locked;
  return v === true || v === 1 || v === '1' || v === 'true';
}

export function isLockedObject(cell: Cell): boolean {
  for (let c: Cell | null = cell; c; c = c.getParent()) if (hasLockedStyle(c)) return true;
  return false;
}

// ---- ordering

interface Placed {
  o: RailObject;
  km: number | null;
  /** Lane: y of the object's track at the object (else its own centre y). */
  lane: number;
  x: number;
}

const EPS = 1e-6;

function kmOfObject(o: RailObject, tracks: Map<string, RailObject>): number | null {
  const own = parseNumber(o.values.km, 'km');
  if (own !== null) return own;
  if (o.kind.id === 'trackSection') {
    const a = parseNumber(o.values.kmStart, 'km');
    const b = parseNumber(o.values.kmEnd, 'km');
    if (a !== null && b !== null) return Math.min(a, b);
    if (a !== null || b !== null) return a ?? b;
  }
  const c = centerOf(o.cell);
  const track = tracks.get((o.values.trackId ?? '').trim().toUpperCase());
  const scale = track ? kmScaleOf(track) : null;
  return c && scale ? kmAtPoint(scale, c) : null;
}

function laneOf(o: RailObject, tracks: Map<string, RailObject>): number {
  const c = centerOf(o.cell) ?? { x: 0, y: 0 };
  const track = tracks.get((o.values.trackId ?? '').trim().toUpperCase());
  const line = track ? trackPolyline(track.cell) : null;
  return line && line.length >= 2 ? projectPoint(c, line).point.y : c.y;
}

const naturalCompare = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function comparePlaced(order: NumberingOrder) {
  return (a: Placed, b: Placed): number => {
    if (order === 'km' && a.km !== null && b.km !== null && Math.abs(a.km - b.km) > EPS) return a.km - b.km;
    if (order === 'km' && Math.abs(a.lane - b.lane) > EPS) return a.lane - b.lane;
    if (Math.abs(a.x - b.x) > EPS) return a.x - b.x;
    if (Math.abs(a.lane - b.lane) > EPS) return a.lane - b.lane;
    return naturalCompare(a.o.id, b.o.id);
  };
}

// ---- plan

export type RowStatus = 'rename' | 'same' | 'kept' | 'conflict';

export interface PlanRow {
  cellId: string;
  cell: Cell;
  kind: NumberingKind;
  old: string;
  next: string;
  status: RowStatus;
  /** Why the row is a conflict, or why it keeps its ID. */
  reason?: string;
  /** km (or x) the order used, for the preview. */
  position: string;
  direction?: string;
}

export interface NumberingPlan {
  rows: PlanRow[];
  changes: number;
  conflicts: number;
  /** Remarks for the preview (kinds ordered by x for lack of km, ...). */
  notes: string[];
}

/** One ID from a convention. */
export function formatNumberedId(conv: KindConvention, n: number, station: string, vars: Record<string, string> = {}): string {
  const num = String(n).padStart(conv.digits, '0');
  const body = conv.template.replace(/\{(n|side|track|entry|exit)\}/g, (_m, key: string) => (key === 'n' ? num : vars[key] ?? ''));
  return `${station}${conv.prefix}${body}${conv.suffix}`;
}

/** Number sequence of a convention for a direction (parity: odd / even series). */
function sequence(conv: KindConvention, direction: string): () => number {
  let n = conv.start;
  let step = conv.step;
  if (conv.parity !== 'none') {
    const reverse = direction === 'reverse';
    const wantOdd = (conv.parity === 'oddNominal') !== reverse;
    if (Math.abs(n % 2) !== (wantOdd ? 1 : 0)) n += 1;
    step = conv.step * 2;
  }
  return () => {
    const out = n;
    n += step;
    return out;
  };
}

/**
 * The ID of ONE new object of `kind` under the diagram's conventions (the smart suggestions, inserts that
 * should look renumbered already): the first number of the kind's sequence (direction parity, `{side}`,
 * `{track}`, route `{entry}` / `{exit}`, station prefix) whose ID is not in `taken` (upper case; default:
 * the IDs in use). Kinds without an enabled convention get the generated `S1`, `BG1`, ... (nextFreeId).
 */
export function nextConventionalId(
  model: GraphDataModel,
  kind: KindId,
  vars: { direction?: string; track?: string; entry?: string; exit?: string } = {},
  taken: Set<string> = usedIds(model, kind)
): string {
  const settings = readNumberingSettings(model);
  const conv = (NUMBERING_KINDS as readonly string[]).includes(kind) ? settings.kinds[kind as NumberingKind] : null;
  if (!conv || !conv.enabled) return nextFreeId(kind, taken);
  const direction = vars.direction ?? '';
  const values: Record<string, string> = {
    side: direction === 'reverse' ? conv.sideReverse : direction === 'nominal' ? conv.sideNominal : '',
    track: vars.track ?? '',
    entry: vars.entry ?? '',
    exit: vars.exit ?? '',
  };
  if (!/\{n\}/.test(conv.template)) {
    const id = formatNumberedId(conv, 0, settings.station, values);
    return id && !taken.has(id.toUpperCase()) ? id : nextFreeId(kind, taken);
  }
  const next = sequence(conv, direction);
  for (let i = 0; i < 100_000; i++) {
    const id = formatNumberedId(conv, next(), settings.station, values);
    if (!taken.has(id.toUpperCase())) return id;
  }
  return nextFreeId(kind, taken);
}

/** The cells in scope: the selected railway objects (and railway objects inside selected groups). */
function scopeCellIds(model: GraphDataModel, selection: readonly Cell[]): Set<string> {
  const ids = new Set<string>();
  const add = (cell: Cell): void => {
    if (getCellKind(cell)) ids.add(String(cell.getId()));
    for (const child of cell.children ?? []) add(child);
  };
  for (const cell of selection) {
    if (!model.contains(cell)) continue;
    const obj = railwayObjectOf(cell);
    if (obj) ids.add(String(obj.getId()));
    add(cell);
  }
  return ids;
}

/**
 * The numbering of the model's objects under `settings` (nothing is changed). `selection` is used when
 * `settings.scope` is `selection`.
 */
export function planNumbering(model: GraphDataModel, settings: NumberingSettings, selection: readonly Cell[] = []): NumberingPlan {
  const objects = collectObjects(model);
  const tracks = new Map(objects.filter((o) => o.kind.id === 'track' || o.kind.id === 'trackSection').filter((o) => o.id).map((o) => [o.id.toUpperCase(), o] as const));
  const inScope = settings.scope === 'selection' ? scopeCellIds(model, selection) : null;
  const rows: PlanRow[] = [];
  const notes: string[] = [];
  // new ID of renamed signals (routes' {entry} / {exit})
  const signalIds = new Map<string, string>();

  const kindsInOrder = [...NUMBERING_KINDS].sort((a, b) => (a === 'route' ? 1 : 0) - (b === 'route' ? 1 : 0));
  for (const kind of kindsInOrder) {
    const conv = settings.kinds[kind];
    const all = objects.filter((o) => o.kind.id === kind);
    if (!conv.enabled || all.length === 0) continue;
    const label = getKind(kind as KindId)!.plural;
    const targets: RailObject[] = [];
    const reserved = new Set<string>();
    const kept: PlanRow[] = [];
    for (const o of all) {
      const outOfScope = inScope !== null && !inScope.has(o.cellId);
      const locked = settings.keepLocked && isLockedObject(o.cell);
      if (outOfScope || locked) {
        if (o.id) reserved.add(o.id.toUpperCase());
        if (locked && !outOfScope) {
          kept.push({ cellId: o.cellId, cell: o.cell, kind, old: o.id, next: o.id, status: 'kept', reason: 'locked', position: '' });
        }
      } else targets.push(o);
    }
    if (targets.length === 0) {
      rows.push(...kept);
      continue;
    }
    if (!/\{n\}/.test(conv.template) && !(kind === 'route' && /\{(entry|exit)\}/.test(conv.template))) {
      notes.push(`${label}: the template "${conv.template}" has no {n}, so every object gets the same ID`);
    }

    // order
    let placed: Placed[];
    if (kind === 'route') {
      const signals = new Map(objects.filter((o) => o.kind.id === 'signal' && o.id).map((o) => [o.id.toUpperCase(), o] as const));
      placed = targets.map((o) => {
        const entry = signals.get((o.values.entrySignal ?? '').trim().toUpperCase());
        const at = entry ?? o;
        const c = centerOf(at.cell) ?? { x: 0, y: 0 };
        return { o, km: kmOfObject(at, tracks), lane: laneOf(at, tracks), x: c.x };
      });
    } else {
      placed = targets.map((o) => ({ o, km: kmOfObject(o, tracks), lane: laneOf(o, tracks), x: (centerOf(o.cell) ?? { x: 0 }).x }));
    }
    let order = settings.order;
    if (order === 'km') {
      const missing = placed.filter((p) => p.km === null).length;
      if (missing > 0) {
        order = 'x';
        notes.push(`${label}: ordered by x (${missing} of ${placed.length} without km)`);
      }
    }
    placed.sort(comparePlaced(order));

    // numbers
    const seqs = new Map<string, () => number>();
    const nextNumber = (direction: string): number => {
      const key = conv.parity === 'none' ? '' : direction === 'reverse' ? 'reverse' : 'nominal';
      let seq = seqs.get(key);
      if (!seq) seqs.set(key, (seq = sequence(conv, key)));
      return seq();
    };
    const kindRows: PlanRow[] = [];
    for (const p of placed) {
      const direction = DIRECTED_KINDS.has(kind) ? (p.o.values.direction ?? '').trim() : '';
      const vars: Record<string, string> = {
        side: direction === 'reverse' ? conv.sideReverse : direction === 'nominal' ? conv.sideNominal : '',
        track: (p.o.values.trackId ?? '').trim(),
      };
      if (kind === 'route') {
        const entry = (p.o.values.entrySignal ?? '').trim();
        const exit = (p.o.values.exitSignal ?? '').trim();
        vars.entry = signalIds.get(entry.toUpperCase()) ?? entry;
        vars.exit = signalIds.get(exit.toUpperCase()) ?? exit;
      }
      let next = formatNumberedId(conv, nextNumber(direction), settings.station, vars);
      if (settings.skipTaken && /\{n\}/.test(conv.template)) {
        for (let guard = 0; reserved.has(next.toUpperCase()) && guard < 10_000; guard++) {
          next = formatNumberedId(conv, nextNumber(direction), settings.station, vars);
        }
      }
      const position = order === 'km' && p.km !== null ? `km ${p.km.toFixed(3)}` : `x ${Math.round(p.x)}`;
      const row: PlanRow = { cellId: p.o.cellId, cell: p.o.cell, kind, old: p.o.id, next, status: next === p.o.id ? 'same' : 'rename', position };
      if (direction) row.direction = direction;
      if (!next.trim()) Object.assign(row, { status: 'conflict', reason: 'empty ID' });
      else if (/[\s,]/.test(next)) Object.assign(row, { status: 'conflict', reason: 'an ID has no spaces or commas' });
      else if (reserved.has(next.toUpperCase())) Object.assign(row, { status: 'conflict', reason: `${next} is kept by another ${getKind(kind)!.label.toLowerCase()}` });
      kindRows.push(row);
    }
    // duplicates among the new IDs
    const count = new Map<string, number>();
    for (const r of kindRows) count.set(r.next.toUpperCase(), (count.get(r.next.toUpperCase()) ?? 0) + 1);
    for (const r of kindRows) {
      if (r.status !== 'conflict' && (count.get(r.next.toUpperCase()) ?? 0) > 1) Object.assign(r, { status: 'conflict', reason: `${r.next} would be used twice` });
    }
    if (kind === 'signal') for (const r of kindRows) if (r.old && r.status !== 'conflict') signalIds.set(r.old.toUpperCase(), r.next);
    rows.push(...kindRows, ...kept);
  }
  return {
    rows,
    changes: rows.filter((r) => r.status === 'rename').length,
    conflicts: rows.filter((r) => r.status === 'conflict').length,
    notes,
  };
}

export type ApplyNumberingResult = RenameResult & { renamed?: Array<{ kind: NumberingKind; from: string; to: string }> };

/**
 * Applies a plan (no conflicts) as ONE undoable edit: the renames with their references and, with
 * `store`, the conventions on the diagram.
 */
export function applyNumbering(model: GraphDataModel, plan: NumberingPlan, store?: NumberingSettings): ApplyNumberingResult {
  if (plan.conflicts > 0) return { ok: false, error: `${plan.conflicts} conflict${plan.conflicts === 1 ? '' : 's'}: change the conventions first` };
  const renames = plan.rows.filter((r) => r.status === 'rename' && model.contains(r.cell));
  const serialized = store ? serializeNumberingSettings(store) : null;
  const storeChanges = serialized !== null && readRootAttribute(model, NUMBERING_ATTR) !== serialized;
  if (renames.length === 0 && !storeChanges) return { ok: true, cells: [], references: 0, renamed: [] };
  const result = renameObjectIds(
    model,
    renames.map((r) => ({ cell: r.cell, to: r.next })),
    storeChanges ? () => void setRootAttribute(model, NUMBERING_ATTR, serialized) : undefined
  );
  return result.ok ? { ...result, renamed: renames.map((r) => ({ kind: r.kind, from: r.old, to: r.next })) } : result;
}

/** Number of cells per kind in the model (dialog: kinds without objects are shown greyed). */
export function countNumberingKinds(model: GraphDataModel): Record<NumberingKind, number> {
  const out = Object.fromEntries(NUMBERING_KINDS.map((k) => [k, 0])) as Record<NumberingKind, number>;
  for (const cell of allCells(model)) {
    const k = getCellKind(cell);
    if (k && (NUMBERING_KINDS as readonly string[]).includes(k)) out[k as NumberingKind]++;
  }
  return out;
}
