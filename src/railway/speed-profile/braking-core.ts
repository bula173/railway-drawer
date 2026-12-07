/**
 * @file braking-core.ts
 * @brief The few braking formulas the rule checks need (main chunk, kept tiny; the curves of the
 *        Speed Profile dialog are in braking.ts, lazy). Simplified kinematics, NOT a certified
 *        SUBSET-026 §3.13 implementation (docs/architecture/speed-profiles.md): constant
 *        deceleration, gradient correction g·gradient/1000, reaction times at constant speed.
 */

/** Gravity (m/s²). */
export const G = 9.81;

/** ETCS T_indication = max(0.8·T_bs, 5 s) + T_driver (SUBSET-026 3.13.9.3.6, simplified use). */
export function indicationTime(tBs: number, tDriver: number): number {
  return Math.max(0.8 * tBs, 5) + tDriver;
}

/**
 * Distance (m) a train at `vKmh` needs to stop: `reactionS` at constant speed, then braking with
 * `decel` (m/s²) corrected by the gradient (‰, + = uphill in the travel direction). null when the
 * effective deceleration is not positive (the train cannot stop on that downhill).
 */
export function stopDistance(vKmh: number, decel: number, reactionS = 0, gradientPermille = 0): number | null {
  const v = Math.max(0, vKmh) / 3.6;
  const a = decel + (G * gradientPermille) / 1000;
  if (a <= 0) return null;
  return v * Math.max(0, reactionS) + (v * v) / (2 * a);
}

/**
 * Distance (m) from the indication point to the stop for an end of authority (service brake
 * `decel`): v·(T_bs + T_driver + T_indication) + v²/(2a), flat track.
 */
export function indicationDistance(vKmh: number, decel: number, tBs: number, tDriver: number): number | null {
  return stopDistance(vKmh, decel, tBs + tDriver + indicationTime(tBs, tDriver));
}
