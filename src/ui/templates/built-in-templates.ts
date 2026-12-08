/**
 * @file built-in-templates.ts
 * @brief Every built-in template group of the Templates tab and the AI tools: the ERTMS templates (scenario
 *        diagrams of public/libraries/ertms.xml) and the "ETCS – SUBSET-026 rozdz. 5" procedures
 *        (public/templates/subset-026). The SUBSET-026 group failing to load leaves the ERTMS one.
 */
import { reportLoadFailure } from '../../core/load-failure';
import { loadErtmsTemplates } from '../drawio-palette/ertms-source';
import { loadSubset026Templates } from './s026-templates';
import type { DiagramTemplate } from './template-types';

export async function loadBuiltInTemplates(baseUrl: string = import.meta.env.BASE_URL): Promise<DiagramTemplate[]> {
  const [ertms, s026] = await Promise.all([
    loadErtmsTemplates(baseUrl),
    loadSubset026Templates(baseUrl).catch((err: unknown) => {
      reportLoadFailure('error', 'templates', 'SUBSET-026 templates failed to load', err);
      return [];
    }),
  ]);
  return [...ertms, ...s026];
}
