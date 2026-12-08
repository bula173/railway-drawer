/**
 * @file names.ts
 * @brief Names of the guided workflows (skills): MCP prompts, the get_skill tool's enum and the
 *        Claude Code skill files. Kept apart from the content so tool-defs.ts stays small.
 */
export const SKILL_NAMES = [
  'draw-station',
  'draw-line-section',
  'etcs-l2-section',
  'build-scenario',
  'etcs-train-movement-scenario',
  'subset026-procedure-scenario',
  'scenario-from-description',
  'interlocking-review',
  'uml-message-flow',
  'pkp-numbering',
] as const;

export type SkillName = (typeof SKILL_NAMES)[number];

/** Resource ids (URI railway-drawer://docs/<id>). */
export const RESOURCE_IDS = ['railway-script', 'symbols', 'glossary', 'etcs-glossary', 'lessons'] as const;
export type ResourceId = (typeof RESOURCE_IDS)[number];
export const RESOURCE_URI_PREFIX = 'railway-drawer://docs/';
