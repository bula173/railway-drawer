/**
 * @file built-in-templates.ts
 * @brief Every built-in template group of the Templates tab and the AI tools: the ERTMS templates (scenario
 *        diagrams of public/libraries/ertms.xml) and the "ETCS – SUBSET-026 rozdz. 5" procedures
 *        (public/templates/subset-026). The SUBSET-026 group failing to load leaves the ERTMS one. Loaded on
 *        first use (not part of the main chunk), with "Open as new diagram" for templates with a project file.
 */
import type { Graph } from '@maxgraph/core';
import { reportLoadFailure } from '../../core/load-failure';
import { zoomRailwayDrawing } from '../railway-zoom';
import { loadErtmsTemplates } from '../drawio-palette/ertms-source';
import { loadSubset026Templates } from './s026-templates';
import { openTemplateAsNewDiagram } from './template-actions';
import type { TemplateTabHost } from './template-actions';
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

/** The part of TabManager that opening a whole template project needs. */
export interface TemplateProjectTabHost extends TemplateTabHost {
  createTab(name: string): ReturnType<TemplateTabHost['createTab']> & {
    saveLoadController: { loadProjectXml(xml: string, sourceName: string, opts?: { quiet?: boolean }): Promise<void> };
  };
}

/**
 * "Open as new diagram" for every template: one with a project file (`loadProject`: pages, scenario steps)
 * is fetched and opened like File > Open, the others as openTemplateAsNewDiagram. Resolves with the tab id.
 */
export async function openTemplateInNewTab(host: TemplateProjectTabHost, template: DiagramTemplate): Promise<string> {
  if (!template.loadProject) return openTemplateAsNewDiagram(host, template);
  const xml = await template.loadProject();
  const tab = host.createTab(template.name);
  try {
    await tab.saveLoadController.loadProjectXml(xml, `${template.name}.drawio`, { quiet: true });
  } catch (err) {
    host.closeTab(tab.id);
    throw err;
  }
  tab.document.setProjectName?.(template.name);
  host.switchTab(tab.id);
  const graph = (tab as { graph?: Graph }).graph;
  if (graph) zoomRailwayDrawing(graph);
  return tab.id;
}
