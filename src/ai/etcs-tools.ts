/**
 * @file etcs-tools.ts
 * @brief AI tools for the ETCS balise data (docs/architecture/etcs-data.md): get_balise_data
 *        (groups with header context, packets, validation, telegram sizes), set_balise_packets
 *        (the input schema in tool-defs.ts plus the packet schema validation of etcs-data.ts;
 *        refused while it has errors; one undo step) and recompute_balise_data (values from the
 *        drawing, mismatches with hand-set values; `apply` stores them, one undo step).
 */
import type { EtcsBlock, EtcsGroupData, EtcsPacket } from '../railway/etcs/etcs-data';
import { buildTelegrams, cloneEtcsData, withDefaults, emptyEtcsData, normalizeEtcsData, serializeEtcsData, setEtcsData, validateEtcsData } from '../railway/etcs/etcs-data';
import type { EtcsEnv, GroupInfo } from '../railway/etcs/etcs-compute';
import { etcsEnvFromModel } from '../railway/etcs/etcs-compute';
import { recomputeGroup } from '../railway/etcs/etcs-recompute';
import { getPacketDef, itemKey } from '../railway/etcs/etcs-schema';
import type { PacketItem } from '../railway/etcs/etcs-schema';
import { sortedGroups } from '../railway/etcs/etcs-export';
import { fail, ok } from './tool-kit';
import type { Executor } from './tool-kit';

function findGroup(env: EtcsEnv, id: string): GroupInfo {
  const key = id.trim().toUpperCase();
  const g = env.groups.find((x) => x.o.id.toUpperCase() === key);
  if (!g) fail(`no balise group "${id}"; balise groups: ${env.groups.map((x) => x.o.id).filter(Boolean).join(', ') || 'none'}`);
  return g!;
}

function describeGroup(g: GroupInfo, withPackets: boolean): Record<string, unknown> {
  const problems = [...g.parseProblems, ...(g.data ? validateEtcsData(g.data, g.ctx) : [])];
  return {
    id: g.o.id,
    nidC: g.ctx.nidC,
    nidBg: g.ctx.nidBg,
    balises: g.ctx.nTotal + 1,
    orientation: g.orientation,
    km: g.o.values.km || null,
    track: g.o.values.trackId || null,
    hasData: !!g.data,
    ...(g.data
      ? {
          header: g.data.header,
          packets: withPackets ? g.data.packets : g.data.packets.map((p) => ({ nid: p.nid, name: getPacketDef(p.nid)?.name.en ?? 'unknown' })),
          ...(g.data.balises ? { baliseHeaders: g.data.balises } : {}),
          telegramBits: buildTelegrams(g.data, g.ctx).map((t) => t.bits),
        }
      : {}),
    problems: problems.slice(0, 30).map((p) => `${p.severity}: ${p.message}`),
  };
}

export const getBaliseData: Executor = async (target, input) => {
  const env = etcsEnvFromModel(target.graph.getDataModel());
  if (typeof input.group === 'string' && input.group.trim()) {
    const g = findGroup(env, input.group);
    return ok(`Balise group ${g.o.id}: ${g.data ? `${g.data.packets.length} packet(s)` : 'no ETCS data'}`, describeGroup(g, true));
  }
  const groups = sortedGroups(env).map((g) => describeGroup(g, false));
  return ok(`${env.groups.length} balise group(s), ${env.groups.filter((g) => g.data).length} with ETCS data`, { groups });
};

/** Keys of the variables of a packet layout level (conditions included, iterations not). */
function flatKeys(items: PacketItem[], out = new Set<string>()): Set<string> {
  for (const it of items) {
    if ('v' in it) out.add(itemKey(it));
    else if ('if' in it) flatKeys(it.items, out);
  }
  return out;
}

/**
 * Multi-iteration packets (41, 46, 79, 80 ...) carry the first iteration flat in vars and the
 * further ones in the array (`profiles`, `levels`, ...). Every iteration written in the array (none
 * flat) is accepted too: the first entry moves into vars (an explicit N_ITER is lowered by one).
 * Returns a note when it moved one.
 */
export function flattenFirstIteration(packet: EtcsPacket): string | null {
  const def = getPacketDef(packet.nid);
  if (!def) return null;
  for (const it of def.items) {
    if (!('iter' in it)) continue;
    const entries = packet.vars[it.iter];
    if (!Array.isArray(entries) || entries.length === 0) continue;
    const own = [...flatKeys(it.items)];
    const top = flatKeys(def.items);
    if (!own.every((k) => top.has(k)) || own.some((k) => packet.vars[k] !== undefined)) continue;
    const [first, ...rest] = entries;
    const vars: EtcsBlock = { ...packet.vars, ...first, [it.iter]: rest };
    for (const counter of [`${it.iter}_N_ITER`, 'N_ITER']) {
      const n = Number(vars[counter]);
      if (vars[counter] !== undefined && n === entries.length) vars[counter] = rest.length;
    }
    packet.vars = vars;
    return `packet ${packet.nid}: the first of ${entries.length} ${it.iter} moved into vars (the first iteration is flat, further ones in ${it.iter})`;
  }
  return null;
}

/** The shape of a multi-iteration packet, for error messages. */
function iterationHint(nid: number): string | null {
  const def = getPacketDef(nid);
  const it = def?.items.find((x): x is Extract<PacketItem, { iter: string }> => 'iter' in x);
  if (!def || !it) return null;
  const keys = [...flatKeys(it.items)].join(', ');
  return `packet ${nid}: the first iteration is flat in vars (${keys}), further ones in vars.${it.iter} = [{${keys}}, ...]`;
}

export const setBalisePackets: Executor = async (target, input) => {
  const model = target.graph.getDataModel();
  const env = etcsEnvFromModel(model);
  const g = findGroup(env, String(input.group));
  const mode = input.mode === 'append' ? 'append' : 'replace';
  const base = mode === 'append' && g.data ? cloneEtcsData(g.data) : g.data ? { ...cloneEtcsData(g.data), packets: [] as EtcsPacket[] } : emptyEtcsData();
  const incoming = normalizeEtcsData({ header: input.header ?? {}, packets: input.packets ?? [], balises: input.baliseHeaders });
  const notes = incoming.data.packets.map(flattenFirstIteration).filter((n): n is string => n !== null);
  const data: EtcsGroupData = {
    ...base,
    header: { ...base.header, ...(input.header ? incoming.data.header : {}) },
    packets: [...base.packets, ...incoming.data.packets.map(withDefaults)],
    ...(input.baliseHeaders ? { balises: incoming.data.balises } : {}),
  };
  const errors = [...incoming.problems, ...validateEtcsData(data, g.ctx)].filter((p) => p.severity === 'error');
  if (errors.length > 0) {
    const hints = [...new Set(incoming.data.packets.map((p) => p.nid))].map(iterationHint).filter((h): h is string => h !== null);
    fail(`ETCS data of ${g.o.id} not stored, ${errors.length} error(s): ${errors.slice(0, 8).map((p) => p.message).join('; ')}${hints.length > 0 ? `. Shape: ${hints.join('; ')}` : ''}`);
  }
  const before = g.data ? serializeEtcsData(g.data) : '';
  if (serializeEtcsData(data) !== before) setEtcsData(model, [g.o.cell], data);
  const warnings = validateEtcsData(data, g.ctx).filter((p) => p.severity === 'warning');
  return ok(`Stored ${data.packets.length} packet(s) on ${g.o.id}`, { group: g.o.id, packets: data.packets.map((p) => p.nid), telegramBits: buildTelegrams(data, g.ctx).map((t) => t.bits), warnings: warnings.map((w) => w.message), ...(notes.length > 0 ? { notes } : {}) });
};

/** Variables recompute_balise_data computes per packet (left empty in created packets). */
const COMPUTED_VARS: Record<number, string[]> = {
  5: ['D_LINK', 'NID_BG', 'NID_C', 'Q_NEWCOUNTRY', 'Q_LINKORIENTATION', 'links'],
  12: ['L_ENDSECTION'],
  21: ['D_GRADIENT', 'Q_GDIR', 'G_A', 'steps'],
  27: ['D_STATIC', 'V_STATIC', 'steps', 'diff'],
};

export const recomputeBaliseData: Executor = async (target, input) => {
  const model = target.graph.getDataModel();
  const env = etcsEnvFromModel(model);
  const create = Array.isArray(input.create) ? (input.create as number[]) : [];
  const groups = typeof input.group === 'string' && input.group.trim() ? [findGroup(env, input.group)] : env.groups.filter((g) => g.data || create.length > 0);
  const results: Array<Record<string, unknown>> = [];
  const updates = new Map<string, EtcsGroupData>();
  for (const g of groups) {
    // `create`: packets the group lacks start empty (direction of the group, metre scale) and get
    // every value from the drawing below
    let data = g.data;
    const missing = create.filter((nid) => !(data?.packets ?? []).some((p) => p.nid === nid));
    if (missing.length > 0) {
      const base = data ? cloneEtcsData(data) : emptyEtcsData();
      const qDir = g.orientation === 'reverse' ? 0 : 1;
      // schema defaults for the rest, but not for what the drawing gives (a default there would count as "set by hand")
      base.packets.push(
        ...missing.map((nid) => {
          const p = withDefaults({ nid, vars: { Q_DIR: qDir, Q_SCALE: 1 } } as EtcsPacket);
          const vars = { ...p.vars };
          for (const k of COMPUTED_VARS[nid] ?? []) delete vars[k];
          return { ...p, vars } as EtcsPacket;
        })
      );
      data = base;
    }
    if (!data) {
      results.push({ group: g.o.id, note: 'no ETCS data: give create [5, 21, 27] (packets to create and fill) or store packets with set_balise_packets' });
      continue;
    }
    let r = recomputeGroup(env, g, data);
    // a created packet the drawing cannot complete (packet 5 of the last group: nothing ahead) is dropped
    const dropped: number[] = [];
    const whyDropped: string[] = [];
    if (missing.length > 0) {
      const errs = validateEtcsData(r.data, g.ctx).filter((p) => p.severity === 'error');
      const bad = new Set(
        errs
          .map((p) => /^Packet (\d+) \(/.exec(p.message)?.[1])
          .filter((n): n is string => !!n)
          .map((n) => r.data.packets[Number(n) - 1]?.nid)
          .filter((nid): nid is number => missing.includes(nid as number))
      );
      if (bad.size > 0) {
        data = { ...data, packets: data.packets.filter((p) => !(bad.has(p.nid) && missing.includes(p.nid))) };
        dropped.push(...bad);
        whyDropped.push(...errs.map((e) => e.message).slice(0, 4));
        r = recomputeGroup(env, g, data);
      }
    }
    if (!g.data && data.packets.length === 0) {
      results.push({ group: g.o.id, notCreated: dropped.map((n) => `packet ${n}: the drawing does not give its values`) });
      continue;
    }
    results.push({
      group: g.o.id,
      ...(missing.length > 0 ? { created: missing.filter((n) => !dropped.includes(n)) } : {}),
      ...(dropped.length > 0 ? { notCreated: dropped.map((n) => `packet ${n}: the drawing does not give all its values`), why: whyDropped } : {}),
      filled: r.filled.map((f) => `packet ${data!.packets[f.packet]?.nid}: ${f.path}`),
      mismatches: r.mismatches.map((m) => m.message),
      notes: r.notes,
      ...(input.apply === true ? {} : { computed: r.data.packets.map((p) => ({ nid: p.nid, vars: p.vars })) }),
    });
    const errors = validateEtcsData(r.data, g.ctx).filter((p) => p.severity === 'error');
    if (errors.length > 0) {
      results[results.length - 1].errors = errors.slice(0, 8).map((p) => p.message);
      results[results.length - 1].stored = false;
      continue;
    }
    if (!g.data || serializeEtcsData(r.data) !== serializeEtcsData(g.data)) updates.set(g.o.cellId, r.data);
  }
  if (input.apply === true && updates.size > 0) {
    const cells = groups.filter((g) => updates.has(g.o.cellId)).map((g) => g.o.cell);
    setEtcsData(model, cells, (cell) => updates.get(String(cell.getId())) ?? null);
  }
  if (groups.length === 0) {
    return ok('No balise group has ETCS data yet: nothing to recompute', {
      groups: [],
      hint: 'Recompute fills the packets a group has. To create them from the drawing: recompute_balise_data {"create": [5, 21, 27], "apply": true} (linking, gradient, static speed profile for every group), or store packets by hand with set_balise_packets.',
    });
  }
  return ok(`Recomputed ${groups.length} group(s)${input.apply === true ? `, ${updates.size} updated` : ' (not stored: apply=true stores them)'}`, { groups: results });
};
