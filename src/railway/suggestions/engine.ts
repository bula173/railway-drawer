/**
 * @file engine.ts
 * @brief Smart suggestions engine: what can be created next from a railway object (or a point of a
 *        track), shared by the hover bar (ui/smart-suggestions-bar.ts) and the AI tools
 *        `suggest_next_objects` / `apply_suggestion`. A suggestion id names its rule and target
 *        (`next-signal:cell=12`, `track-balise-group:track=T1@1.25`), so applying an id computes the
 *        suggestion again on the current drawing. Lazy chunk (with the bar). docs/architecture/suggestions.md
 */
import type { Cell, Graph, GraphDataModel } from '@maxgraph/core';
import { fetchPublicText } from '../../core/public-text';
import { readAttr } from '../object-data';
import { centerOf, upNormal } from '../geometry';
import type { Pt } from '../geometry';
import { kmScaleOf } from '../km';
import { readRuleSettings } from '../rule-settings';
import { Symbols } from '../schematic';
import type { TopoLocation } from '../topology';
import { buildTopology, locate } from '../topology';
import type { RailObject } from '../validation';
import { collectObjects } from '../validation';
import type { CreatedItem, Ctx, Direction, Ghost, SuggestionIcon, SuggestionLibraries } from './context';
import { NO_LIBRARIES, add, directionOf, locateSpots, pointAtKm } from './context';
import { SUGGESTION_RULES } from './rules';

export type { CreatedItem, Ghost, SuggestionIcon, SuggestionLibraries } from './context';
export { NO_LIBRARIES } from './context';
export { SUGGESTION_RULES } from './rules';

/** What the suggestions are for: a cell (and the hovered point, for tracks) or a km of a track. */
export type SuggestionTarget = { cellId: string; point?: Pt } | { trackId: string; km: number; side?: 'above' | 'below' };

export interface Suggestion {
  /** `<rule>:<target>`, stable for the same drawing (apply_suggestion). */
  id: string;
  rule: string;
  label: string;
  title: string;
  icon: SuggestionIcon;
  creates: CreatedItem[];
  ghosts: Ghost[];
  opensDialog: boolean;
  /** One undoable edit (or a dialog); returns the cells it selected. */
  apply(graph: Graph): Cell[];
}

export interface SuggestionSet {
  subject: { kind: string; id: string; cellId: string };
  /** Track targets: the track and km the objects go to. */
  at?: { trackId: string; km: number | null };
  direction: Direction;
  suggestions: Suggestion[];
}

/** The railway object a cell belongs to (the cell or the nearest ancestor with a kind). */
export function railwaySubjectCell(cell: Cell | null): Cell | null {
  for (let c: Cell | null = cell; c; c = c.getParent()) if (readAttr(c, 'rdKind')) return c;
  return null;
}

function targetKey(t: SuggestionTarget): string {
  if ('trackId' in t) return `track=${t.trackId}@${Math.round(t.km * 1e6) / 1e6}${t.side === 'above' ? '/above' : ''}`;
  return t.point ? `cell=${t.cellId}@${Math.round(t.point.x)},${Math.round(t.point.y)}` : `cell=${t.cellId}`;
}

/** Parses a suggestion id back into its rule and target (null: malformed). */
export function parseSuggestionId(id: string): { rule: string; target: SuggestionTarget } | null {
  const m = /^([a-z-]+):(cell|track)=([^@]+)(?:@(.+))?$/.exec(id.trim());
  if (!m) return null;
  const [, rule, type, ref, at] = m;
  if (type === 'track') {
    const [kmText, side] = (at ?? '').split('/');
    const km = Number(kmText);
    if (at === undefined || !kmText || !Number.isFinite(km)) return null;
    return { rule, target: side === 'above' ? { trackId: ref, km, side: 'above' } : { trackId: ref, km } };
  }
  if (at === undefined) return { rule, target: { cellId: ref } };
  const [x, y] = at.split(',').map(Number);
  return Number.isFinite(x) && Number.isFinite(y) ? { rule, target: { cellId: ref, point: { x, y } } } : null;
}

const TRACK_KINDS = new Set(['track', 'trackSection']);

function findSubject(objects: RailObject[], model: GraphDataModel, cellId: string): RailObject | null {
  const cell = model.getCell(cellId);
  if (cell) {
    const top = railwaySubjectCell(cell);
    const hit = objects.find((o) => o.cell === top);
    if (hit) return hit;
  }
  // a railway ID (AI): signals first, then any kind
  const want = cellId.trim().toUpperCase();
  return objects.find((o) => o.id.toUpperCase() === want && o.kind.id !== 'route') ?? null;
}

/** The suggestions for `target` on the current drawing (null: no railway object there). */
export function suggestFor(model: GraphDataModel, target: SuggestionTarget, libs: SuggestionLibraries = NO_LIBRARIES): SuggestionSet | null {
  const objects = collectObjects(model);
  const topo = buildTopology(objects);
  let subject: RailObject | null;
  let point: Pt | null;
  let at: SuggestionSet['at'];
  if ('trackId' in target) {
    const want = target.trackId.trim().toUpperCase();
    subject = objects.find((o) => TRACK_KINDS.has(o.kind.id) && o.id.toUpperCase() === want) ?? null;
    const scale = subject ? kmScaleOf(subject) : null;
    if (!subject || !scale) return null;
    point = pointAtKm(scale, target.km);
    // the side picks the direction like the pointer does: 2 units above / below the line
    const p0 = pointAtKm(scale, target.km - 1e-6 * Math.sign(scale.kmEnd - scale.kmStart || 1));
    const dx = point.x - p0.x;
    const dy = point.y - p0.y;
    const len = Math.hypot(dx, dy);
    const up = upNormal(len > 0 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 });
    point = add(point, up, target.side === 'above' ? 2 : -2);
    at = { trackId: subject.id, km: target.km };
  } else {
    subject = findSubject(objects, model, target.cellId);
    if (!subject) return null;
    point = target.point ?? centerOf(subject.cell);
  }
  if (!point || subject.kind.id === 'route') return null;
  const isTrack = TRACK_KINDS.has(subject.kind.id);
  const located = locateSpots(topo, objects);
  let loc: TopoLocation | null = isTrack ? locate(topo, point, subject.id, 40) : located.get(subject) ?? null;
  if (isTrack && loc && !('trackId' in target) && target.point) {
    // a hovered track: the pieces of that very line only
    const own = topo.pieces.filter((p) => p.linkCellId === subject!.cellId || p.trackId.toUpperCase() === subject!.id.toUpperCase());
    if (own.length > 0 && !own.some((p) => p.id === loc!.piece)) loc = null;
  }
  if (subject.kind.id === 'points' && !loc) loc = null;
  let direction: Direction = directionOf(subject);
  if (isTrack && loc) {
    // the side of the pointer: below a left-to-right track = nominal (where snap puts nominal signals)
    direction = point.y < loc.point.y - 0.5 ? 'reverse' : 'nominal';
    if (Math.abs(topo.pieces[loc.piece].line[0].x - topo.pieces[loc.piece].line[topo.pieces[loc.piece].line.length - 1].x) < 1) {
      direction = point.x > loc.point.x + 0.5 ? 'reverse' : 'nominal';
    }
  }
  if (isTrack && loc && !at) {
    const scale = kmScaleOf(subject);
    at = { trackId: topo.pieces[loc.piece].trackId || subject.id, km: null };
    if (scale) {
      const km = Math.round((scale.kmStart + (scale.kmEnd - scale.kmStart) * Math.max(0, Math.min(1, (loc.along) / scale.length))) * 1000) / 1000;
      at.km = topo.pieces[loc.piece].trackId.toUpperCase() === subject.id.toUpperCase() ? km : null;
    }
  }
  const ctx: Ctx = {
    model, objects, topo, located, subject, point: isTrack && loc ? point : point, loc, direction,
    symbols: new Symbols(libs.ertms), trackLayout: new Symbols(libs.trackLayout), rules: readRuleSettings(model),
  };
  const key = targetKey('trackId' in target ? target : { cellId: subject.cellId, point: isTrack ? target.point : undefined });
  const suggestions: Suggestion[] = [];
  for (const rule of SUGGESTION_RULES) {
    if (!rule.kinds.includes(subject.kind.id)) continue;
    let body;
    try {
      body = rule.build(ctx);
    } catch (error) {
      // one broken rule must not hide the others
      console.error('[suggestions] rule failed', rule.id, error);
      body = null;
    }
    if (!body) continue;
    suggestions.push({
      id: `${rule.id}:${key}`,
      rule: rule.id,
      label: typeof rule.label === 'function' ? rule.label(ctx) : rule.label,
      icon: rule.icon,
      title: body.title,
      creates: body.creates,
      ghosts: body.ghosts,
      opensDialog: !!body.opensDialog,
      apply: body.apply,
    });
  }
  return { subject: { kind: subject.kind.id, id: subject.id, cellId: subject.cellId }, at, direction, suggestions };
}

/** Applies suggestion `id` on the graph's current drawing; null when it no longer applies. */
export function applySuggestionById(graph: Graph, id: string, libs: SuggestionLibraries = NO_LIBRARIES): { suggestion: Suggestion; cells: Cell[] } | null {
  const parsed = parseSuggestionId(id);
  if (!parsed) return null;
  const set = suggestFor(graph.getDataModel(), parsed.target, libs);
  const suggestion = set?.suggestions.find((s) => s.id === id || s.rule === parsed.rule) ?? null;
  if (!suggestion) return null;
  return { suggestion, cells: suggestion.apply(graph) };
}

let libsLoading: Promise<SuggestionLibraries> | null = null;

/** The ERTMS and Track layout libraries (downloaded once; failures: fallback shapes). */
export function loadSuggestionLibraries(): Promise<SuggestionLibraries> {
  libsLoading ??= (async () => {
    const { loadErtmsLibraryEntries } = await import('../../drawio-shapes/ertms-library');
    const { parseMxLibrary } = await import('../../drawio-shapes/engine/mxlibrary');
    const base = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
    const [ertms, trackLayout] = await Promise.all([
      loadErtmsLibraryEntries().catch(() => []),
      fetchPublicText(`${base}libraries/track-layout.xml`).then(parseMxLibrary).catch(() => []),
    ]);
    return { ertms, trackLayout };
  })();
  return libsLoading;
}
