/**
 * @file types.ts
 * @brief Types of the guided workflows (skills/index.ts).
 */
import type { SkillName } from './names';

export interface SkillArg {
  name: string;
  description: string;
  required?: boolean;
}

/** One tool call of a worked example (checked by a unit test: the tool exists, the input is valid, it runs headless). */
export interface SkillCall {
  tool: string;
  input: Record<string, unknown>;
}

export interface Skill {
  name: SkillName;
  title: string;
  /** One line: when to use it (MCP prompt description). */
  description: string;
  args: SkillArg[];
  /** Markdown: data checklist, steps with the tool sequence, conventions. No backticks. */
  body: string;
  example: SkillCall[];
  exampleNote?: string;
  /** Further worked examples (variants; run headless by the same unit test). */
  moreExamples?: Array<{ title: string; note?: string; calls: SkillCall[] }>;
  /** Extra verification lines (Markdown list items numbered from 5). */
  verify?: string;
}
