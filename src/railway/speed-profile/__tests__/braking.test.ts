/**
 * Braking model (braking-core.ts, braking.ts): closed-form stopping distances (flat, uphill,
 * downhill, reaction time), the λ table, curve shifts (EBI = EBD − v·(T_traction + T_be)), the
 * envelope order indication ≤ permitted ≤ SBI ≤ EBI, release speed vs overlap, parameters
 * (presets, parsing, diagram attribute) and the analysis warnings.
 */
import { describe, expect, it } from 'vitest';
import { GraphDataModel } from '@maxgraph/core';
import { G, indicationDistance, indicationTime, stopDistance } from '../braking-core';
import { TRAIN_PARAMS_ATTR, computeBraking, emergencyDecel, normalizeTrainParams, parseTrainParams, presetParams, readTrainParams, serviceDecel, setTrainParams } from '../braking';
import type { CurveInput, TrainParams } from '../braking';
import { analyseSpeedProfile } from '../analysis';
import type { SpeedProfile } from '../profile';
import { readRootAttribute } from '../../project-settings';

/** Constant deceleration 1 m/s², no reaction times, release 0. */
const unit = (over: Partial<TrainParams> = {}): TrainParams => ({
  ...presetParams('etcs'),
  preset: 'custom',
  vMaxKmh: 200,
  brakeModel: 'decel',
  aBrake: 1,
  serviceRatio: 1,
  tTraction: 0,
  tBe: 0,
  tBs: 0,
  tDriver: 0,
  releaseKmh: 0,
  ...over,
});

const flat = (over: Partial<CurveInput> = {}): CurveInput => ({
  ssp: [{ fromM: 0, toM: 1000, value: 72 }],
  gradient: [{ fromM: 0, toM: 1000, value: 0 }],
  eoaM: 1000,
  svlM: 1000,
  ...over,
});

describe('braking-core', () => {
  it('stopping distance: flat, reaction time, uphill, downhill, no braking', () => {
    expect(stopDistance(72, 1)).toBeCloseTo(200, 6);
    expect(stopDistance(72, 1, 2)).toBeCloseTo(240, 6);
    expect(stopDistance(72, 1, 0, 20)).toBeCloseTo(400 / (2 * (1 + G * 0.02)), 6);
    expect(stopDistance(72, 1, 0, -20)).toBeCloseTo(400 / (2 * (1 - G * 0.02)), 6);
    expect(stopDistance(72, 0.1, 0, -20)).toBeNull();
    expect(stopDistance(0, 1, 5)).toBe(0);
  });

  it('indication time and distance', () => {
    expect(indicationTime(3, 4)).toBe(9);
    expect(indicationTime(10, 4)).toBe(12);
    // 36 km/h = 10 m/s: 10·(3 + 4 + 9) + 100 / 1
    expect(indicationDistance(36, 0.5, 3, 4)).toBeCloseTo(160 + 100, 6);
  });
});

describe('braking curves', () => {
  it('flat track: EBD matches v² = 2as, EBI is shifted by v·(T_traction + T_be)', () => {
    const r = computeBraking(flat(), unit({ tTraction: 0.5, tBe: 1.5 }), 10);
    const at800 = r.samples.find((s) => s.s === 800)!;
    expect(at800.v.ebd).toBeCloseTo(72, 1);
    expect(r.keyPoints.lineSpeedKmh).toBe(72);
    expect(r.keyPoints.ebiM).toBeCloseTo(1000 - 200 - 40, 1);
    expect(r.keyPoints.ebStopDistanceM).toBeCloseTo(240, 1);
  });

  it('uphill shortens and downhill lengthens the braking distance (g·gradient/1000); off without the correction', () => {
    const up = computeBraking(flat({ gradient: [{ fromM: 0, toM: 1000, value: 20 }] }), unit(), 10);
    const down = computeBraking(flat({ gradient: [{ fromM: 0, toM: 1000, value: -20 }] }), unit(), 10);
    const off = computeBraking(flat({ gradient: [{ fromM: 0, toM: 1000, value: -20 }] }), unit({ gradientCorrection: false }), 10);
    expect(up.keyPoints.ebStopDistanceM).toBeCloseTo(400 / (2 * (1 + G * 0.02)), 0);
    expect(down.keyPoints.ebStopDistanceM).toBeCloseTo(400 / (2 * (1 - G * 0.02)), 0);
    expect(off.keyPoints.ebStopDistanceM).toBeCloseTo(200, 1);
    const steep = computeBraking(flat({ gradient: [{ fromM: 0, toM: 1000, value: -120 }] }), unit({ aBrake: 1 }), 10);
    expect(steep.noBrakeAtM.length).toBeGreaterThan(0);
  });

  it('λ model: base deceleration 0.0075·λ + 0.076, reduced above 100 km/h; service = ratio × EB', () => {
    const p = presetParams('passenger');
    expect(emergencyDecel({ ...p, lambda: 100 }, 80)).toBeCloseTo(0.826, 6);
    expect(emergencyDecel({ ...p, lambda: 100 }, 120)).toBeCloseTo(0.826 * 0.93, 6);
    expect(emergencyDecel({ ...p, lambda: 100 }, 150)).toBeCloseTo(0.826 * 0.86, 6);
    expect(serviceDecel({ ...p, lambda: 100 }, 80)).toBeCloseTo(0.826 * p.serviceRatio, 6);
    expect(emergencyDecel(presetParams('etcs'), 150)).toBe(0.7);
  });

  it('curve order before the EoA: indication ≤ permitted ≤ SBI ≤ EBI; MRSP caps the permitted speed', () => {
    const r = computeBraking(flat({ eoaM: 900 }), presetParams('etcs'), 10);
    for (const q of r.samples.filter((x) => x.s <= 900)) {
      expect(q.v.indication!).toBeLessThanOrEqual(q.v.permitted! + 1e-9);
      expect(q.v.permitted!).toBeLessThanOrEqual(q.v.sbi! + 1e-9);
      expect(q.v.sbi!).toBeLessThanOrEqual(q.v.ebi! + 1e-9);
      expect(q.v.permitted!).toBeLessThanOrEqual(q.v.mrsp! + 1e-9);
    }
    const start = r.samples[0].v;
    expect(start.permitted).toBe(72);
    expect(start.ebi).toBeCloseTo(72 + 7.5, 6);
  });

  it('an MRSP decrease is a target: the permitted speed drops before it', () => {
    const r = computeBraking(flat({ ssp: [{ fromM: 0, toM: 500, value: 100 }, { fromM: 500, toM: 1000, value: 40 }] }), unit(), 10);
    const at480 = r.samples.find((s) => s.s === 480)!;
    expect(at480.v.mrsp).toBe(100);
    expect(at480.v.permitted!).toBeLessThan(60);
    expect(r.samples.find((s) => s.s === 600)!.v.permitted).toBe(40);
  });

  it('release speed vs overlap: needed overlap and the highest release speed (closed form)', () => {
    const p = unit({ tTraction: 1, tBe: 1, releaseKmh: 30 });
    const r = computeBraking(flat({ eoaM: 900, svlM: 1000 }), p, 10);
    const v = 30 / 3.6;
    expect(r.keyPoints.overlapNeededM).toBeCloseTo((v * v) / 2 + 2 * v, 0);
    // v²/2 + 2v = 100 -> v = −2 + √204
    expect(r.keyPoints.maxReleaseKmh).toBeCloseTo((-2 + Math.sqrt(204)) * 3.6, 0);
    expect(r.keyPoints.releaseKmh).toBe(30);
    // the permitted speed does not fall below the release speed before the EoA
    expect(r.samples.find((s) => s.s === 890)!.v.permitted).toBe(30);
  });
});

describe('train parameters', () => {
  it('presets, parsing (invalid values fall back), custom', () => {
    expect(presetParams('freight').vMaxKmh).toBe(100);
    expect(parseTrainParams('')).toBeNull();
    expect(parseTrainParams('{')).toBeNull();
    const p = normalizeTrainParams({ preset: 'freight', vMaxKmh: 9999, tBe: '5,5' });
    expect([p.preset, p.vMaxKmh, p.tBe]).toEqual(['freight', 100, 5.5]);
    expect(normalizeTrainParams({ vMaxKmh: 120 }).preset).toBe('custom');
  });

  it('stored on the diagram root (rdTrainParams), one undoable edit', () => {
    const model = new GraphDataModel();
    expect(readTrainParams(model)).toBeNull();
    expect(setTrainParams(model, presetParams('passenger'))).toBe(true);
    expect(readRootAttribute(model, TRAIN_PARAMS_ATTR)).toContain('"preset":"passenger"');
    expect(readTrainParams(model)?.lambda).toBe(150);
    expect(setTrainParams(model, presetParams('passenger'))).toBe(false);
  });
});

describe('analysis warnings', () => {
  const profile = (over: Partial<SpeedProfile> = {}): SpeedProfile => ({
    routes: ['R1', 'R2'],
    from: 'S1',
    to: 'S3',
    title: 'R1 → R2',
    eoaM: 1000,
    svlM: 1050,
    overlapM: 50,
    overlapSections: ['TC9'],
    prevSignal: { id: 'S2', m: 600 },
    ssp: [{ fromM: 0, toM: 1050, value: 160, source: 'drawing', ref: 'T1' }],
    gradient: [{ fromM: 0, toM: 1050, value: 0, source: 'drawing', ref: 'T1' }],
    markers: [],
    km: [],
    approximate: false,
    warnings: [],
    ...over,
  });

  it('indication before the previous signal, overlap too short for the release speed, cannot stop at line speed', () => {
    const a = analyseSpeedProfile(profile(), { ...presetParams('etcs'), releaseKmh: 40 });
    expect(a.warnings.map((w) => w.kind).sort()).toEqual(['cannot-stop', 'indication-before-signal', 'overlap-short']);
    expect(a.warnings.find((w) => w.kind === 'indication-before-signal')!.message).toMatch(/before the previous signal S2/);
  });

  it('a slow train on a long path has no warnings', () => {
    const a = analyseSpeedProfile(profile({ ssp: [{ fromM: 0, toM: 1050, value: 30, source: 'drawing', ref: 'T1' }], prevSignal: { id: 'S2', m: 100 } }), { ...presetParams('etcs'), releaseKmh: 10 });
    expect(a.warnings).toEqual([]);
  });
});
