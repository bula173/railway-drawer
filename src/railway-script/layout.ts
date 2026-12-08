/**
 * @file layout.ts
 * @brief Schematic layout of a Railway Script model: x from km (page scale, increasing km = left to
 *        right = nominal direction), y from the track's lane. Lanes not given are assigned from the
 *        points: a diverging track goes one lane below for a right-hand points in the direction
 *        of the leg (above for left-hand), like the railML import's generated layout. A points leg
 *        is a diagonal from the points' km on its track to the nearer end of the diverging track
 *        (that end is moved so the leg is at least one lane spacing long). Objects sit on their
 *        track at their km; signals/LEUs beside it like the snap puts them (snap.ts), balises and
 *        axle counters centred, trains standing on the line (nose at the km). `x`/`y` in the script override a centre (a track:
 *        its first point / its line).
 */
import type { KindId } from '../railway/catalogue';
import type { Pt } from '../railway/geometry';
import { upNormal } from '../railway/geometry';
import { handFromGeometry, legSide } from '../railway/hand';
import { snapOffset } from '../railway/snap';
import { TRAIN_ABOVE_TRACK } from '../railway/train-symbol';
import type { PointsObject, ScriptModel, ScriptObject, SectionObject, TrackObject } from './model';
import type { JsonPath } from './validate';

export interface TrackGeometry {
  track: TrackObject;
  lane: number;
  start: Pt;
  end: Pt;
}

export interface LayoutIssue {
  severity: 'error' | 'warning';
  path: JsonPath;
  message: string;
}

export interface Layout {
  tracks: Map<TrackObject, TrackGeometry>;
  legs: Map<PointsObject, Pt[]>;
  sections: Map<SectionObject, Pt[]>;
  /** Point on the track and the track direction for objects placed on a track. */
  onTrack: Map<ScriptObject, { point: Pt; dir: Pt }>;
  issues: LayoutIssue[];
}

/** Point of a track at `km` (clamped to the track). */
export function pointAtKm(g: TrackGeometry, km: number): Pt {
  const span = g.track.kmEnd - g.track.kmStart;
  const t = span === 0 ? 0 : Math.max(0, Math.min(1, (km - g.track.kmStart) / span));
  return { x: g.start.x + (g.end.x - g.start.x) * t, y: g.start.y + (g.end.y - g.start.y) * t };
}

function unit(a: Pt, b: Pt): Pt {
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
}

/** Extra room above the top track when RBCs are parked above the layout (drawing units). */
export const RBC_BAND = 60;

/** Distance between the balises of a group (km): 2 m, so members lie whole metres either side of the group km. */
const BALISE_PITCH_KM = 0.002;

export function layoutScript(model: ScriptModel): Layout {
  const { page } = model;
  const issues: LayoutIssue[] = [];
  const pxPerKm = page.scale * 1000;
  const kmMin = Math.min(...model.tracks.map((t) => Math.min(t.kmStart, t.kmEnd)), Infinity);
  const X = (km: number): number => page.originX + (km - (Number.isFinite(kmMin) ? kmMin : 0)) * pxPerKm;
  const points = model.objects.filter((o): o is PointsObject => o.kind === 'points');
  const byId = new Map(model.tracks.map((t) => [t.id, t]));

  // ---- lanes
  const lane = new Map<TrackObject, number>();
  for (const t of model.tracks) if (t.lane !== null) lane.set(t, t.lane);
  const xRange = (t: TrackObject): [number, number] => [Math.min(X(t.kmStart), X(t.kmEnd)), Math.max(X(t.kmStart), X(t.kmEnd))];
  const free = (t: TrackObject, l: number): boolean =>
    ![...lane.entries()].some(([o, ol]) => ol === l && o !== t && xRange(o)[0] < xRange(t)[1] + 20 && xRange(t)[0] < xRange(o)[1] + 20);
  /** +1 below / -1 above for the diverging track `to` of points `p` on `from`. */
  const sideOf = (p: PointsObject, from: TrackObject, to: TrackObject): 1 | -1 => {
    const at = X(p.km ?? from.kmStart);
    const [a, b] = xRange(to);
    // the leg runs towards the diverging track's far end: right when its nearer end is its left end
    const legRight = Math.abs(a - at) <= Math.abs(b - at);
    // hand read from the toe (hand.ts): toe on the left + leg up = left
    return legSide(p.hand ?? 'right', legRight ? 1 : -1);
  };
  const placeNear = (t: TrackObject, wanted: number, step: 1 | -1): void => {
    let l = wanted;
    for (let i = 0; i < 50 && !free(t, l); i++) l += step;
    lane.set(t, l);
  };
  for (let guard = 0; guard < model.tracks.length + 1; guard++) {
    let progress = false;
    for (const p of points) {
      const from = p.trackId ? byId.get(p.trackId) : undefined;
      const to = byId.get(p.to);
      if (!from || !to) continue;
      if (lane.has(from) && !lane.has(to)) {
        const side = sideOf(p, from, to);
        placeNear(to, lane.get(from)! + side, side);
        progress = true;
      } else if (lane.has(to) && !lane.has(from)) {
        const side = sideOf(p, from, to);
        placeNear(from, lane.get(to)! - side, (-side) as 1 | -1);
        progress = true;
      }
    }
    if (progress) continue;
    const next = model.tracks.find((t) => !lane.has(t));
    if (!next) break;
    // a new group: the first free lane from 0 downwards
    placeNear(next, 0, 1);
  }

  // ---- track lines
  const tracks = new Map<TrackObject, TrackGeometry>();
  // the top lane at origin.y (lanes above lane 0, e.g. -1 for a loop drawn above, would otherwise
  // put the track and the reverse signals above it at negative y, outside the draw.io page)
  const topLane = Math.min(0, ...[...lane.values()]);
  // RBCs parked above the layout (build.ts) get a band of their own, with room under them for the
  // radio links across to the trains above the trackside items and IDs
  const rbcBand = model.objects.some((o) => o.kind === 'rbc' && o.x === undefined && o.y === undefined) ? RBC_BAND : 0;
  for (const t of model.tracks) {
    const l = lane.get(t) ?? 0;
    const y = t.y ?? page.originY + rbcBand + (l - topLane) * page.laneSpacing;
    let x0 = X(t.kmStart);
    let x1 = X(t.kmEnd);
    if (t.x !== undefined) {
      x1 += t.x - x0;
      x0 = t.x;
    }
    tracks.set(t, { track: t, lane: l, start: { x: x0, y }, end: { x: x1, y } });
  }

  // ---- points legs (the diverging track's nearer end moves to the leg's end)
  const legs = new Map<PointsObject, Pt[]>();
  const drawnSpan = new Map([...tracks].map(([t, g]) => [t, Math.abs(g.end.x - g.start.x)]));
  for (const p of points) {
    const from = p.trackId ? byId.get(p.trackId) : undefined;
    const to = byId.get(p.to);
    if (!from || !to || p.km === undefined) continue;
    const gf = tracks.get(from)!;
    const gt = tracks.get(to)!;
    const p0 = pointAtKm(gf, p.km);
    const dy = gt.start.y - p0.y;
    if (Math.abs(dy) < 1) {
      issues.push({ severity: 'error', path: [...p.path, 'to'], message: `Points ${p.id}: track ${to.id} is drawn on the same lane as ${from.id}; give it another "lane"` });
      continue;
    }
    // crossover: a partner points on the diverging track leading back to this track; each points
    // draws half of the diagonal, the halves meet in the middle (one node of the topology)
    const partner = points.find((q) => q !== p && q.km !== undefined && q.trackId === to.id && byId.get(q.to) === from);
    if (partner) {
      const q0 = pointAtKm(gt, partner.km!);
      const mid = { x: (p0.x + q0.x) / 2, y: (p0.y + q0.y) / 2 };
      legs.set(p, [p0, mid]);
      if (Math.abs(q0.x - p0.x) < Math.abs(dy) * 0.5) {
        issues.push({ severity: 'warning', path: [...p.path, 'at'], message: `Crossover ${p.id}–${partner.id}: the points are only ${Math.round(Math.abs(q0.x - p0.x))} drawing units apart along the line for ${Math.round(Math.abs(dy))} between the tracks; put them further apart (about one lane spacing) for a readable diagonal` });
      }
      if (!p.hand) p.values.hand = handFromGeometry({ x: -(Math.sign(mid.x - p0.x) || 1), y: 0 }, { x: mid.x - p0.x, y: mid.y - p0.y });
      continue;
    }
    const useStart = Math.abs(gt.start.x - p0.x) <= Math.abs(gt.end.x - p0.x);
    const endPt = useStart ? gt.start : gt.end;
    const other = useStart ? gt.end : gt.start;
    // a leg about one lane spacing long, but a short diverging track (a loop at a small page scale)
    // keeps most of its length: legs from both ends would otherwise cross and turn it around
    const span = drawnSpan.get(to) ?? Math.abs(gt.end.x - gt.start.x);
    const minDx = Math.min(Math.abs(dy), Math.max(8, span * 0.3));
    if (minDx < Math.abs(dy) * 0.5) {
      issues.push({ severity: 'warning', path: [...p.path, 'at'], message: `Points ${p.id}: track ${to.id} is only ${Math.round(span)} drawing units long at this page scale, so its points legs are steep; use a larger page.scale or a longer track` });
    }
    const away = Math.sign(other.x - endPt.x) || 1;
    if (Math.abs(endPt.x - p0.x) < minDx * 0.5 || Math.sign(endPt.x - p0.x) !== away) {
      endPt.x = p0.x + away * minDx;
    }
    legs.set(p, [p0, { x: endPt.x, y: endPt.y }]);
    if (!p.hand) {
      // read from the toe, which lies behind the junction, away from the leg (hand.ts)
      const dirX = Math.sign(endPt.x - p0.x) || 1;
      p.values.hand = handFromGeometry({ x: -dirX, y: 0 }, { x: endPt.x - p0.x, y: dy });
    }
  }

  // ---- objects on tracks
  const onTrack = new Map<ScriptObject, { point: Pt; dir: Pt }>();
  for (const o of model.objects) {
    if (o.kind === 'points' || o.kind === 'trackSection' || !o.trackId || o.km === undefined) continue;
    const t = byId.get(o.trackId);
    if (!t) continue;
    const g = tracks.get(t)!;
    onTrack.set(o, { point: pointAtKm(g, o.km), dir: unit(g.start, g.end) });
  }
  // detection points metres apart (an axle counter beyond each of two opposite signals) would be drawn on
  // top of each other at this scale: spread them along the track in the drawing (km data unchanged); the
  // section ends at those km follow (detectionAt)
  const detectionAt = new Map<string, Pt>();
  const DETECTION_GAP = 16;
  const byTrack = new Map<string, ScriptObject[]>();
  for (const o of model.objects) {
    if ((o.kind !== 'axleCounter' && o.kind !== 'insulatedJoint') || !o.trackId || !onTrack.has(o)) continue;
    byTrack.set(o.trackId, [...(byTrack.get(o.trackId) ?? []), o]);
  }
  for (const [trackId, list] of byTrack) {
    const along = (o: ScriptObject): number => {
      const a = onTrack.get(o)!;
      return a.point.x * a.dir.x + a.point.y * a.dir.y;
    };
    list.sort((a, b) => along(a) - along(b));
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i];
      const b = list[i + 1];
      const gap = along(b) - along(a);
      if (gap >= DETECTION_GAP || a.km === b.km) continue;
      const need = (DETECTION_GAP - gap) / 2;
      const moved = (p: { point: Pt; dir: Pt }, by: number): { point: Pt; dir: Pt } => ({ point: { x: p.point.x + p.dir.x * by, y: p.point.y + p.dir.y * by }, dir: p.dir });
      // a signal at the detection point's km moves with it (it stays on the same side of the signal)
      const shift = (o: ScriptObject, by: number): void => {
        onTrack.set(o, moved(onTrack.get(o)!, by));
        for (const x of model.objects) {
          if (x.kind === 'signal' && x.trackId === trackId && x.km !== undefined && o.km !== undefined && Math.abs(x.km - o.km) < 0.002 && onTrack.has(x)) onTrack.set(x, moved(onTrack.get(x)!, by));
        }
      };
      shift(a, -need);
      shift(b, need);
      detectionAt.set(`${trackId}@${a.km}`, onTrack.get(a)!.point);
      detectionAt.set(`${trackId}@${b.km}`, onTrack.get(b)!.point);
    }
  }
  // balise group members without their own km: spread around the group's point
  for (const g of model.objects) {
    if (g.kind !== 'baliseGroup') continue;
    // members with their own km metres from the group's (as a generated script writes them) are drawn spread too
    const members = (g as ScriptObject & { members: ScriptObject[] }).members.filter((m) => m.km === undefined || (g.km !== undefined && Math.abs(m.km - g.km) < 0.012));
    const base = onTrack.get(g);
    if (!base) continue;
    const spacing = Math.max(14, 3 * page.scale);
    // schematic offset: a group only metres from an axle counter / joint (closer than the symbols are
    // wide at this scale) is drawn just clear of it, on its own side; its km data stays as written
    const half = ((Math.max(1, members.length) - 1) * spacing) / 2 + 12;
    for (const d of model.objects) {
      if ((d.kind !== 'axleCounter' && d.kind !== 'insulatedJoint') || d.trackId !== g.trackId) continue;
      const p = onTrack.get(d)?.point;
      if (!p) continue;
      const along = (base.point.x - p.x) * base.dir.x + (base.point.y - p.y) * base.dir.y;
      const need = half + 8;
      if (Math.abs(along) < need) {
        const rear = (g.values.direction ?? '') === 'reverse' ? 1 : -1;
        const side = Math.abs(along) > 0.5 ? Math.sign(along) : rear;
        const shift = side * need - along;
        base.point = { x: base.point.x + base.dir.x * shift, y: base.point.y + base.dir.y * shift };
      }
    }
    const t = g.trackId ? byId.get(g.trackId) : undefined;
    const tg = t ? tracks.get(t) : undefined;
    const kmPerUnit = tg ? (tg.track.kmEnd - tg.track.kmStart) / (Math.hypot(tg.end.x - tg.start.x, tg.end.y - tg.start.y) || 1) : 0;
    // balise 1 first in the group's direction (a reverse group: from the higher km)
    const sense = (g.values.direction ?? '') === 'reverse' ? -1 : 1;
    members.forEach((m, i) => {
      const off = sense * (i - (members.length - 1) / 2) * spacing;
      onTrack.set(m, { point: { x: base.point.x + base.dir.x * off, y: base.point.y + base.dir.y * off }, dir: base.dir });
      // the km of a balise: 2 m apart in the group (real spacing; the drawing spreads them wider)
      if (g.km !== undefined && tg && m.km === undefined) m.values.km = String(Math.round((g.km + Math.sign(kmPerUnit || 1) * sense * (i - (members.length - 1) / 2) * BALISE_PITCH_KM) * 1e6) / 1e6);
    });
  }
  const sections = new Map<SectionObject, Pt[]>();
  for (const o of model.objects) {
    if (o.kind !== 'trackSection') continue;
    const s = o as SectionObject;
    const t = s.trackId ? byId.get(s.trackId) : undefined;
    if (!t || !Number.isFinite(s.fromKm)) continue;
    const g = tracks.get(t)!;
    sections.set(s, [detectionAt.get(`${s.trackId}@${s.fromKm}`) ?? pointAtKm(g, s.fromKm), detectionAt.get(`${s.trackId}@${s.toKm}`) ?? pointAtKm(g, s.toKm)]);
  }
  return { tracks, legs, sections, onTrack, issues };
}

/** Centre of an object of `size` on the track (side offset like the snap), before overrides. */
export function centreOnTrack(kind: KindId, direction: string, at: { point: Pt; dir: Pt }, size: { w: number; h: number }, laneSpacing: number): Pt {
  // a train stands on its track line (train-symbol.ts), the nose (its front) at the km: the body lies behind it
  if (kind === 'train') {
    const back = direction === 'reverse' ? -1 : 1;
    void laneSpacing;
    const up = upNormal(at.dir);
    const lift = TRAIN_ABOVE_TRACK + size.h / 2;
    return { x: at.point.x - at.dir.x * back * (size.w / 2) + up.x * lift, y: at.point.y - at.dir.y * back * (size.w / 2) + up.y * lift };
  }
  const off = snapOffset(kind, direction, { x: 0, y: 0, width: size.w, height: size.h }, at.dir);
  return { x: at.point.x + off.x, y: at.point.y + off.y };
}
