/**
 * @file analysis.ts
 * @brief Profile (profile.ts) + train (braking.ts) -> the braking curves and the engineering
 *        warnings of the Speed Profile dialog / AI tool: the indication point for the EoA lies
 *        before the previous signal, the overlap is shorter than the release speed needs, a
 *        train at line speed cannot stop before the SvL, the brakes do not hold on a downhill.
 *        Lazy chunk; also the CSV tables of the profile and the curves.
 */
import { formatChainage } from '../km';
import type { Table } from '../report';
import { CURVE_IDS, brakingStartFor, computeBraking, mrspAt } from './braking';
import type { BrakingResult, CurveInput, TrainParams } from './braking';
import { kmAt } from './profile';
import type { SpeedProfile } from './profile';

export type AnalysisWarningKind = 'indication-before-signal' | 'overlap-short' | 'cannot-stop' | 'no-brake';

export interface AnalysisWarning {
  kind: AnalysisWarningKind;
  message: string;
}

export interface SpeedAnalysis {
  profile: SpeedProfile;
  params: TrainParams;
  input: CurveInput;
  braking: BrakingResult;
  warnings: AnalysisWarning[];
}

const r1 = (v: number): number => Math.round(v * 10) / 10;
const r0 = (v: number): number => Math.round(v);

export function curveInputOf(profile: SpeedProfile): CurveInput {
  return {
    ssp: profile.ssp.map((s) => ({ fromM: s.fromM, toM: s.toM, value: s.value })),
    gradient: profile.gradient.map((s) => ({ fromM: s.fromM, toM: s.toM, value: s.value })),
    eoaM: profile.eoaM,
    svlM: profile.svlM,
  };
}

export function analyseSpeedProfile(profile: SpeedProfile, params: TrainParams): SpeedAnalysis {
  const input = curveInputOf(profile);
  const braking = computeBraking(input, params);
  const k = braking.keyPoints;
  const warnings: AnalysisWarning[] = [];
  const prev = profile.prevSignal;
  if (prev) {
    const v = mrspAt(input, params, prev.m + 1e-6);
    const at = brakingStartFor(input, params, v);
    if (at.indicationM < prev.m - 0.5) {
      warnings.push({
        kind: 'indication-before-signal',
        message: `Indication point for the EoA at ${profile.to} (${r0(v)} km/h) lies ${r0(prev.m - at.indicationM)} m before the previous signal ${prev.id}: the braking indication starts before the train passes ${prev.id}.`,
      });
    }
  }
  if (k.releaseKmh > 0 && k.overlapNeededM > k.overlapM + 0.5) {
    warnings.push({
      kind: 'overlap-short',
      message: `Overlap ${r0(k.overlapM)} m is shorter than needed for the release speed ${r0(k.releaseKmh)} km/h (${r0(k.overlapNeededM)} m incl. T_traction + T_be); highest release speed for this overlap ≈ ${r1(k.maxReleaseKmh)} km/h.`,
    });
  } else if (params.releaseKmh > 0 && k.overlapM <= 0) {
    warnings.push({ kind: 'overlap-short', message: `No overlap beyond ${profile.to}: a release speed of ${r0(params.releaseKmh)} km/h cannot be supervised (SvL = EoA).` });
  }
  if (k.ebStopDistanceM > profile.svlM + 0.5) {
    warnings.push({
      kind: 'cannot-stop',
      message: `A train at line speed ${r0(k.lineSpeedKmh)} km/h at ${profile.from} cannot stop before the SvL: it needs ${r0(k.ebStopDistanceM)} m with the emergency brake (incl. reaction), the path to the SvL is ${r0(profile.svlM)} m.`,
    });
  }
  if (braking.noBrakeAtM.length > 0) {
    warnings.push({ kind: 'no-brake', message: `The brake deceleration does not exceed the downhill gradient near ${braking.noBrakeAtM.slice(0, 3).map((m) => `${m} m`).join(', ')}: the curves are not meaningful there.` });
  }
  return { profile, params, input, braking, warnings };
}

const kmText = (km: number | null): string => (km === null ? '' : formatChainage(km));

/** The profile as one long table: SSP, gradient and marker rows. */
export function profileTable(a: SpeedAnalysis): Table {
  const p = a.profile;
  const rows: Table['rows'] = [];
  for (const s of p.ssp) rows.push(['ssp', r1(s.fromM), r1(s.toM), kmText(kmAt(p, s.fromM)), kmText(kmAt(p, s.toM)), s.value ?? '', 'km/h', s.source, s.ref]);
  for (const s of p.gradient) rows.push(['gradient', r1(s.fromM), r1(s.toM), kmText(kmAt(p, s.fromM)), kmText(kmAt(p, s.toM)), s.value ?? '', '‰', s.source, s.ref]);
  for (const m of p.markers) rows.push(['marker', r1(m.m), r1(m.m), kmText(m.km), kmText(m.km), '', m.kind, '', m.label]);
  const k = a.braking.keyPoints;
  const key: Array<[string, number, string]> = [
    ['EoA', p.eoaM, 'm'],
    ['SvL', p.svlM, 'm'],
    ['overlap', k.overlapM, 'm'],
    ['line speed at start', k.lineSpeedKmh, 'km/h'],
    ['indication point', k.indicationM, 'm'],
    ['permitted braking start', k.permittedM, 'm'],
    ['SBI', k.sbiM, 'm'],
    ['EBI', k.ebiM, 'm'],
    ['EB stopping distance', k.ebStopDistanceM, 'm'],
    ['release speed', k.releaseKmh, 'km/h'],
    ['max release speed for overlap', k.maxReleaseKmh, 'km/h'],
    ['overlap needed for release speed', k.overlapNeededM, 'm'],
  ];
  for (const [label, value, unit] of key) rows.push(['key', '', '', '', '', Number.isFinite(value) ? r1(value) : '', unit, 'computed', label]);
  return { title: `Speed profile ${p.title}`, columns: ['table', 'from_m', 'to_m', 'km_from', 'km_to', 'value', 'unit', 'source', 'label'], rows };
}

/** The sampled curves (km/h; empty where a curve does not apply). */
export function curvesTable(a: SpeedAnalysis): Table {
  const rows = a.braking.samples.map((s) => [r1(s.s), kmText(kmAt(a.profile, s.s)), ...CURVE_IDS.map((id) => (s.v[id] === null ? '' : r1(s.v[id]!)))]);
  return { title: `Braking curves ${a.profile.title}`, columns: ['s_m', 'km', ...CURVE_IDS.map((id) => `${id}_kmh`)], rows };
}

