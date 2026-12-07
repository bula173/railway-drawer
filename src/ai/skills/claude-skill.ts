/**
 * @file claude-skill.ts
 * @brief The Claude Code skill "railway-drawer" (SKILL.md + one file per workflow and reference),
 *        generated from the same skills and resources as the MCP prompts; the MCP setup script
 *        (setup-script/generate.ts) writes it to ~/.claude/skills/railway-drawer/. Pure.
 */
import { SKILLS, renderSkill } from './index';
import { RESOURCES } from './resources';

export const CLAUDE_SKILL_NAME = 'railway-drawer';

export interface SkillFile {
  /** Relative path inside the skill folder (lowercase, a-z 0-9 - / . only). */
  path: string;
  /** Text ending with exactly one newline. */
  content: string;
}

const normalize = (text: string): string => `${text.replace(/\r\n/g, '\n').trimEnd()}\n`;

function skillMd(): string {
  const workflows = SKILLS.map((s) => `- [${s.title}](workflows/${s.name}.md) (${s.name}): ${s.description}`).join('\n');
  const references = RESOURCES.map((r) => `- [${r.title}](reference/${r.id}.md): ${r.description}`).join('\n');
  return `---
name: ${CLAUDE_SKILL_NAME}
description: Draw and check railway / ERTMS-ETCS schematics with the Railway Drawer MCP tools (servers railway-drawer or railway-drawer-local) - stations, line sections, ETCS Level 2 sections with balise data, operational and ETCS train-movement scenarios, SUBSET-026 procedures (Start of Mission, level transitions, handover...), interlocking reviews, UML message flows, PKP PLK numbering. Use when the user asks to draw, change or review a railway drawing or scenario in Railway Drawer.
---

# Railway Drawer

The Railway Drawer MCP tools act on the user's open diagram tab (remote server: the paired browser
tab; local server: the connected tab or a .drawio file). The same workflows are MCP prompts of the
server; this skill keeps them available offline.

## Rules
- Order of preference: templates (list_templates, insert_template), then the Railway Script
  (apply_railway_script: semantic layout in km; the app draws the standard symbols), then library
  shapes (search_shapes, add_shapes) only for what the script cannot express.
- Positions are km chainages; nominal direction = increasing km = left to right.
- Every drawing is verified three ways: check_drawing (data), check_layout (overlaps, labels,
  off-page) and export_drawing {"format": "png"} - look at the image.
- Pick the workflow below that matches the request and read it before the first tool call.

## Workflows
${workflows}

## Reference
${references}
`;
}

/** The files of the skill folder, SKILL.md first. */
export function claudeSkillFiles(): SkillFile[] {
  return [
    { path: 'SKILL.md', content: normalize(skillMd()) },
    ...SKILLS.map((s) => ({ path: `workflows/${s.name}.md`, content: normalize(renderSkill(s)) })),
    ...RESOURCES.map((r) => ({ path: `reference/${r.id}.md`, content: normalize(r.text()) })),
  ];
}
