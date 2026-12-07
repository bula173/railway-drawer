/**
 * @file speed-profile-tool.ts
 * @brief AI tool `get_speed_profile`: the speed / gradient profile of a route, a chain of routes
 *        or the track between two signals of the active tab with the simplified braking curves'
 *        key points and warnings (src/railway/speed-profile, docs/architecture/speed-profiles.md).
 *        Read-only.
 */
import { formatChainage } from '../railway/km';
import { analyseSpeedProfile } from '../railway/speed-profile/analysis';
import { CURVE_IDS, normalizeTrainParams, readTrainParams } from '../railway/speed-profile/braking';
import { buildSpeedProfile } from '../railway/speed-profile/profile';
import { collectObjects } from '../railway/validation';
import { fail, ok, validIdsText } from './tool-kit';
import type { Executor } from './tool-kit';

const r1 = (v: number): number | null => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

export const getSpeedProfile: Executor = async (target, input) => {
  const model = target.graph.getDataModel();
  const routes = Array.isArray(input.routes) ? (input.routes as string[]) : [];
  const built = buildSpeedProfile(model, { routes, from: typeof input.from === 'string' ? input.from : undefined, to: typeof input.to === 'string' ? input.to : undefined });
  if (!built.profile) {
    const objects = collectObjects(model);
    return fail(`${built.error ?? 'no profile'}; routes: ${validIdsText(objects, ['route'])}; signals: ${validIdsText(objects, ['signal'])}`);
  }
  const stored = readTrainParams(model);
  const train = input.train && typeof input.train === 'object' ? (input.train as Record<string, unknown>) : null;
  // a preset starts from its own values, other fields from the diagram's train
  const params = train ? normalizeTrainParams({ ...(train.preset ? {} : stored), ...train, preset: train.preset ?? 'custom' }) : stored ?? normalizeTrainParams({ preset: 'etcs' });
  const a = analyseSpeedProfile(built.profile, params);
  const p = a.profile;
  const k = a.braking.keyPoints;
  const km = (m: number | null): string | undefined => (m === null ? undefined : formatChainage(m));
  const result: Record<string, unknown> = {
    path: p.title,
    from: p.from,
    to: p.to,
    eoaM: r1(p.eoaM),
    svlM: r1(p.svlM),
    overlapM: r1(p.overlapM),
    overlapSections: p.overlapSections,
    approximate: p.approximate,
    ssp: p.ssp.map((s) => ({ fromM: r1(s.fromM), toM: r1(s.toM), kmh: s.value, source: s.source, ref: s.ref || undefined })),
    gradient: p.gradient.map((s) => ({ fromM: r1(s.fromM), toM: r1(s.toM), permille: s.value, source: s.source })),
    markers: p.markers.map((m) => ({ m: r1(m.m), km: km(m.km), kind: m.kind, id: m.id, label: m.label })),
    train: params,
    keyPoints: {
      lineSpeedKmh: r1(k.lineSpeedKmh),
      indicationM: r1(k.indicationM),
      permittedM: r1(k.permittedM),
      sbiM: r1(k.sbiM),
      ebiM: r1(k.ebiM),
      ebStopDistanceM: r1(k.ebStopDistanceM),
      releaseKmh: r1(k.releaseKmh),
      maxReleaseKmh: r1(k.maxReleaseKmh),
      overlapNeededM: r1(k.overlapNeededM),
    },
    warnings: [...a.warnings.map((w) => `${w.kind}: ${w.message}`), ...p.warnings],
    model: 'simplified ETCS-like braking model, not a certified SUBSET-026 §3.13 implementation',
  };
  const n = typeof input.curvePoints === 'number' ? Math.max(0, Math.min(200, Math.floor(input.curvePoints))) : 0;
  if (n > 0) {
    const samples = a.braking.samples;
    const every = Math.max(1, Math.ceil(samples.length / n));
    result.curves = samples
      .filter((_, i) => i % every === 0 || i === samples.length - 1)
      .map((q) => ({ s: r1(q.s), ...Object.fromEntries(CURVE_IDS.map((id) => [id, q.v[id] === null ? null : r1(q.v[id]!)])) }));
  }
  return ok(`Speed profile ${p.title}: EoA ${r1(p.eoaM)} m, SvL ${r1(p.svlM)} m, ${a.warnings.length} warning${a.warnings.length === 1 ? '' : 's'}`, result);
};
