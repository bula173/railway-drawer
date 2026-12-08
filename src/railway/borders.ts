/**
 * @file borders.ts
 * @brief ETCS borders of a drawing (kind `border`: level transition, NTC border, RBC border and
 *        their announcement boards) as plain data by track and km, for the ETCS overlay, checks
 *        and AI tools. Pure: reads the cells' rd* data (catalogue.ts kind `border`).
 */
import type { BorderType } from './catalogue';
import { BORDER_TYPES, parseNumber } from './catalogue';
import type { RailObject } from './validation';

export interface BorderInfo {
  id: string;
  type: BorderType;
  trackId: string;
  km: number;
  /** Travel direction the border applies to. */
  direction: 'nominal' | 'reverse';
  fromLevel?: string;
  toLevel?: string;
  ntc?: string;
  fromRbc?: string;
  toRbc?: string;
}

/** A border object as data (null: not a border, or no km). */
export function borderInfo(o: RailObject): BorderInfo | null {
  if (o.kind.id !== 'border') return null;
  const km = parseNumber(o.values.km, 'km');
  if (km === null) return null;
  const v = o.values;
  const type = (BORDER_TYPES as readonly string[]).includes(v.borderType ?? '') ? (v.borderType as BorderType) : 'level';
  const out: BorderInfo = { id: o.id, type, trackId: (v.trackId ?? '').trim(), km, direction: v.direction === 'reverse' ? 'reverse' : 'nominal' };
  for (const key of ['fromLevel', 'toLevel', 'ntc', 'fromRbc', 'toRbc'] as const) {
    const x = (v[key] ?? '').trim();
    if (x) out[key] = x;
  }
  if (type === 'ntc' && !out.toLevel) out.toLevel = 'NTC';
  return out;
}

/** The borders among `objects` (collectObjects) on a track (case-insensitive id; every track when omitted), by km. */
export function bordersOnTrack(objects: readonly RailObject[], trackId?: string): BorderInfo[] {
  const want = trackId?.trim().toUpperCase();
  return objects
    .map(borderInfo)
    .filter((b): b is BorderInfo => !!b && (!want || b.trackId.toUpperCase() === want))
    .sort((a, b) => a.km - b.km);
}

/**
 * The ETCS level of the trackside at `km` of a track for travel in `direction`, from the level /
 * NTC borders on that track (a border drawn for the other direction counts with its levels
 * swapped): the level entered at the last border passed, else the level left at the first border
 * ahead; null when the borders do not say (no border, or no level given).
 */
export function trackLevelAt(borders: readonly BorderInfo[], trackId: string, km: number, direction: 'nominal' | 'reverse'): string | null {
  const sign = direction === 'reverse' ? -1 : 1;
  const on = borders
    .filter((b) => (b.type === 'level' || b.type === 'ntc') && b.trackId.toUpperCase() === trackId.trim().toUpperCase())
    .map((b) => (b.direction === direction ? { at: b.km, from: b.fromLevel, to: b.toLevel } : { at: b.km, from: b.toLevel, to: b.fromLevel }))
    .sort((a, b) => (a.at - b.at) * sign);
  const passed = on.filter((b) => (b.at - km) * sign < 0);
  if (passed.length > 0) return passed[passed.length - 1].to ?? null;
  return on[0]?.from ?? null;
}
