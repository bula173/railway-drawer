/**
 * @file generator.ts
 * @brief Deterministic (seeded) generator of railway drawing tasks for the drawing quality runs
 *        (docs/architecture/drawing-quality.md). Each case is the tool sequence an AI following the
 *        skills (src/ai/skills) would send: apply_railway_script with a parametric layout (line
 *        sections, stations, junctions, ETCS L1 / L2), trackside items, ETCS data, and for a subset a
 *        scenario (train run with show_etcs_state, SUBSET-026 Start of Mission, simulate_train_run,
 *        PKP renumbering). Same seed + round = same cases. Not part of the app bundle.
 */

export interface QualityCall {
  tool: string;
  input: Record<string, unknown>;
  /** Run check_layout right after this call (scenario steps: the overlay of that moment). */
  lintAfter?: boolean;
}

export interface QualityCase {
  id: string;
  family: Family;
  seed: number;
  /** Short human description of the parameters. */
  params: Record<string, unknown>;
  calls: QualityCall[];
}

export type Family =
  | 'line-single'
  | 'line-double'
  | 'station'
  | 'junction'
  | 'etcs-l2'
  | 'etcs-l1'
  | 'scen-movement'
  | 'scen-som'
  | 'scen-simulate'
  | 'pkp-numbering';

export const FAMILY_WEIGHTS: ReadonlyArray<[Family, number]> = [
  ['line-single', 14],
  ['line-double', 10],
  ['station', 16],
  ['junction', 8],
  ['etcs-l2', 14],
  ['etcs-l1', 8],
  ['scen-movement', 10],
  ['scen-som', 7],
  ['scen-simulate', 7],
  ['pkp-numbering', 6],
];

/** mulberry32 */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 1;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
  int(a: number, b: number): number {
    return Math.floor(this.range(a, b + 1));
  }
  pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.next() * list.length)];
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
}

const km3 = (n: number): number => Math.round(n * 1000) / 1000;
/**
 * Round 1 followed the skill texts as they were (draw-line-section named a level crossing key
 * "name", which the Railway Script ignores); later rounds follow the corrected texts.
 */
let round1Skills = false;
/** Rounds 1-3 give speed boards an explicit side (below); later rounds leave it to place_on_track (its crowded-side warning). */
let boardSide: { side?: 'below' } = { side: 'below' };
const km1 = (n: number): number => Math.round(n * 10) / 10;

type Obj = Record<string, unknown>;

interface Script {
  name: string;
  page?: { scale: number };
  tracks: Obj[];
  points: Obj[];
  signals: Obj[];
  axleCounters: Obj[];
  sections: Obj[];
  routes: Obj[];
  baliseGroups?: Obj[];
  levelCrossings?: Obj[];
  bufferStops?: Obj[];
  rbcs?: Obj[];
  trains?: Obj[];
}

interface Sig {
  id: string;
  track: string;
  at: number;
  direction: 'nominal' | 'reverse';
  type: string;
}

function emptyScript(name: string): Script {
  return { name, tracks: [], points: [], signals: [], axleCounters: [], sections: [], routes: [] };
}

/** Scale an AI following the skills picks (0.5 for up to ~3.5 km, 0.25 up to ~12 km). */
function scaleFor(lengthKm: number, rng: Rng): number {
  if (lengthKm <= 3.5) return 0.5;
  if (lengthKm > 10 && rng.chance(0.3)) return 0.15;
  return 0.25;
}

/** Track sections end to end on every track, cut at the axle counters of that track. */
function addSections(s: Script, prefix = 'TC'): void {
  let n = 1;
  for (const t of s.tracks) {
    const id = String(t.id);
    const a = Number(t.startKm);
    const z = Number(t.endKm);
    const acs = s.axleCounters.filter((c) => c.track === id && Number(c.at) > a + 0.01 && Number(c.at) < z - 0.01).sort((x, y) => Number(x.at) - Number(y.at));
    let from: number | string = a;
    for (const c of acs) {
      s.sections.push({ id: `${prefix}${n++}`, track: id, from, to: String(c.id) });
      from = String(c.id);
    }
    s.sections.push({ id: `${prefix}${n++}`, track: id, from, to: z });
  }
}

/** One axle counter at each signal (one per km and track). */
function addAxleCountersAtSignals(s: Script): void {
  const seen = new Set<string>();
  let n = 1;
  const sigs = [...s.signals].sort((a, b) => String(a.track).localeCompare(String(b.track)) || Number(a.at) - Number(b.at));
  for (const g of sigs) {
    const key = `${String(g.track)}@${Number(g.at).toFixed(3)}`;
    if (seen.has(key)) continue;
    // a reverse signal a few metres from a nominal one at a block boundary shares its detection point
    if ([...seen].some((k) => k.startsWith(`${String(g.track)}@`) && Math.abs(Number(k.split('@')[1]) - Number(g.at)) < 0.025)) continue;
    seen.add(key);
    s.axleCounters.push({ id: `AC${n++}`, track: g.track, at: g.at });
  }
}

/** Topology helpers for route generation: tracks with the points on them. */
interface Pts {
  id: string;
  track: string;
  at: number;
  to: string;
}

/**
 * Routes from every signal to the next signal(s) of the same direction reachable without passing
 * another signal of that direction: along the track, and through facing points onto the diverging
 * track (via reverse). Only the facing diverging case gets a `via`.
 */
function addRoutes(s: Script, sigs: Sig[], maxPerSignal = 3): void {
  const pts: Pts[] = s.points.map((p) => ({ id: String(p.id), track: String(p.track), at: Number(p.at), to: String(p.to) }));
  const trackRange = new Map(s.tracks.map((t) => [String(t.id), [Number(t.startKm), Number(t.endKm)] as [number, number]]));
  let n = 1;
  const seen = new Set<string>();
  for (const g of sigs) {
    const dir = g.direction === 'nominal' ? 1 : -1;
    // walk: [track, from km, via]
    const found: Array<{ to: Sig; via: Record<string, string> }> = [];
    const walk = (track: string, fromKm: number, via: Record<string, string>, depth: number): void => {
      if (depth > 3 || found.length >= maxPerSignal) return;
      const ahead = sigs
        .filter((x) => x.track === track && x.direction === g.direction && x !== g && (x.at - fromKm) * dir > 0.005)
        .sort((a, b) => (a.at - b.at) * dir)[0];
      const limit = ahead ? ahead.at : dir > 0 ? (trackRange.get(track)?.[1] ?? fromKm) : (trackRange.get(track)?.[0] ?? fromKm);
      // facing points between here and the next signal (diverge onto p.to)
      const facing = pts.filter((p) => p.track === track && (p.at - fromKm) * dir > 0 && (limit - p.at) * dir > 0).sort((a, b) => (a.at - b.at) * dir);
      for (const p of facing) {
        const range = trackRange.get(p.to);
        if (!range) continue;
        // only onto a track with signals of this direction (a crossover to the other line of a double track is a wrong-road move)
        if (!sigs.some((x) => x.track === p.to && x.direction === g.direction)) continue;
        // the diverging track continues in the travel direction from its nearer end
        const entry = Math.abs(range[0] - p.at) <= Math.abs(range[1] - p.at) ? range[0] : range[1];
        if ((dir > 0 && entry !== range[0]) || (dir < 0 && entry !== range[1])) continue;
        walk(p.to, entry - dir * 0.001, { ...via, [p.id]: 'reverse' }, depth + 1);
      }
      if (ahead) found.push({ to: ahead, via });
      else {
        // trailing points at the end of a diverging track lead back to the track they are on
        const back = pts.find((p) => p.to === track && Math.abs(p.at - limit) < 0.6 && p.track !== track);
        const range = trackRange.get(track);
        if (back && range) {
          const end = dir > 0 ? range[1] : range[0];
          const otherPoint = pts.find((p) => p.to === track && p.track !== track && Math.abs(p.at - end) < 0.5 && (p.at - fromKm) * dir > 0);
          if (otherPoint) walk(otherPoint.track, otherPoint.at, via, depth + 1);
        }
      }
    };
    walk(g.track, g.at, {}, 0);
    for (const f of found) {
      const key = `${g.id}>${f.to.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const r: Obj = { id: `R${n++}`, from: g.id, to: f.to.id };
      if (Object.keys(f.via).length > 0) r.via = f.via;
      s.routes.push(r);
    }
  }
}

function pushSignals(s: Script, sigs: Sig[]): void {
  for (const g of sigs) s.signals.push({ id: g.id, track: g.track, at: g.at, direction: g.direction, type: g.type });
}

/** km posts at round km (an AI places them at every km or every 0.5 km), optionally clear of signals. */
function kmPosts(s: Script, track: string, a: number, z: number, rng: Rng, step = 1): Obj[] {
  const out: Obj[] = [];
  const avoid = rng.chance(0.6);
  for (let k = Math.ceil(a / step) * step; k <= z - 0.05; k += step) {
    let at = km3(k);
    if (at <= a + 0.05) continue;
    if (avoid && s.signals.some((g) => g.track === track && Math.abs(Number(g.at) - at) < 0.08)) at = km3(at + 0.15);
    if (at >= z - 0.02) continue;
    out.push({ id: `KM${String(k).replace('.', '_')}`, type: 'kmPost', track, at });
    if (out.length >= 14) break;
  }
  return out;
}

function placeCall(items: Obj[]): QualityCall | null {
  return items.length > 0 ? { tool: 'place_on_track', input: { items } } : null;
}

// ------------------------------------------------------------------ line sections

interface LineOpts {
  double: boolean;
  /** Signals as marker boards (ETCS L2). */
  markerBoards?: boolean;
}

function buildLine(rng: Rng, o: LineOpts): { script: Script; sigs: Sig[]; params: Obj; start: number; end: number; trackside: Obj[] } {
  const start = km1(rng.range(0, 60));
  const dense = rng.chance(0.12);
  const length = km1(dense ? rng.range(2, 4) : rng.range(2, 12));
  const end = km3(start + length);
  const scale = scaleFor(length, rng);
  const s = emptyScript(o.double ? 'Double track line' : 'Single track line');
  s.page = { scale };
  const speed = rng.pick([80, 100, 120, 140, 160]);
  const gradient = rng.chance(0.4) ? `${start.toFixed(3)}:+${rng.int(1, 8)}; ${km3(start + length / 2).toFixed(3)}:-${rng.int(1, 8)}` : undefined;
  s.tracks.push({ id: 'T1', name: 'tor 1', startKm: start, endKm: end, lane: 0, speedLimit: speed, ...(gradient ? { gradient } : {}) });
  if (o.double) s.tracks.push({ id: 'T2', name: 'tor 2', startKm: start, endKm: end, lane: 1, speedLimit: speed });
  const block = dense ? rng.range(0.3, 0.6) : rng.range(1.0, 2.0);
  const type = o.markerBoards ? 'markerBoard' : 'main';
  const prefix = o.markerBoards ? 'MB' : 'S';
  const sigs: Sig[] = [];
  const loops: Array<{ a: number; z: number; track: string; above: boolean }> = [];
  const nLoops = !o.double && length >= 4 && rng.chance(0.5) ? rng.int(1, length >= 8 ? 2 : 1) : 0;
  // passing loops: a siding between two points on T1
  for (let i = 0; i < nLoops; i++) {
    const len = rng.range(0.6, 1.2);
    const centre = start + (length * (i + 1)) / (nLoops + 1);
    const a = km3(centre - len / 2);
    const z = km3(centre + len / 2);
    loops.push({ a, z, track: `T${i + 2}`, above: rng.chance(0.4) });
  }
  const inLoop = (k: number): boolean => loops.some((l) => k > l.a - 0.55 && k < l.z + 0.55);
  let n = 1;
  for (let k = start + rng.range(0.25, 0.5); k < end - 0.25; k += block) {
    const at = km3(k);
    if (inLoop(at)) continue;
    sigs.push({ id: `${prefix}${n}`, track: 'T1', at, direction: 'nominal', type });
    n += 2;
  }
  let m = 2;
  const revTrack = o.double ? 'T2' : 'T1';
  const revOffset = o.double ? 0 : rng.pick([0, 0.01, 0.02]);
  for (let k = end - rng.range(0.25, 0.5); k > start + 0.25; k -= block) {
    const at = km3(k + revOffset);
    if (inLoop(at) || at >= end - 0.1) continue;
    sigs.push({ id: `${prefix}${m}`, track: revTrack, at, direction: 'reverse', type });
    m += 2;
  }
  for (const [i, l] of loops.entries()) {
    const T = l.track;
    s.tracks.push({ id: T, name: `tor ${i + 2}`, startKm: l.a, endKm: l.z, kind: 'siding', ...(l.above ? { lane: -1 } : {}) });
    const w = 1 + i * 2;
    s.points.push({ id: `W${w}`, track: 'T1', at: l.a, to: T, hand: l.above ? 'left' : 'right' });
    s.points.push({ id: `W${w + 1}`, track: 'T1', at: l.z, to: T, hand: l.above ? 'right' : 'left' });
    const L = String.fromCharCode(65 + i * 2);
    sigs.push({ id: `${L}N`, track: 'T1', at: km3(l.a - 0.4), direction: 'nominal', type });
    sigs.push({ id: `N${i * 2 + 1}`, track: 'T1', at: km3(l.z - 0.3), direction: 'nominal', type });
    sigs.push({ id: `N${i * 2 + 2}`, track: T, at: km3(l.z - 0.3), direction: 'nominal', type });
    sigs.push({ id: `${L}R`, track: 'T1', at: km3(l.z + 0.4), direction: 'reverse', type });
    sigs.push({ id: `M${i * 2 + 1}`, track: 'T1', at: km3(l.a + 0.3), direction: 'reverse', type });
    sigs.push({ id: `M${i * 2 + 2}`, track: T, at: km3(l.a + 0.3), direction: 'reverse', type });
  }
  if (o.double && rng.chance(0.4)) {
    // a crossover in the middle (W on T1 to T2 and back)
    const x = km3(start + length * rng.range(0.3, 0.7));
    const gap = rng.range(0.15, 0.2);
    if (!sigs.some((g) => Math.abs(g.at - x) < 0.3 || Math.abs(g.at - x - gap) < 0.3)) {
      s.points.push({ id: 'W11', track: 'T1', at: x, to: 'T2' });
      s.points.push({ id: 'W12', track: 'T2', at: km3(x + gap), to: 'T1' });
    }
  }
  sigs.sort((a, b) => a.track.localeCompare(b.track) || a.at - b.at);
  pushSignals(s, sigs);
  addAxleCountersAtSignals(s);
  addSections(s);
  addRoutes(s, sigs);
  if (rng.chance(0.3)) {
    s.levelCrossings = [];
    const lcAt = km3(start + length * rng.range(0.2, 0.8));
    if (!sigs.some((g) => Math.abs(g.at - lcAt) < 0.1)) s.levelCrossings.push({ id: 'LC1', track: 'T1', at: lcAt, ...(round1Skills ? { name: 'Przejazd 1' } : {}), protection: rng.pick(['fullBarriers', 'halfBarriers', 'lights']) });
  }
  const trackside: Obj[] = [];
  if (rng.chance(0.8)) trackside.push(...kmPosts(s, 'T1', start, end, rng, length > 6 ? 2 : 1));
  if (rng.chance(0.5)) trackside.push({ id: 'V1', type: 'speedBoard', track: 'T1', at: km3(start + 0.15), label: String(speed), ...boardSide });
  return { script: s, sigs, params: { length, scale, block: km3(block), loops: nLoops, double: o.double, dense }, start, end, trackside };
}

// ------------------------------------------------------------------ station

function buildStation(rng: Rng): { script: Script; sigs: Sig[]; params: Obj; trackside: Obj[] } {
  const nTracks = rng.int(2, 6);
  const A = km1(rng.range(5, 80));
  const stationLen = rng.range(1.0, 2.2);
  const approach = rng.range(0.6, 1.0);
  const t0 = km3(A - approach);
  const throat = 0.3;
  // lanes: main track 0, side tracks alternate below (1, 2) and above (-1, -2)
  const lanes: number[] = [];
  for (let i = 1; lanes.length < nTracks - 1; i++) {
    lanes.push(i);
    if (lanes.length < nTracks - 1 && (i === 1 ? rng.chance(0.6) : lanes.includes(-(i - 1)))) lanes.push(-i);
  }
  const depth = Math.max(...lanes.map((l) => Math.abs(l)), 0);
  const B = km3(A + stationLen + 2 * depth * throat);
  const t1 = km3(B + approach);
  const s = emptyScript(`Stacja ${nTracks}-torowa`);
  s.page = { scale: 0.5 };
  s.tracks.push({ id: 'T1', name: 'tor 1', startKm: t0, endKm: t1, lane: 0, speedLimit: rng.pick([80, 100, 120]) });
  const trackOfLane = new Map<number, string>([[0, 'T1']]);
  const lanesSorted = [...lanes].sort((a, b) => Math.abs(a) - Math.abs(b) || b - a);
  let tn = 2;
  for (const l of lanesSorted) trackOfLane.set(l, `T${tn++}`);
  // the above side throat sits a little further in so the two legs from T1 do not start at one km
  const sideShift = (l: number): number => (l < 0 ? 0.12 : 0);
  const leftPointsKm = (l: number): number => km3(A + (Math.abs(l) - 1) * throat + sideShift(l));
  const rightPointsKm = (l: number): number => km3(B - (Math.abs(l) - 1) * throat - sideShift(l));
  let w = 1;
  const sigs: Sig[] = [];
  for (const l of lanesSorted) {
    const T = trackOfLane.get(l)!;
    const inner = trackOfLane.get(l - Math.sign(l))!;
    const a = leftPointsKm(l);
    const z = rightPointsKm(l);
    s.tracks.push({ id: T, name: `tor ${T.slice(1)}`, startKm: km3(a + 0.2), endKm: km3(z - 0.2), lane: l });
    s.points.push({ id: `W${w++}`, track: inner, at: a, to: T });
    s.points.push({ id: `W${w++}`, track: inner, at: z, to: T });
  }
  // signals: entry A / B on T1, exits per track and direction
  sigs.push({ id: 'A', track: 'T1', at: km3(A - 0.3), direction: 'nominal', type: 'main' });
  sigs.push({ id: 'B', track: 'T1', at: km3(B + 0.3), direction: 'reverse', type: 'main' });
  for (const [l, T] of trackOfLane) {
    const outer = trackOfLane.get(l + (l === 0 ? 1 : Math.sign(l)));
    const outerAbove = l === 0 ? trackOfLane.get(-1) : undefined;
    const tr = s.tracks.find((t) => t.id === T)!;
    // nominal exit: before the first points on this track on the right, else before the track end
    const rightPts = s.points.filter((p) => p.track === T && Number(p.at) > (Number(tr.startKm) + Number(tr.endKm)) / 2).map((p) => Number(p.at));
    const leftPts = s.points.filter((p) => p.track === T && Number(p.at) < (Number(tr.startKm) + Number(tr.endKm)) / 2).map((p) => Number(p.at));
    const nomAt = rightPts.length ? Math.min(...rightPts) - 0.1 : Number(tr.endKm) - 0.1;
    const revAt = leftPts.length ? Math.max(...leftPts) + 0.1 : Number(tr.startKm) + 0.1;
    void outer;
    void outerAbove;
    const num = Number(T.slice(1));
    sigs.push({ id: `N${num}`, track: T, at: km3(nomAt), direction: 'nominal', type: 'main' });
    sigs.push({ id: `M${num}`, track: T, at: km3(revAt), direction: 'reverse', type: 'main' });
  }
  // line signals beyond the station (the routes from the exits end there)
  sigs.push({ id: 'S1', track: 'T1', at: km3(t1 - 0.15), direction: 'nominal', type: 'main' });
  sigs.push({ id: 'S2', track: 'T1', at: km3(t0 + 0.15), direction: 'reverse', type: 'main' });
  // a dead-end siding with a buffer stop
  const siding = rng.chance(0.4);
  if (siding) {
    const outerLane = lanesSorted.length ? lanesSorted[lanesSorted.length - 1] : 0;
    const from = trackOfLane.get(outerLane)!;
    const tr = s.tracks.find((t) => t.id === from)!;
    const at = km3(Number(tr.startKm) + rng.range(0.25, 0.4));
    const lane = outerLane + (outerLane < 0 ? -1 : 1);
    const T = `T${tn++}`;
    s.tracks.push({ id: T, name: 'tor żeberkowy', startKm: km3(at + 0.2), endKm: km3(at + rng.range(0.45, 0.7)), lane, kind: 'siding' });
    s.points.push({ id: `W${w++}`, track: from, at, to: T });
    s.bufferStops = [{ id: 'BS1', track: T, at: s.tracks[s.tracks.length - 1].endKm }];
    // keep the reverse exit of that track clear of the siding points
    const rev = sigs.find((g) => g.track === from && g.direction === 'reverse');
    if (rev && rev.at < at + 0.1) rev.at = km3(at + 0.1);
  }
  sigs.sort((a, b) => a.track.localeCompare(b.track) || a.at - b.at);
  pushSignals(s, sigs);
  addAxleCountersAtSignals(s);
  addSections(s);
  addRoutes(s, sigs);
  const trackside: Obj[] = [];
  const pa = km3(A + depth * throat + 0.15 + stationLen * 0.2);
  const pz = km3(pa + Math.min(0.35, stationLen * 0.4));
  let p = 1;
  for (const [l, T] of trackOfLane) {
    if (!rng.chance(0.7)) continue;
    trackside.push({ id: `P${p++}`, type: 'platform', track: T, from: pa, to: pz, label: `Peron ${p - 1}`, ...(l < 0 || (l === 0 && rng.chance(0.3)) ? { side: 'above' } : {}) });
  }
  if (rng.chance(0.7)) trackside.push(...kmPosts(s, 'T1', t0, t1, rng, 0.5));
  return { script: s, sigs, params: { tracks: nTracks, lanes, length: km3(t1 - t0), siding }, trackside };
}

// ------------------------------------------------------------------ junction

function buildJunction(rng: Rng): { script: Script; sigs: Sig[]; params: Obj; trackside: Obj[] } {
  const start = km1(rng.range(0, 40));
  const length = rng.range(3, 6);
  const end = km3(start + length);
  const J = km3(start + length * rng.range(0.3, 0.5));
  const above = rng.chance(0.5);
  const branchLen = rng.range(1.2, length * 0.55);
  const s = emptyScript('Junction');
  s.page = { scale: length > 3.5 ? 0.25 : 0.5 };
  s.tracks.push({ id: 'T1', name: 'main line', startKm: start, endKm: end, lane: 0, speedLimit: 120 });
  s.tracks.push({ id: 'T2', name: 'branch', startKm: km3(J + 0.25), endKm: km3(J + branchLen), lane: above ? -1 : 1, speedLimit: 80 });
  s.points.push({ id: 'W1', track: 'T1', at: J, to: 'T2' });
  const sigs: Sig[] = [
    { id: 'S1', track: 'T1', at: km3(start + 0.3), direction: 'nominal', type: 'main' },
    { id: 'S3', track: 'T1', at: km3(J - 0.3), direction: 'nominal', type: 'main' },
    { id: 'S5', track: 'T1', at: km3(end - 0.3), direction: 'nominal', type: 'main' },
    { id: 'S7', track: 'T2', at: km3(J + branchLen - 0.2), direction: 'nominal', type: 'main' },
    { id: 'S2', track: 'T1', at: km3(start + 0.2), direction: 'reverse', type: 'main' },
    { id: 'S4', track: 'T1', at: km3(J + 0.35), direction: 'reverse', type: 'main' },
    { id: 'S6', track: 'T2', at: km3(J + 0.45), direction: 'reverse', type: 'main' },
    { id: 'S8', track: 'T1', at: km3(end - 0.2), direction: 'reverse', type: 'main' },
  ];
  // a second junction further on (double junction) for a subset
  if (rng.chance(0.35) && length > 4) {
    const J2 = km3(J + rng.range(1.0, 1.6));
    if (J2 < end - 0.8) {
      const lane = above ? 1 : -1;
      s.tracks.push({ id: 'T3', name: 'branch 2', startKm: km3(J2 + 0.25), endKm: km3(Math.min(end - 0.1, J2 + 1.2)), lane });
      s.points.push({ id: 'W2', track: 'T1', at: J2, to: 'T3' });
      sigs.push({ id: 'S9', track: 'T3', at: km3(Math.min(end - 0.1, J2 + 1.2) - 0.2), direction: 'nominal', type: 'main' });
      sigs.push({ id: 'S10', track: 'T3', at: km3(J2 + 0.45), direction: 'reverse', type: 'main' });
      const s5 = sigs.find((g) => g.id === 'S3')!;
      void s5;
    }
  }
  sigs.sort((a, b) => a.track.localeCompare(b.track) || a.at - b.at);
  pushSignals(s, sigs);
  addAxleCountersAtSignals(s);
  addSections(s);
  addRoutes(s, sigs);
  const trackside = rng.chance(0.6) ? kmPosts(s, 'T1', start, end, rng, 1) : [];
  return { script: s, sigs, params: { length: km3(length), above, branches: s.tracks.length - 1 }, trackside };
}

// ------------------------------------------------------------------ ETCS

interface EtcsLine {
  script: Script;
  sigs: Sig[];
  params: Obj;
  start: number;
  end: number;
  trackside: Obj[];
  /** Routes of the nominal direction in travel order. */
  chain: string[];
}

function buildEtcs(rng: Rng, level: '1' | '2'): EtcsLine {
  const double = rng.chance(0.3);
  const start = km1(rng.range(0, 60));
  const length = km1(rng.range(4, 12));
  const end = km3(start + length);
  const scale = length > 10 && rng.chance(0.3) ? 0.15 : 0.25;
  const s = emptyScript(level === '2' ? 'ETCS L2 line' : 'ETCS L1 line');
  s.page = { scale };
  const speed = rng.pick([120, 140, 160, 200]);
  s.tracks.push({ id: 'T1', startKm: start, endKm: end, lane: 0, speedLimit: speed, gradient: `${start.toFixed(3)}:+${rng.int(1, 6)}; ${km3(start + length / 2).toFixed(3)}:-${rng.int(1, 6)}` });
  if (double) s.tracks.push({ id: 'T2', startKm: start, endKm: end, lane: 1, speedLimit: speed });
  const block = rng.chance(0.1) ? rng.range(0.8, 1.2) : rng.range(1.5, 3);
  const type = level === '2' ? 'markerBoard' : 'main';
  const prefix = level === '2' ? 'MB' : 'S';
  const sigs: Sig[] = [];
  let n = 1;
  for (let k = start + rng.range(0.6, 1.2); k < end - 0.4; k += block) {
    sigs.push({ id: `${prefix}${n}`, track: 'T1', at: km3(k), direction: 'nominal', type });
    n += 2;
  }
  if (double) {
    let m = 2;
    for (let k = end - rng.range(0.6, 1.2); k > start + 0.4; k -= block) {
      sigs.push({ id: `${prefix}${m}`, track: 'T2', at: km3(k), direction: 'reverse', type });
      m += 2;
    }
  }
  pushSignals(s, sigs);
  s.axleCounters.push({ id: 'AC0', track: 'T1', at: km3(start + 0.2) });
  addAxleCountersAtSignals(s);
  // renumber the generated AC ids after AC0
  s.axleCounters.forEach((c, i) => (c.id = `AC${i}`));
  addSections(s, 'TS');
  addRoutes(s, sigs);
  // balise groups in rear of each signal
  s.baliseGroups = [];
  // L2: 100 to 300 m in rear of the marker board (skill etcs-l2-section); L1: at the signal (0 to 50 m)
  const bgRear = (): number => (level === '1' ? rng.range(0.01, 0.045) : rng.chance(0.08) ? rng.range(0.06, 0.1) : rng.range(0.15, 0.3));
  let b = 1;
  for (const g of sigs) {
    const rear = bgRear();
    const at = km3(g.direction === 'nominal' ? g.at - rear : g.at + rear);
    if (at <= start + 0.05 || at >= end - 0.05) continue;
    s.baliseGroups.push({ id: `BG${b}`, track: g.track, at, direction: g.direction, nidC: 353, nidBg: 100 + b, balises: 2 });
    b++;
  }
  const firstNom = sigs.filter((g) => g.direction === 'nominal').sort((a, c) => a.at - c.at);
  const trainAt = km3(start + rng.range(0.25, Math.max(0.3, (firstNom[0]?.at ?? start + 1) - start - 0.15)));
  if (level === '2') s.rbcs = [{ id: 'RBC1', nidC: 353, nidRbc: rng.int(1, 30) }];
  s.trains = [{ id: 'TR1', track: 'T1', at: trainAt, direction: 'nominal', etcsLevel: level, ...(level === '2' ? { rbc: 'RBC1' } : {}), length: rng.pick([100, 200, 400]), maxSpeed: speed }];
  const chain: string[] = [];
  let cur = firstNom[0];
  while (cur) {
    const r = s.routes.find((x) => x.from === cur!.id);
    if (!r) break;
    chain.push(String(r.id));
    cur = sigs.find((g) => g.id === r.to);
    if (chain.length > 8) break;
  }
  const trackside: Obj[] = [];
  if (rng.chance(0.8)) trackside.push(...kmPosts(s, 'T1', start, end, rng, length > 7 ? 2 : 1));
  if (rng.chance(0.7)) {
    trackside.push({ id: `V${speed}`, type: 'speedBoard', track: 'T1', at: km3(start + 0.1), label: String(speed), ...boardSide });
    const restr = sigs[1];
    if (restr) trackside.push({ id: 'V_R', type: 'speedBoard', track: 'T1', at: km3(restr.at + 0.05), label: String(speed - 40), ...boardSide });
  }
  return { script: s, sigs, params: { level, length, scale, double, block: km3(block), boards: sigs.length }, start, end, trackside, chain };
}

const IXL = (gap: number): QualityCall => ({
  tool: 'add_shapes',
  input: {
    shapes: [{ key: 'ixl', shape: 'Rectangle', label: 'Interlocking', width: 90, height: 26, place: { rightOf: 'RBC1', gap } }],
    edges: [
      { from: 'RBC1', to: 'ixl', preset: 'bidirectional', label: 'RBC–IXL' },
      round1Skills ? { from: 'RBC1', to: 'TR1', preset: 'straight', style: 'dashed=1;endArrow=none;' } : { from: 'RBC1', to: 'TR1', preset: 'radio' },
    ],
  },
});

const U = (body: string): string => `@startuml\nparticipant "TR1 (OBU)" as T\nparticipant RBC1 as R\nparticipant Interlocking as I\n${body}\n@enduml`;

function etcsCalls(e: EtcsLine, rng: Rng): QualityCall[] {
  const calls: QualityCall[] = [{ tool: 'apply_railway_script', input: { data: e.script } }, { tool: 'recompute_balise_data', input: { create: [5, 21, 27], apply: true } }];
  const pc = placeCall(e.trackside);
  if (pc) calls.push(pc);
  if (e.script.rbcs) calls.push(IXL(rng.pick([120, 200, 200, 300])));
  return calls;
}

function routeExit(script: Script, id: string): string {
  return String(script.routes.find((r) => r.id === id)?.to ?? '');
}

function sigKm(script: Script, id: string): number {
  return Number(script.signals.find((g) => g.id === id)?.at ?? 0);
}

function sectionAt(script: Script, track: string, km: number): string | null {
  // sections are TS/TC lists with from / to as km or AC ids
  const acKm = (v: unknown): number => (typeof v === 'number' ? v : Number(script.axleCounters.find((c) => c.id === v)?.at ?? NaN));
  const s = script.sections.find((x) => x.track === track && acKm(x.from) <= km && km <= acKm(x.to));
  return s ? String(s.id) : null;
}

function movementCalls(e: EtcsLine, rng: Rng): QualityCall[] {
  const calls = etcsCalls(e, rng);
  const name = 'Train run L2';
  calls.push({ tool: 'create_scenario', input: { name, description: 'TR1 runs under RBC1' } });
  const chain = e.chain.slice(0, rng.int(2, 4));
  let prevSection: string | null = null;
  const trainAt = Number(e.script.trains![0].at);
  const positions: number[] = [];
  // approach the first board, then a point in each route
  const firstBoard = sigKm(e.script, String(e.script.routes.find((r) => r.id === chain[0])?.from ?? ''));
  positions.push(km3(Math.max(trainAt, firstBoard - 0.05)));
  for (const r of chain) {
    const exit = sigKm(e.script, routeExit(e.script, r));
    const entry = sigKm(e.script, String(e.script.routes.find((x) => x.id === r)?.from ?? ''));
    positions.push(km3(entry + (exit - entry) * rng.range(0.3, 0.7)));
  }
  positions.forEach((at, i) => {
    const route = chain[Math.min(i, chain.length - 1)];
    if (route && (i === 0 || i < chain.length)) calls.push({ tool: 'routes', input: { action: 'set', id: chain[Math.min(i, chain.length - 1)] } });
    const sec = sectionAt(e.script, 'T1', at);
    const items: Obj[] = [{ id: 'TR1', at }];
    if (sec) items.push({ id: sec, state: 'occupied' });
    if (prevSection && prevSection !== sec) items.push({ id: prevSection, state: 'free' });
    prevSection = sec;
    calls.push({ tool: 'set_states', input: { items } });
    const routesMa = chain.slice(Math.min(i, chain.length - 1), Math.min(i, chain.length - 1) + 1);
    calls.push({ tool: 'show_etcs_state', input: { train: 'TR1', routes: routesMa, mode: 'FS', level: '2', speedKmh: rng.int(60, 160), ...(rng.chance(0.6) ? { message: `MA to ${routeExit(e.script, routesMa[0])} (M3)` } : {}) }, lintAfter: true });
    calls.push({ tool: 'add_scenario_step', input: { scenario: name, name: `${i + 1} Step`, uml: U('R -> T: M3 MA\nT -> R: M136 position report'), text: `TR1 at km ${at}.\n\n**Expected:** MA shown.` } });
  });
  return calls;
}

function somCalls(e: EtcsLine, rng: Rng): QualityCall[] {
  const calls = etcsCalls(e, rng);
  const SOM = 'Start of Mission L2';
  const trainAt = Number(e.script.trains![0].at);
  const sec = sectionAt(e.script, 'T1', trainAt);
  calls.push({ tool: 'create_scenario', input: { name: SOM, description: 'SUBSET-026 Start of Mission, position unknown' } });
  calls.push({ tool: 'set_states', input: { items: [{ id: 'TR1', at: trainAt }, ...(sec ? [{ id: sec, state: 'occupied' }] : [])] } });
  calls.push({ tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SB', level: '2', confidence: false, message: 'Driver ID and Level 2 entered; position invalid' }, lintAfter: true });
  calls.push({ tool: 'add_scenario_step', input: { scenario: SOM, name: '1 Desk open (SB)', uml: U('T -> T: desk opened'), text: '**Expected:** no MA.' } });
  calls.push({ tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SB', level: '2', confidence: false, message: 'SoM position report: position unknown' }, lintAfter: true });
  calls.push({ tool: 'add_scenario_step', input: { scenario: SOM, name: '2 Session', uml: U('T -> R: M155\nR -> T: M32\nT -> R: M159\nT -> R: M157'), text: '**Expected:** session established.' } });
  const srAt = km3(trainAt + 0.1);
  calls.push({ tool: 'set_states', input: { items: [{ id: 'TR1', at: srAt }] } });
  calls.push({ tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SR', level: '2', confidence: false, speedKmh: 30, permittedKmh: 40, message: 'SR authorised (M2)' }, lintAfter: true });
  calls.push({ tool: 'add_scenario_step', input: { scenario: SOM, name: '3 Start: SR', uml: U('T -> R: M132\nR -> T: M2'), text: '**Expected:** mode SR.' } });
  const route = e.chain[rng.int(0, Math.min(1, e.chain.length - 1))];
  if (route) {
    const entry = sigKm(e.script, String(e.script.routes.find((r) => r.id === route)?.from ?? ''));
    calls.push({ tool: 'routes', input: { action: 'set', id: route } });
    calls.push({ tool: 'set_states', input: { items: [{ id: 'TR1', at: km3(Math.max(srAt + 0.05, entry - 0.05)) }] } });
    calls.push({ tool: 'show_etcs_state', input: { train: 'TR1', routes: [route], mode: 'FS', level: '2', speedKmh: 40, message: `MA to ${routeExit(e.script, route)} (M3)` }, lintAfter: true });
    calls.push({ tool: 'add_scenario_step', input: { scenario: SOM, name: '4 BG passed: FS', uml: U('T -> R: M136\nR -> T: M3'), text: '**Expected:** FS.' } });
  }
  return calls;
}

// ------------------------------------------------------------------ cases

function layoutCalls(script: Script, trackside: Obj[]): QualityCall[] {
  const calls: QualityCall[] = [{ tool: 'apply_railway_script', input: { data: script } }];
  const pc = placeCall(trackside);
  if (pc) calls.push(pc);
  calls.push({ tool: 'routes', input: { action: 'list' } });
  return calls;
}

export function generateCase(family: Family, seed: number, id: string): QualityCase {
  const rng = new Rng(seed);
  switch (family) {
    case 'line-single':
    case 'line-double': {
      const l = buildLine(rng, { double: family === 'line-double' });
      return { id, family, seed, params: l.params, calls: layoutCalls(l.script, l.trackside) };
    }
    case 'station': {
      const st = buildStation(rng);
      return { id, family, seed, params: st.params, calls: layoutCalls(st.script, st.trackside) };
    }
    case 'junction': {
      const j = buildJunction(rng);
      return { id, family, seed, params: j.params, calls: layoutCalls(j.script, j.trackside) };
    }
    case 'etcs-l2':
    case 'etcs-l1': {
      const e = buildEtcs(rng, family === 'etcs-l2' ? '2' : '1');
      const calls = etcsCalls(e, rng);
      if (e.chain.length) calls.push({ tool: 'get_speed_profile', input: { routes: e.chain.slice(0, 2) } });
      return { id, family, seed, params: e.params, calls };
    }
    case 'scen-movement': {
      const e = buildEtcs(rng, '2');
      return { id, family, seed, params: e.params, calls: movementCalls(e, rng) };
    }
    case 'scen-som': {
      const e = buildEtcs(rng, '2');
      return { id, family, seed, params: e.params, calls: somCalls(e, rng) };
    }
    case 'scen-simulate': {
      const useStation = rng.chance(0.5);
      const built = useStation ? buildStation(rng) : buildLine(rng, { double: false });
      const calls = layoutCalls(built.script, built.trackside);
      const first = built.script.routes[0];
      if (first) {
        const chain = [String(first.id)];
        for (let r = first; chain.length < 3; ) {
          const next = built.script.routes.find((x) => x.from === r.to);
          if (!next) break;
          chain.push(String(next.id));
          r = next;
        }
        calls.push({ tool: 'simulate_train_run', input: { routes: chain, speedKmh: rng.int(40, 120), lengthM: rng.pick([80, 150, 300]), createScenario: true } });
      }
      return { id, family, seed, params: { ...built.params, base: useStation ? 'station' : 'line' }, calls };
    }
    case 'pkp-numbering': {
      const st = buildStation(rng);
      const calls = layoutCalls(st.script, st.trackside);
      const kinds = { signal: { enabled: true, template: 'S{n}', parity: 'oddNominal' }, points: { enabled: true, template: 'W{n}' }, ...(rng.chance(0.5) ? { trackSection: { enabled: true, template: '{n}T' } } : {}) };
      calls.push({ tool: 'renumber_objects', input: { dryRun: true, kinds } });
      calls.push({ tool: 'renumber_objects', input: { kinds } });
      return { id, family, seed, params: st.params, calls };
    }
  }
}

/** `count` cases of round `round` (families by weight, seeds derived from round and index). */
export function generateCases(round: number, count: number, baseSeed = 2000): QualityCase[] {
  const rng = new Rng(baseSeed * 7919 + round * 104729);
  const total = FAMILY_WEIGHTS.reduce((a, [, w]) => a + w, 0);
  const out: QualityCase[] = [];
  round1Skills = round === 1;
  boardSide = round <= 3 ? { side: 'below' } : {};
  for (let i = 0; i < count; i++) {
    let r = rng.next() * total;
    let family: Family = FAMILY_WEIGHTS[0][0];
    for (const [f, w] of FAMILY_WEIGHTS) {
      if ((r -= w) < 0) {
        family = f;
        break;
      }
    }
    const seed = Math.floor(rng.next() * 2 ** 31);
    out.push(generateCase(family, seed, `r${round}-${String(i + 1).padStart(4, '0')}`));
  }
  return out;
}
