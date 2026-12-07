/**
 * Speed profile (profile.ts, analysis.ts): section limits, gradients (sign in the travel
 * direction), chains, both directions, the track between two signals, ETCS packet 27 / 21
 * overriding the drawing, markers / km, missing data -> approximate warnings, the CSV tables.
 */
import { describe, expect, it } from 'vitest';
import { GraphDataModel } from '@maxgraph/core';
import { importDrawioXmlIntoModel } from '../../../services/drawio-xml';
import { buildSpeedProfile, kmAt, overlayStep } from '../profile';
import type { ProfileSelection, ProfileStep, SpeedProfile } from '../profile';
import { analyseSpeedProfile, curvesTable, profileTable } from '../analysis';
import { presetParams } from '../braking';
import { speedLayout } from './fixtures';
import type { SpeedLayoutOptions } from './fixtures';

function modelOf(opts: SpeedLayoutOptions = {}): GraphDataModel {
  const model = new GraphDataModel();
  importDrawioXmlIntoModel(speedLayout(opts), model);
  return model;
}

function profileOf(opts: SpeedLayoutOptions, sel: ProfileSelection): SpeedProfile {
  const res = buildSpeedProfile(modelOf(opts), sel);
  expect(res.error).toBeUndefined();
  return res.profile!;
}

const steps = (list: ProfileStep[]): string[] => list.map((s) => `${Math.round(s.fromM)}-${Math.round(s.toM)}:${s.value ?? '-'}${s.source === 'etcs' ? ' etcs' : ''}`);
const LIMITS: SpeedLayoutOptions = { tc: { TC1: 'rdSpeedLimit="100" rdGradient="5"', TC2: 'rdSpeedLimit="60" rdGradient="-3"', TC3: 'rdSpeedLimit="80" rdGradient="0"', TC4: 'rdSpeedLimit="40" rdGradient="10"' } };

describe('speed profile', () => {
  it('one route: section limits, gradients, EoA, overlap / SvL, markers', () => {
    const p = profileOf(LIMITS, { routes: ['R1'] });
    expect(p.title).toBe('R1');
    expect([p.from, p.to, p.eoaM, p.svlM, p.overlapM]).toEqual(['S1', 'S2', 400, 600, 200]);
    expect(p.overlapSections).toEqual(['TC3']);
    expect(steps(p.ssp)).toEqual(['0-200:100', '200-400:60', '400-600:80']);
    expect(steps(p.gradient)).toEqual(['0-200:5', '200-400:-3', '400-600:0']);
    expect(p.markers.map((m) => `${m.kind}:${m.id}@${Math.round(m.m)}`)).toEqual(['signal:S1@0', 'signal:S2@400', 'eoa:S2@400', 'signal:S3@600', 'svl:TC3@600']);
    expect(p.prevSignal).toEqual({ id: 'S1', m: 0 });
    expect(p.warnings).toEqual([]);
    expect(p.approximate).toBe(false);
  }, 30_000);

  it('a chain of routes: the overlap of the last one, the previous signal', () => {
    const p = profileOf(LIMITS, { routes: ['R1', 'R2'] });
    expect([p.eoaM, p.svlM, p.title]).toEqual([600, 800, 'R1 → R2']);
    expect(steps(p.ssp)).toEqual(['0-200:100', '200-400:60', '400-600:80', '600-800:40']);
    expect(p.prevSignal).toEqual({ id: 'S2', m: 400 });
    expect(buildSpeedProfile(modelOf(LIMITS), { routes: ['R2', 'R1'] }).error).toMatch(/consecutive/);
    expect(buildSpeedProfile(modelOf(LIMITS), { routes: ['R9'] }).error).toMatch(/R9/);
  }, 30_000);

  it('the reverse direction: gradients change sign, signals of the other direction are not markers', () => {
    const p = profileOf(LIMITS, { routes: ['RB'] });
    expect([p.from, p.to, p.eoaM, p.svlM]).toEqual(['S4R', 'S2R', 400, 600]);
    expect(steps(p.ssp)).toEqual(['0-200:40', '200-400:80', '400-600:60']);
    expect(steps(p.gradient)).toEqual(['0-200:-10', '200-400:0', '400-600:3']);
    expect(p.markers.filter((m) => m.kind === 'signal').map((m) => m.id)).toEqual(['S4R', 'S2R']);
  }, 30_000);

  it('the track between two signals (either order); the overlap is the next section', () => {
    const p = profileOf(LIMITS, { from: 'S3', to: 'S1' });
    expect([p.from, p.to, p.eoaM, p.svlM, p.title]).toEqual(['S1', 'S3', 600, 800, 'S1 → S3']);
    expect(p.routes).toEqual([]);
    expect(buildSpeedProfile(modelOf(), {}).error).toMatch(/Choose a route/);
  }, 30_000);

  it('missing data: approximate warnings (max speed, level track, drawing units)', () => {
    const p = profileOf({ noLengths: true }, { routes: ['R1'] });
    expect(p.approximate).toBe(true);
    expect(p.warnings.join('\n')).toMatch(/drawing units/);
    expect(p.warnings.join('\n')).toMatch(/No speed limit .* 600 m/);
    expect(p.warnings.join('\n')).toMatch(/No gradient .* 600 m/);
    const a = analyseSpeedProfile(p, presetParams('passenger'));
    expect(a.braking.samples[0].v.mrsp).toBe(160);
  }, 30_000);

  it('km of positions and markers where the track has km', () => {
    const p = profileOf({ kmOnTc1: true }, { routes: ['R1'] });
    expect(kmAt(p, 100)).toBeCloseTo(12.1);
    expect(kmAt(p, 300)).toBeNull();
    expect(p.markers[0].km).toBeCloseTo(12.0);
  }, 30_000);

  it('ETCS packet 27 / 21 of a group on the path override the drawing in their direction', () => {
    const etcs = {
      v: 1,
      header: {},
      packets: [
        { nid: 27, vars: { Q_DIR: 1, Q_SCALE: 1, D_STATIC: 0, V_STATIC: 90, Q_FRONT: 0, steps: [{ D_STATIC: 150, V_STATIC: 50, Q_FRONT: 0 }, { D_STATIC: 100, V_STATIC: 'end', Q_FRONT: 0 }] } },
        { nid: 21, vars: { Q_DIR: 1, Q_SCALE: 1, D_GRADIENT: 0, Q_GDIR: 0, G_A: 4, steps: [{ D_GRADIENT: 200, Q_GDIR: 1, G_A: 'end' }] } },
      ],
    };
    const p = profileOf({ ...LIMITS, etcs }, { routes: ['R1'] });
    expect(steps(p.ssp)).toEqual(['0-100:100', '100-250:90 etcs', '250-350:50 etcs', '350-400:60', '400-600:80']);
    expect(steps(p.gradient)).toEqual(['0-100:5', '100-300:-4 etcs', '300-400:-3', '400-600:0']);
    expect(p.markers.find((m) => m.kind === 'baliseGroup')?.m).toBeCloseTo(100);
    // reverse travel: packets with Q_DIR nominal do not apply
    expect(steps(profileOf({ ...LIMITS, etcs }, { routes: ['RB'] }).ssp)).toEqual(['0-200:40', '200-400:80', '400-600:60']);
  }, 30_000);

  it('overlayStep replaces a range and merges equal neighbours', () => {
    const base: ProfileStep[] = [{ fromM: 0, toM: 100, value: 50, source: 'drawing', ref: 'A' }];
    expect(steps(overlayStep(base, { fromM: 20, toM: 40, value: 30, source: 'etcs', ref: 'B' }))).toEqual(['0-20:50', '20-40:30 etcs', '40-100:50']);
  });

  it('CSV tables: profile rows, key points, sampled curves', () => {
    const a = analyseSpeedProfile(profileOf(LIMITS, { routes: ['R1'] }), presetParams('etcs'));
    const t = profileTable(a);
    expect(t.columns[0]).toBe('table');
    expect(t.rows.filter((r) => r[0] === 'ssp')).toHaveLength(3);
    expect(t.rows.filter((r) => r[0] === 'marker').length).toBe(5);
    expect(t.rows.some((r) => r[0] === 'key' && r[8] === 'EBI')).toBe(true);
    const c = curvesTable(a);
    expect(c.columns).toEqual(['s_m', 'km', 'mrsp_kmh', 'ebd_kmh', 'ebi_kmh', 'sbd_kmh', 'sbi_kmh', 'warning_kmh', 'permitted_kmh', 'indication_kmh']);
    expect(c.rows[0][0]).toBe(0);
    expect(c.rows[c.rows.length - 1][0]).toBe(600);
  }, 30_000);
});
