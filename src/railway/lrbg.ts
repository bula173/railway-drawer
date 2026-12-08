/**
 * @file lrbg.ts
 * @brief The last relevant balise group (LRBG) of a train: ONE rule for every place that shows it
 *        (show_etcs_state: the overlay's position text, the DMI-like box and the tool result; the
 *        "position-confidence" smart suggestion):
 *        - normal running: the nearest balise group in rear of the front (the last one the front
 *          passed; a group exactly at the front counts as passed);
 *        - after a change of orientation (change of cab / reversing: set_states or a step state
 *          `direction`, src/ai/step-actions.ts applyTurns), as long as the new front has not passed a
 *          group since: the nearest balise group AHEAD of the new front in the new running direction
 *          (the group the train last read, now in front of its head; never the one behind the new
 *          front, which it never passed in that direction);
 *        - no such group: null (the callers show "position unknown").
 *        The change of orientation is remembered on the train cell (rdTurnKm: the new front km at the
 *        turn, rdTurnTrack: its track), so scenario step snapshots keep it.
 *        Positions are path coordinates s along the running direction from the front (> 0 ahead,
 *        <= 0 in rear), in any unit (km or metres): the callers measure them their own way.
 */
import type { Cell } from '@maxgraph/core';
import { parseNumber } from './catalogue';
import { readAttr } from './object-data';

/** Train attribute: km of the new front where the train last changed orientation. */
export const TURN_KM_ATTR = 'rdTurnKm';
/** Train attribute: the track it changed orientation on (the mark only counts on that track). */
export const TURN_TRACK_ATTR = 'rdTurnTrack';

export interface LrbgCandidate<T> {
  item: T;
  /** Signed position along the running direction from the front: > 0 ahead, <= 0 in rear. */
  s: number;
}

export interface LrbgPick<T> extends LrbgCandidate<T> {
  /** The group lies ahead of the front (after a change of orientation, not passed again yet). */
  ahead: boolean;
}

/** Where the train last changed orientation, if it did: km of the new front (null: unknown) and track. */
export function turnMarkOf(train: Cell): { km: number | null; track: string } | null {
  const track = readAttr(train, TURN_TRACK_ATTR).trim();
  const raw = readAttr(train, TURN_KM_ATTR).trim();
  if (!track && !raw) return null;
  return { km: raw ? parseNumber(raw, 'km') : null, track };
}

/**
 * The LRBG among `candidates` (balise groups with their position s from the front). `turnS`: the
 * position of the change of orientation (<= 0: the front ran on since), null: the train did not
 * change orientation (or the mark does not apply here, e.g. another track / the front behind it).
 */
export function pickLrbg<T>(candidates: readonly LrbgCandidate<T>[], turnS: number | null, eps = 1e-9): LrbgPick<T> | null {
  const turned = turnS !== null && turnS <= eps;
  const behind = candidates.filter((c) => c.s <= eps && (!turned || c.s >= turnS - eps));
  if (behind.length > 0) {
    const best = behind.reduce((a, b) => (b.s > a.s ? b : a));
    return { ...best, ahead: false };
  }
  if (!turned) return null;
  const ahead = candidates.filter((c) => c.s > eps);
  if (ahead.length === 0) return null;
  const best = ahead.reduce((a, b) => (b.s < a.s ? b : a));
  return { ...best, ahead: true };
}

/**
 * The position of the train's change of orientation relative to its front (same unit as the km
 * difference times `scale`), or null when the mark does not apply: no mark, another track, or the
 * front stands behind the turn point (moved back: the mark is stale).
 */
export function turnPosition(train: Cell, trackId: string, frontKm: number | null, dir: 1 | -1, scale = 1): number | null {
  const mark = turnMarkOf(train);
  if (!mark || (mark.track && mark.track.toUpperCase() !== trackId.trim().toUpperCase())) return null;
  // the km of the turn or of the front unknown: count it as just turned
  if (mark.km === null || frontKm === null) return 0;
  const s = (mark.km - frontKm) * dir * scale;
  return s > 1e-6 * scale ? null : Math.min(0, s) + 0;
}
