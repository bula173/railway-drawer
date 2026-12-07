/**
 * @file ai-report.ts
 * @brief The AI tool `export_design_report` on a tab (src/ai/app-target.ts; input already checked
 *        against the tool schema in src/ai/tool-defs.ts).
 */
import { exportDesignReport } from './design-report';
import type { ReportSource } from './report-data';
import { DEFAULT_ORDER, enabledSections, normalizeChoice, type ReportSectionId } from './report-plan';

export async function aiExportDesignReport(
  source: ReportSource,
  sections: string[],
  lang?: 'pl' | 'en'
): Promise<{ fileName: string; pages: number; contents: Array<{ number: string; title: string; page: number }> }> {
  const known = new Set<string>(DEFAULT_ORDER);
  const wanted = [...new Set(sections.filter((s) => known.has(s)))] as ReportSectionId[];
  // given sections: exactly these, in this order (cover / contents stay first when chosen)
  const choice = wanted.length ? normalizeChoice({ order: wanted, disabled: DEFAULT_ORDER.filter((id) => !wanted.includes(id)) }) : normalizeChoice(null);
  const chosen = enabledSections(choice);
  if (!chosen.some((id) => id !== 'cover' && id !== 'toc')) throw new Error('choose at least one section besides cover and toc');
  const file = await exportDesignReport(source, { sections: chosen, lang: lang ?? source.document.titleBlock.get().lang });
  return { fileName: file.fileName, pages: file.pages, contents: file.toc.map((e) => ({ number: e.number, title: e.title, page: e.page })) };
}
