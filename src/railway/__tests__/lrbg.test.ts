/**
 * The LRBG rule (src/railway/lrbg.ts): in rear of the front in normal running; after a change of
 * orientation the group ahead of the new front until the front passes one; none: null.
 */
import { describe, expect, it } from 'vitest';
import { Cell } from '@maxgraph/core';
import { pickLrbg, turnMarkOf, turnPosition, TURN_KM_ATTR, TURN_TRACK_ATTR } from '../lrbg';

/** Straight track, BG1 at km 20.7 and BG2 at 22.85; s = (km - front) * dir. */
const groups = [
  { id: 'BG1', km: 20.7 },
  { id: 'BG2', km: 22.85 },
];
const cands = (front: number, dir: 1 | -1) => groups.map((g) => ({ item: g.id, s: (g.km - front) * dir }));

function train(attrs: Record<string, string>): Cell {
  const el = document.createElement('object');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return new Cell(el);
}

describe('pickLrbg', () => {
  it('normal running: the nearest group in rear of the front (unchanged)', () => {
    expect(pickLrbg(cands(22.6, 1), null)).toEqual({ item: 'BG1', s: expect.closeTo(-1.9, 6), ahead: false });
    expect(pickLrbg(cands(23.0, 1), null)?.item).toBe('BG2');
    // a group exactly at the front counts as passed
    expect(pickLrbg(cands(22.85, 1), null)?.item).toBe('BG2');
    // running in reverse: the group at the higher km is in rear
    expect(pickLrbg(cands(22.0, -1), null)?.item).toBe('BG2');
    // nothing passed yet: none (position unknown)
    expect(pickLrbg(cands(20.5, 1), null)).toBeNull();
  });

  it('change of orientation on a straight track with groups on both sides: the group ahead of the new front', () => {
    // ran nominal to 22.6 (BG1 passed, BG2 ahead), 200 m long, turned: front 22.4 reverse, turn at 22.4
    const pick = pickLrbg(cands(22.4, -1), 0);
    expect(pick?.item).toBe('BG1');
    expect(pick?.ahead).toBe(true);
    expect(pick?.s).toBeCloseTo(1.7, 6);
    // not BG2 (behind the new front, never passed in this direction)
    expect(pickLrbg(cands(22.4, -1), null)?.item).toBe('BG2');
    // drives on, still short of BG1: still BG1 ahead
    expect(pickLrbg(cands(21.0, -1), (22.4 - 21.0) * -1)).toMatchObject({ item: 'BG1', ahead: true });
    // passes BG1: BG1 in rear, normal again
    expect(pickLrbg(cands(20.6, -1), (22.4 - 20.6) * -1)).toMatchObject({ item: 'BG1', ahead: false });
  });

  it('change of orientation with no group ahead: null (position unknown)', () => {
    expect(pickLrbg([{ item: 'BG2', s: (22.85 - 22.4) * -1 }], 0)).toBeNull();
  });
});

describe('turn mark', () => {
  it('reads rdTurnKm / rdTurnTrack; applies on its track only and not behind the turn point', () => {
    expect(turnMarkOf(train({ rdId: 'TR1' }))).toBeNull();
    const tr = train({ [TURN_KM_ATTR]: '22.4', [TURN_TRACK_ATTR]: 'T1' });
    expect(turnMarkOf(tr)).toEqual({ km: 22.4, track: 'T1' });
    expect(turnPosition(tr, 'T1', 22.4, -1)).toBe(0);
    expect(turnPosition(tr, 't1', 21.4, -1, 1000)).toBeCloseTo(-1000, 6);
    expect(turnPosition(tr, 'T2', 22.4, -1)).toBeNull();
    // the front stands behind the turn point (moved back): the mark is stale
    expect(turnPosition(tr, 'T1', 22.5, -1)).toBeNull();
    expect(turnPosition(train({ [TURN_TRACK_ATTR]: 'T1' }), 'T1', 22.5, -1)).toBe(0);
  });
});
