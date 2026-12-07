/**
 * @file braking.ts
 * @brief Simplified ETCS-like braking curves for the Speed Profile dialog (lazy chunk) and the AI
 *        tool `get_speed_profile`: train parameters (presets, stored per diagram as the root
 *        attribute `rdTrainParams`), the deceleration model (constant A_brake or a brake
 *        percentage λ with a simplified speed table), gradient correction g·gradient/1000, the
 *        supervision targets (MRSP decreases, EoA with the service brake, SvL with the emergency
 *        brake) and the EBD / EBI / SBD / SBI / warning / permitted / indication curves as speed
 *        envelopes over distance.
 *
 * THIS IS NOT A CERTIFIED SUBSET-026 §3.13 IMPLEMENTATION: no train-length / rotating-mass
 * corrections, no speed-dependent build-up of the brake force (T_be / T_bs as dead times at
 * constant speed), no acceleration during the reaction time, no confidence intervals, no
 * national values beyond the parameters below. See docs/architecture/speed-profiles.md.
 */
import type { GraphDataModel } from '@maxgraph/core';
import { readRootAttribute, setRootAttribute } from '../project-settings';
import { G, indicationTime } from './braking-core';

export type BrakeModel = 'decel' | 'lambda';
export type TrainPresetId = 'etcs' | 'passenger' | 'freight';

export interface TrainParams {
  preset: TrainPresetId | 'custom';
  /** Maximum train speed (km/h). */
  vMaxKmh: number;
  brakeModel: BrakeModel;
  /** Emergency brake deceleration A_brake (m/s², model 'decel'). */
  aBrake: number;
  /** Brake percentage λ (%, model 'lambda'). */
  lambda: number;
  /** Service brake deceleration as a share of the emergency one (0.3 .. 1). */
  serviceRatio: number;
  /** Traction cut-off time T_traction (s). */
  tTraction: number;
  /** Emergency brake build-up time T_be (s). */
  tBe: number;
  /** Service brake build-up time T_bs (s). */
  tBs: number;
  /** Driver reaction time T_driver (s). */
  tDriver: number;
  /** Release speed at the EoA when the SvL lies beyond it (km/h, 0 = none). */
  releaseKmh: number;
  /** Correct the deceleration by the gradient (g·gradient/1000). */
  gradientCorrection: boolean;
}

export const TRAIN_PARAMS_ATTR = 'rdTrainParams';

export const TRAIN_PRESETS: Record<TrainPresetId, { label: string; params: Omit<TrainParams, 'preset'> }> = {
  etcs: {
    label: 'ETCS default (illustrative)',
    params: { vMaxKmh: 160, brakeModel: 'decel', aBrake: 0.7, lambda: 100, serviceRatio: 0.75, tTraction: 1.5, tBe: 3, tBs: 3, tDriver: 4, releaseKmh: 15, gradientCorrection: true },
  },
  passenger: {
    label: 'Passenger (λ 150 %)',
    params: { vMaxKmh: 160, brakeModel: 'lambda', aBrake: 1.2, lambda: 150, serviceRatio: 0.75, tTraction: 1, tBe: 2, tBs: 2.5, tDriver: 4, releaseKmh: 20, gradientCorrection: true },
  },
  freight: {
    label: 'Freight (λ 65 %)',
    params: { vMaxKmh: 100, brakeModel: 'lambda', aBrake: 0.55, lambda: 65, serviceRatio: 0.7, tTraction: 2, tBe: 6, tBs: 8, tDriver: 4, releaseKmh: 10, gradientCorrection: true },
  },
};

/** Valid range of each numeric parameter (the dialog, parsing). */
export const PARAM_RANGES: Record<Exclude<keyof TrainParams, 'preset' | 'brakeModel' | 'gradientCorrection'>, [number, number]> = {
  vMaxKmh: [5, 500],
  aBrake: [0.1, 3],
  lambda: [10, 250],
  serviceRatio: [0.3, 1],
  tTraction: [0, 30],
  tBe: [0, 60],
  tBs: [0, 60],
  tDriver: [0, 30],
  releaseKmh: [0, 60],
};

export function presetParams(id: TrainPresetId): TrainParams {
  return { preset: id, ...TRAIN_PRESETS[id].params };
}

/** Parameters from JSON / an object (missing or invalid values: the preset's, else ETCS default). */
export function normalizeTrainParams(raw: unknown): TrainParams {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const preset = typeof o.preset === 'string' && o.preset in TRAIN_PRESETS ? (o.preset as TrainPresetId) : null;
  const out: TrainParams = presetParams(preset ?? 'etcs');
  out.preset = preset ?? (Object.keys(o).length > 0 ? 'custom' : 'etcs');
  if (o.preset === 'custom') out.preset = 'custom';
  for (const [key, [min, max]] of Object.entries(PARAM_RANGES)) {
    const v = typeof o[key] === 'number' ? (o[key] as number) : typeof o[key] === 'string' ? Number(String(o[key]).replace(',', '.')) : NaN;
    if (Number.isFinite(v) && v >= min && v <= max) (out as unknown as Record<string, number>)[key] = v;
  }
  if (o.brakeModel === 'decel' || o.brakeModel === 'lambda') out.brakeModel = o.brakeModel;
  if (typeof o.gradientCorrection === 'boolean') out.gradientCorrection = o.gradientCorrection;
  return out;
}

export function parseTrainParams(text: string | null | undefined): TrainParams | null {
  if (!text || !text.trim()) return null;
  try {
    return normalizeTrainParams(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The train parameters stored on the diagram (null: none stored). */
export function readTrainParams(model: GraphDataModel): TrainParams | null {
  return parseTrainParams(readRootAttribute(model, TRAIN_PARAMS_ATTR));
}

/** Stores the parameters on the diagram (one undoable edit; null removes them). */
export function setTrainParams(model: GraphDataModel, params: TrainParams | null): boolean {
  return setRootAttribute(model, TRAIN_PARAMS_ATTR, params ? JSON.stringify(params) : null);
}

// ---------------------------------------------------------------------------------------------
// Deceleration model
// ---------------------------------------------------------------------------------------------

/** Simplified λ table: share of the λ deceleration kept above a speed (km/h). Illustrative. */
export const LAMBDA_SPEED_TABLE: ReadonlyArray<[number, number]> = [
  [100, 1],
  [140, 0.93],
  [200, 0.86],
  [Infinity, 0.8],
];

/** Emergency brake deceleration (m/s², level track) at `vKmh`. */
export function emergencyDecel(p: TrainParams, vKmh: number): number {
  if (p.brakeModel === 'decel') return p.aBrake;
  const base = 0.0075 * p.lambda + 0.076;
  const factor = LAMBDA_SPEED_TABLE.find(([upTo]) => vKmh <= upTo)?.[1] ?? 0.8;
  return base * factor;
}

export function serviceDecel(p: TrainParams, vKmh: number): number {
  return emergencyDecel(p, vKmh) * p.serviceRatio;
}

/** Speed margins above the MRSP (ETCS default values, km/h, linear between 110 and 210 km/h). */
function margin(v: number, low: number, high: number): number {
  if (v <= 110) return low;
  if (v >= 210) return high;
  return low + ((v - 110) / 100) * (high - low);
}
export const dvEbi = (v: number): number => margin(v, 7.5, 15);
export const dvSbi = (v: number): number => margin(v, 5.5, 10);
export const dvWarning = (v: number): number => margin(v, 4, 5);
/** T_warning (s). */
export const T_WARNING = 2;

// ---------------------------------------------------------------------------------------------
// Curves
// ---------------------------------------------------------------------------------------------

export interface Step {
  fromM: number;
  toM: number;
  value: number | null;
}

export interface CurveInput {
  /** Static speed profile (km/h; null = unknown: the train's max speed). */
  ssp: Step[];
  /** Gradient (‰, + = uphill in the travel direction; null = unknown: level). */
  gradient: Step[];
  eoaM: number;
  /** Supervised location (end of the overlap / danger point), >= eoaM. */
  svlM: number;
}

export type CurveId = 'mrsp' | 'ebd' | 'ebi' | 'sbd' | 'sbi' | 'warning' | 'permitted' | 'indication';
export const CURVE_IDS: readonly CurveId[] = ['mrsp', 'ebd', 'ebi', 'sbd', 'sbi', 'warning', 'permitted', 'indication'];

export const CURVE_LABELS: Record<CurveId, string> = {
  mrsp: 'MRSP (SSP ∧ train max)',
  ebd: 'EBD (to SvL)',
  ebi: 'EBI',
  sbd: 'SBD (to EoA)',
  sbi: 'SBI',
  warning: 'Warning',
  permitted: 'Permitted',
  indication: 'Indication',
};

export interface CurveSample {
  s: number;
  /** km/h per curve; null where the curve does not apply (beyond its target / above the chart). */
  v: Record<CurveId, number | null>;
}

export interface BrakingKeyPoints {
  /** Line speed (MRSP) at the start of the path (km/h). */
  lineSpeedKmh: number;
  /** Where the curves towards the EoA / SvL reach the line speed at the start (m; < 0 = before the path). */
  indicationM: number;
  permittedM: number;
  sbiM: number;
  ebiM: number;
  /** Stopping distance to the SvL from the line speed with the emergency brake incl. T_traction + T_be (m). */
  ebStopDistanceM: number;
  /** Overlap length (m). */
  overlapM: number;
  releaseKmh: number;
  /** Highest release speed whose EBI (towards the SvL) is not before the EoA (km/h, 0: no overlap). */
  maxReleaseKmh: number;
  /** Overlap needed for the release speed (EB from V_release incl. T_traction + T_be), m. */
  overlapNeededM: number;
}

export interface BrakingResult {
  samples: CurveSample[];
  keyPoints: BrakingKeyPoints;
  /** Positions where the effective deceleration on a downhill was not positive. */
  noBrakeAtM: number[];
}

interface Target {
  s: number;
  vKmh: number;
  kind: 'ebd' | 'sbd';
  /** The EoA / SvL (release speed floor), not an MRSP decrease. */
  final: boolean;
}

/** A braking curve: points with increasing speed (km/h) and decreasing position (m). */
type Curve = Array<{ s: number; v: number }>;

export function stepValueAt(steps: Step[], s: number): number | null {
  for (const st of steps) if (s >= st.fromM - 1e-9 && s < st.toM - 1e-9) return st.value;
  if (steps.length > 0 && s >= steps[steps.length - 1].toM - 1e-9) return steps[steps.length - 1].value;
  if (steps.length > 0 && s < steps[0].fromM) return steps[0].value;
  return null;
}

/** MRSP = min(SSP, train max speed) at s (unknown SSP: the train's max speed). */
export function mrspAt(input: CurveInput, p: TrainParams, s: number): number {
  const v = stepValueAt(input.ssp, s);
  return v === null ? p.vMaxKmh : Math.min(v, p.vMaxKmh);
}

/** Backward integration from the target up to `vTop` km/h (gradient under the train's front). */
function brakingCurve(input: CurveInput, p: TrainParams, t: Target, vTop: number, noBrake: Set<number>): Curve {
  const curve: Curve = [{ s: t.s, v: t.vKmh }];
  let v = t.vKmh / 3.6;
  let s = t.s;
  const top = vTop / 3.6;
  const ds = Math.max(0.5, Math.min(5, (input.svlM || 1) / 2000));
  for (let i = 0; i < 40000 && v < top; i++) {
    const vk = v * 3.6;
    let a = t.kind === 'ebd' ? emergencyDecel(p, vk) : serviceDecel(p, vk);
    if (p.gradientCorrection) a += (G * (stepValueAt(input.gradient, s - ds / 2) ?? 0)) / 1000;
    if (a <= 0.01) {
      noBrake.add(Math.round(s));
      a = 0.01;
    }
    v = Math.sqrt(v * v + 2 * a * ds);
    s -= ds;
    curve.push({ s, v: v * 3.6 });
  }
  return curve;
}

/** The curve moved back by v·T (reaction / build-up times at constant speed). */
function shifted(c: Curve, timeS: number): Curve {
  return c.map((q) => ({ s: q.s - (q.v / 3.6) * timeS, v: q.v }));
}

/** Speed of a (shifted) curve at s: undefined beyond the target, Infinity before its top. */
function curveAt(c: Curve, targetS: number, s: number): number | undefined {
  if (s > targetS + 1e-9) return undefined;
  if (s >= c[0].s) return c[0].v;
  for (let i = 1; i < c.length; i++) {
    if (s >= c[i].s) {
      const a = c[i - 1];
      const b = c[i];
      const f = a.s === b.s ? 0 : (a.s - s) / (a.s - b.s);
      return a.v + f * (b.v - a.v);
    }
  }
  return Infinity;
}

/** Position where a (shifted) curve reaches v (km/h); -Infinity above its top. */
function positionAt(c: Curve, v: number): number {
  if (v <= c[0].v) return c[0].s;
  for (let i = 1; i < c.length; i++) {
    if (c[i].v >= v) {
      const a = c[i - 1];
      const b = c[i];
      const f = b.v === a.v ? 0 : (v - a.v) / (b.v - a.v);
      return a.s + f * (b.s - a.s);
    }
  }
  return -Infinity;
}

/** Times (s) by which each curve lies in rear of the braking curve of a target. */
function shiftsFor(kind: 'ebd' | 'sbd', p: TrainParams): Partial<Record<CurveId, number>> {
  const eb = p.tTraction + p.tBe;
  const base = kind === 'ebd' ? eb + p.tBs : p.tBs;
  const out: Partial<Record<CurveId, number>> = {
    sbi: base,
    warning: base + T_WARNING,
    permitted: base + p.tDriver,
    indication: base + p.tDriver + indicationTime(p.tBs, p.tDriver),
  };
  if (kind === 'ebd') {
    out.ebd = 0;
    out.ebi = eb;
  } else out.sbd = 0;
  return out;
}

/**
 * The curves over [0, svlM] sampled every `step` metres (default: about 600 samples): MRSP, the
 * braking curves towards the SvL (EBD, emergency brake) and the EoA (SBD, service brake) and the
 * envelopes of the intervention / warning / permitted / indication curves over all targets (MRSP
 * decreases, EoA, SvL), capped by MRSP + the ETCS margins; the release speed is a floor for the
 * EoA / SvL curves up to the EoA.
 */
export function computeBraking(input: CurveInput, p: TrainParams, step?: number): BrakingResult {
  const end = Math.max(input.svlM, input.eoaM, 1);
  const ds = step ?? Math.max(1, Math.round(end / 600));
  const maxMrsp = Math.max(p.vMaxKmh, ...input.ssp.map((x) => (x.value === null ? 0 : Math.min(x.value, p.vMaxKmh))));
  const vTop = maxMrsp + 20;
  const noBrake = new Set<number>();
  const targets: Target[] = [];
  // MRSP decreases ahead (front end; no train length correction)
  const edges = [...new Set([...input.ssp.map((x) => x.fromM), ...input.ssp.map((x) => x.toM)])].filter((s) => s > 0 && s < input.eoaM).sort((a, b) => a - b);
  for (const s of edges) {
    const before = mrspAt(input, p, s - 1e-6);
    const after = mrspAt(input, p, s + 1e-6);
    if (after < before - 1e-9) targets.push({ s, vKmh: after, kind: 'ebd', final: false });
  }
  targets.push({ s: input.eoaM, vKmh: 0, kind: 'sbd', final: true }, { s: input.svlM, vKmh: 0, kind: 'ebd', final: true });
  const built = targets.map((t) => {
    const base = brakingCurve(input, p, t, vTop, noBrake);
    const shifts = shiftsFor(t.kind, p);
    const curves = new Map<CurveId, Curve>();
    for (const [id, time] of Object.entries(shifts) as Array<[CurveId, number]>) curves.set(id, time === 0 ? base : shifted(base, time));
    return { t, curves };
  });
  const release = input.svlM > input.eoaM + 1e-6 ? p.releaseKmh : 0;
  const ceiling = (id: CurveId, m: number): number => {
    if (id === 'ebi') return m + dvEbi(m);
    if (id === 'sbi') return m + dvSbi(m);
    if (id === 'warning') return m + dvWarning(m);
    return m;
  };
  const samples: CurveSample[] = [];
  for (let s = 0; s <= end + 1e-9; s = Math.min(end, s + ds)) {
    const mrsp = mrspAt(input, p, s);
    const v = { mrsp } as Record<CurveId, number | null>;
    for (const id of CURVE_IDS) {
      if (id === 'mrsp') continue;
      let best = Infinity;
      let any = false;
      for (const b of built) {
        const c = b.curves.get(id);
        if (!c) continue;
        if ((id === 'ebd' || id === 'sbd') && !b.t.final) continue;
        // beyond the EoA only the curves towards the SvL apply
        if (s > input.eoaM + 1e-9 && b.t.s !== input.svlM) continue;
        if (s > input.eoaM + 1e-9 && id !== 'ebd' && id !== 'ebi') continue;
        let x = curveAt(c, b.t.s, s);
        if (x === undefined) continue;
        any = true;
        if (b.t.final && release > 0 && id !== 'ebd' && id !== 'sbd' && s <= input.eoaM + 1e-9) x = Math.max(x, release);
        best = Math.min(best, x);
      }
      if (id === 'ebd' || id === 'sbd') v[id] = any && best <= vTop ? best : null;
      else if (s > input.eoaM + 1e-9 && id === 'ebi') v[id] = any && Number.isFinite(best) ? Math.min(best, ceiling(id, mrsp)) : null;
      else v[id] = s > input.eoaM + 1e-9 ? null : Math.min(best, ceiling(id, mrsp));
    }
    samples.push({ s, v });
    if (s >= end) break;
  }

  const finalCurve = (id: CurveId, which: 'eoa' | 'svl'): Curve | undefined => built.find((b) => b.t.final && b.t.s === (which === 'eoa' ? input.eoaM : input.svlM) && b.t.kind === (which === 'eoa' ? 'sbd' : 'ebd'))?.curves.get(id);
  const lineSpeedKmh = mrspAt(input, p, 0);
  const firstAt = (id: CurveId): number => {
    const a = finalCurve(id, 'eoa');
    const b = finalCurve(id, 'svl');
    return Math.min(a ? positionAt(a, lineSpeedKmh) : Infinity, b ? positionAt(b, lineSpeedKmh) : Infinity);
  };
  const ebiSvl = finalCurve('ebi', 'svl')!;
  const overlapM = Math.max(0, input.svlM - input.eoaM);
  // the highest speed whose EBI towards the SvL is at or beyond the EoA
  const atEoa = overlapM > 0 ? curveAt(ebiSvl, input.svlM, input.eoaM) : 0;
  const maxReleaseKmh = atEoa === undefined ? 0 : Number.isFinite(atEoa) ? Math.max(0, atEoa) : vTop;
  const overlapNeededM = p.releaseKmh > 0 ? input.svlM - positionAt(ebiSvl, p.releaseKmh) : 0;
  return {
    samples,
    keyPoints: {
      lineSpeedKmh,
      indicationM: firstAt('indication'),
      permittedM: firstAt('permitted'),
      sbiM: firstAt('sbi'),
      ebiM: positionAt(ebiSvl, lineSpeedKmh),
      ebStopDistanceM: input.svlM - positionAt(ebiSvl, lineSpeedKmh),
      overlapM,
      releaseKmh: release,
      maxReleaseKmh,
      overlapNeededM,
    },
    noBrakeAtM: [...noBrake].sort((a, b) => a - b),
  };
}

/** Position (m) where the indication / permitted / SBI / EBI curves towards the EoA+SvL reach `vKmh`. */
export function brakingStartFor(input: CurveInput, p: TrainParams, vKmh: number): { indicationM: number; permittedM: number; ebiM: number } {
  const noBrake = new Set<number>();
  const eoa = brakingCurve(input, p, { s: input.eoaM, vKmh: 0, kind: 'sbd', final: true }, vKmh + 1, noBrake);
  const svl = brakingCurve(input, p, { s: input.svlM, vKmh: 0, kind: 'ebd', final: true }, vKmh + 1, noBrake);
  const at = (c: Curve, kind: 'ebd' | 'sbd', id: CurveId): number => positionAt(shifted(c, shiftsFor(kind, p)[id] ?? 0), vKmh);
  return {
    indicationM: Math.min(at(eoa, 'sbd', 'indication'), at(svl, 'ebd', 'indication')),
    permittedM: Math.min(at(eoa, 'sbd', 'permitted'), at(svl, 'ebd', 'permitted')),
    ebiM: at(svl, 'ebd', 'ebi'),
  };
}
