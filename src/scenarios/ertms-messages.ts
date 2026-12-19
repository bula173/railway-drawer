/**
 * @file ertms-messages.ts
 * @brief ERTMS/ETCS radio messages and packets (SUBSET-026 chapter 8, baseline 3) by number: the scenario view
 *        explains a played sequence-diagram message ("M3", "Message 132", "P15") under its text, and the step
 *        editor's "ERTMS message" list inserts them. Pure data and lookups; loaded with the scenario motion
 *        chunk and on first use in the step editor (not in the main chunk).
 */

/** Direction of a message or packet: track to train (RBC/RIU/balise -> on-board) or train to track. */
export type ErtmsDirection = 'track-to-train' | 'train-to-track';

export interface ErtmsItem {
  /** M<nid> for a message, P<nid> for a packet. */
  code: string;
  nid: number;
  name: string;
  direction: ErtmsDirection;
}

const T2T: ErtmsDirection = 'track-to-train';
const TRAIN: ErtmsDirection = 'train-to-track';

/** Radio messages (SUBSET-026 8.8). */
export const ERTMS_MESSAGES: readonly ErtmsItem[] = (
  [
    [2, 'SR Authorisation', T2T],
    [3, 'Movement Authority', T2T],
    [6, 'Recognition of exit from TRIP mode', T2T],
    [8, 'Acknowledgement of Train Data', T2T],
    [9, 'Request to Shorten MA', T2T],
    [15, 'Conditional Emergency Stop', T2T],
    [16, 'Unconditional Emergency Stop', T2T],
    [18, 'Revocation of Emergency Stop', T2T],
    [24, 'General message', T2T],
    [27, 'SH Refused', T2T],
    [28, 'SH Authorised', T2T],
    [32, 'RBC/RIU System Version', T2T],
    [33, 'MA with Shifted Location Reference', T2T],
    [34, 'Track Ahead Free Request', T2T],
    [37, 'Infill MA', T2T],
    [38, 'Initiation of a communication session', T2T],
    [39, 'Acknowledgement of termination of a communication session', T2T],
    [40, 'Train Rejected', T2T],
    [41, 'Train Accepted', T2T],
    [43, 'SoM Position Report Confirmed by RBC', T2T],
    [45, 'Assignment of Coordinate System', T2T],
    [129, 'Validated Train Data', TRAIN],
    [130, 'Request for Shunting', TRAIN],
    [132, 'MA Request', TRAIN],
    [136, 'Train Position Report', TRAIN],
    [137, 'Request to Shorten MA is granted', TRAIN],
    [138, 'Request to Shorten MA is rejected', TRAIN],
    [146, 'Acknowledgement', TRAIN],
    [147, 'Acknowledgement of Emergency Stop', TRAIN],
    [149, 'Track Ahead Free Granted', TRAIN],
    [150, 'End of Mission', TRAIN],
    [153, 'Radio infill request', TRAIN],
    [154, 'No compatible version supported', TRAIN],
    [155, 'Initiation of a communication session', TRAIN],
    [156, 'Termination of a communication session', TRAIN],
    [157, 'SoM Position Report', TRAIN],
    [159, 'Session Established', TRAIN],
  ] as const
).map(([nid, name, direction]) => ({ code: `M${nid}`, nid, name, direction }));

/** Common packets (SUBSET-026 7.4), track to train and train to track (the numbers overlap). */
export const ERTMS_PACKETS: readonly ErtmsItem[] = (
  [
    [3, 'National Values', T2T],
    [5, 'Linking', T2T],
    [12, 'Level 1 Movement Authority', T2T],
    [15, 'Level 2/3 Movement Authority', T2T],
    [16, 'Repositioning Information', T2T],
    [21, 'Gradient Profile', T2T],
    [27, 'International Static Speed Profile', T2T],
    [41, 'Level Transition Order', T2T],
    [42, 'Session Management', T2T],
    [44, 'Data used by applications outside the ERTMS/ETCS system', T2T],
    [45, 'Radio Network registration', T2T],
    [46, 'Conditional Level Transition Order', T2T],
    [57, 'Movement Authority Request Parameters', T2T],
    [58, 'Position Report Parameters', T2T],
    [65, 'Temporary Speed Restriction', T2T],
    [66, 'Temporary Speed Restriction Revocation', T2T],
    [67, 'Track Condition Big Metal Masses', T2T],
    [68, 'Track Condition', T2T],
    [70, 'Route Suitability Data', T2T],
    [71, 'Adhesion Factor', T2T],
    [72, 'Packet for sending plain text messages', T2T],
    [79, 'Geographical Position Information', T2T],
    [80, 'Mode profile', T2T],
    [88, 'Level crossing information', T2T],
    [131, 'RBC transition order', T2T],
    [132, 'Danger for Shunting information', T2T],
    [136, 'Infill location reference', T2T],
    [137, 'Stop if in Staff Responsible', T2T],
    [255, 'End of Information', T2T],
    [0, 'Position Report', TRAIN],
    [1, 'Position Report based on two balise groups', TRAIN],
    [3, 'Onboard telephone numbers', TRAIN],
    [4, 'Error Reporting', TRAIN],
    [5, 'Train running number', TRAIN],
    [9, 'Level 2/3 transition information', TRAIN],
    [11, 'Validated train data', TRAIN],
  ] as const
).map(([nid, name, direction]) => ({ code: `P${nid}`, nid, name, direction }));

export function ertmsMessage(nid: number): ErtmsItem | undefined {
  return ERTMS_MESSAGES.find((m) => m.nid === nid);
}

/** A packet by number; `direction` picks between the overlapping track-to-train and train-to-track numbers. */
export function ertmsPacket(nid: number, direction: ErtmsDirection = T2T): ErtmsItem | undefined {
  return ERTMS_PACKETS.find((p) => p.nid === nid && p.direction === direction) ?? ERTMS_PACKETS.find((p) => p.nid === nid);
}

export interface DecodedMessage {
  message: ErtmsItem | null;
  packets: ErtmsItem[];
}

/**
 * The ERTMS message and packets a sequence-diagram label names: `M3`, `M 3`, `Msg 132`, `Message 136`,
 * `P15`, `Packet 21` (case ignored; a number not in the tables is skipped). `fromTrain`: the sender is the
 * train (on-board), which decides the overlapping packet numbers when the label names no message.
 */
export function decodeErtmsLabel(label: string, fromTrain?: boolean): DecodedMessage {
  let message: ErtmsItem | null = null;
  for (const m of label.matchAll(/\b(?:M|MSG|MESSAGE)\s?(\d{1,3})\b/gi)) {
    message = ertmsMessage(Number(m[1])) ?? null;
    if (message) break;
  }
  const direction: ErtmsDirection = message?.direction ?? (fromTrain ? TRAIN : T2T);
  const packets: ErtmsItem[] = [];
  for (const m of label.matchAll(/\b(?:P|PKT|PACKET)\s?(\d{1,3})\b/gi)) {
    const p = ertmsPacket(Number(m[1]), direction);
    if (p && !packets.includes(p)) packets.push(p);
  }
  return { message, packets };
}

/**
 * The explanation shown under a message on the drawing: the message name and the packet names that the label
 * does not already spell out; '' when the label names nothing known.
 */
export function explainErtmsLabel(label: string, fromTrain?: boolean): string {
  const { message, packets } = decodeErtmsLabel(label, fromTrain);
  const low = label.toLowerCase();
  const parts: string[] = [];
  if (message && !low.includes(message.name.toLowerCase())) parts.push(message.name);
  for (const p of packets) if (!low.includes(p.name.toLowerCase())) parts.push(`${p.code} ${p.name}`);
  return parts.join(' · ');
}

/** The participants a PlantUML sequence diagram declares (alias when given, else the name). */
function declaredParticipants(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/^\s*(?:participant|actor|boundary|control|entity|database|collections|queue)\s+("[^"]+"|\S+)(?:\s+as\s+(\S+))?/gim)) {
    out.push(m[2] ?? m[1].replace(/^"|"$/g, ''));
  }
  return out;
}

/**
 * Inserts a message line (`Train -> RBC : M132 MA Request`) into a PlantUML source: the sender and receiver
 * are the diagram's train and RBC participants (else `Train` / `RBC`, declared when the source is empty);
 * the line goes after the caret's line when the caret is inside the diagram, else before `@enduml`.
 */
export function insertErtmsMessage(source: string, caret: number, item: ErtmsItem): { text: string; caret: number } {
  const names = declaredParticipants(source);
  const train = names.find((n) => /obu|on-?board|evc|train|^tr\d*$/i.test(n)) ?? 'Train';
  const rbc = names.find((n) => /rbc|riu/i.test(n)) ?? 'RBC';
  const [from, to] = item.direction === TRAIN ? [train, rbc] : [rbc, train];
  const line = `${from} -> ${to} : ${item.code} ${item.name}`;
  if (!source.trim()) {
    const text = `@startuml\nparticipant ${train}\nparticipant ${rbc}\n${line}\n@enduml`;
    return { text, caret: text.lastIndexOf('\n') };
  }
  const end = source.search(/^\s*@enduml/im);
  let at: number;
  if (end >= 0 && caret > end) at = end;
  else {
    const nl = source.indexOf('\n', Math.min(caret, source.length));
    at = nl < 0 ? source.length : nl + 1;
  }
  const before = source.slice(0, at);
  const prefix = before === '' || before.endsWith('\n') ? '' : '\n';
  const text = `${before}${prefix}${line}\n${source.slice(at)}`;
  return { text, caret: at + prefix.length + line.length };
}
