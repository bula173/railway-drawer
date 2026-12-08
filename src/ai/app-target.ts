/**
 * @file app-target.ts
 * @brief AiTarget of the running app: the ACTIVE diagram tab of the TabManager (resolved on every
 *        call, so a template opened as a new tab becomes the target of the next tool), the shape
 *        catalogue (draw.io palettes, ERTMS library, user libraries), templates (ERTMS + the
 *        user's), image rendering and downloads. Part of the lazy AI chunk.
 */
import { PALETTES, loadPalette } from '../drawio-shapes/palettes';
import { downloadBlob } from '../railway/install-railway-data';
import { installedScenarios } from '../scenarios/install-scenarios';
import { renderXmlToPngBlob, renderXmlToSvgDocument } from '../ui/diagram-image-export';
import { ertmsElementsPaletteDef, loadErtmsLibraryEntries } from '../ui/drawio-palette/ertms-source';
import { getDrawioPaletteEngine } from '../ui/drawio-palette/drawio-palette-view';
import { libraryToPaletteDef, readStoredLibraries } from '../ui/drawio-palette/library-adapter';
import { railwayLibrarySources } from '../ui/railway-libraries';
import { TemplateStore } from '../ui/templates/template-store';
import { openTemplateInNewTab } from '../ui/templates/template-actions';
import { loadBuiltInTemplates } from '../ui/templates/built-in-templates';
import type { DiagramTemplate } from '../ui/templates/template-types';
import type { TabData, TabManager } from '../ui/tabs';
import type { AiTarget, CatalogShape, ShapeCatalog } from './target';
import { Graph } from '@maxgraph/core';
import { setupGraph } from '../ui/setup-graph';

let catalogPromise: Promise<CatalogShape[]> | null = null;

/** Every shape of the app's palettes (loaded once per page). */
export const appShapeCatalog: ShapeCatalog = {
  all() {
    catalogPromise ??= (async () => {
      const out: CatalogShape[] = [];
      const add = (paletteTitle: string, library: string, entries: CatalogShape['entry'][]): void => {
        for (const entry of entries) out.push({ name: entry.id, title: entry.title, palette: paletteTitle, library, entry });
      };
      try {
        add('ERTMS', 'ertms', ertmsElementsPaletteDef(await loadErtmsLibraryEntries()).entries);
      } catch (error) {
        console.warn('[AI] ERTMS library not available', error);
      }
      // the railway libraries of the Shapes tab (ERTMS/ETCS extra, PKP PLK, Track layout)
      for (const source of railwayLibrarySources()) {
        try {
          add(source.title, source.id, (await source.load()).entries);
        } catch (error) {
          console.warn('[AI] railway library not available', source.id, error);
        }
      }
      for (const meta of PALETTES) {
        try {
          add(meta.title, meta.id, (await loadPalette(meta.id)).entries);
        } catch (error) {
          console.warn('[AI] palette not available', meta.id, error);
        }
      }
      for (const lib of readStoredLibraries()) {
        try {
          add(lib.title || 'Library', `user:${lib.id}`, libraryToPaletteDef(getDrawioPaletteEngine().parseMxLibrary(lib.text), { id: lib.id, title: lib.title || 'Library' }).entries);
        } catch {
          // a broken user library is skipped
        }
      }
      return out;
    })();
    catalogPromise.catch(() => {
      catalogPromise = null;
    });
    return catalogPromise;
  },
};

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Largest PNG side sent to the model (the API downsizes larger images anyway). */
const MAX_PNG_SCALE = 1;

export function tabTarget(tab: TabData, tabManager: TabManager): AiTarget {
  const doc = tab.document;
  return {
    graph: tab.graph,
    tabName: () => doc.getProjectName() || tab.name,
    scriptStore: doc.railwayScript,
    scriptSession: async () => (await import('../railway-script/script-ui')).ensureSession(tab),
    undo: () => tab.graphCommandService.undo(),
    canUndo: () => tab.graphCommandService.canUndo(),
    nextUndoEdit: () => tab.graphCommandService.nextUndoEdit(),
    modelXml: () => doc.serializeToXml(),
    projectXml: () => doc.getProjectXml(),
    catalog: appShapeCatalog,
    templates: async (): Promise<DiagramTemplate[]> => {
      let builtIn: DiagramTemplate[] = [];
      try {
        builtIn = await loadBuiltInTemplates();
      } catch (error) {
        console.warn('[AI] ERTMS templates not available', error);
      }
      return [...new TemplateStore().list(), ...builtIn];
    },
    openTemplateInNewTab: async (template) => {
      await openTemplateInNewTab(tabManager, template);
      return template.name;
    },
    renderPng: async (xml) => blobToBase64(await renderXmlToPngBlob(xml, { scale: MAX_PNG_SCALE, border: 10 })),
    renderSvg: (xml) => renderXmlToSvgDocument(xml, { border: 10 }),
    download: (name, content, mime) => downloadBlob(typeof content === 'string' ? new Blob([content], { type: mime }) : content, name),
    scenarios: () => doc.scenarios,
    scratchGraph: (model) => {
      const graph = new Graph(document.createElement('div'), model);
      setupGraph(graph, 'view');
      return graph;
    },
    // steps hold whole drawings: write the tab cache at once (like the Scenarios panel)
    scenariosChanged: () => {
      tabManager.flushCache();
    },
    showScenario: (scenarioId, index) => {
      const handle = installedScenarios();
      if (!handle) throw new Error('the scenario view is not available');
      if (!handle.viewer.open(tab.id, scenarioId, index)) throw new Error('the scenario could not be shown');
    },
    pages: {
      list: () => doc.listPages(),
      shownIndex: () => doc.shownPageIndex(),
      add: (name) => {
        const index = doc.addPage(name);
        tabManager.flushCache();
        return index;
      },
      rename: (index, name) => {
        doc.renamePage(index, name);
        tabManager.flushCache();
      },
      show: async (index) => {
        await doc.showPage(index);
        tabManager.flushCache();
      },
      remove: async (index) => {
        await doc.removePage(index);
        tabManager.flushCache();
      },
    },
    tabs: {
      list: () => tabManager.getAllTabs().map((t) => ({ id: t.id, name: t.name, active: t.id === tabManager.getActiveTab()?.id })),
      create: (name) => {
        const created = tabManager.createTab(name);
        created.document.setProjectName(name);
        tabManager.switchTab(created.id);
        tabManager.flushCache();
        return { id: created.id, name: created.name, active: true };
      },
      rename: (id, name) => {
        tabManager.renameTab(id, name);
        tabManager.flushCache();
      },
      select: (id) => {
        tabManager.switchTab(id);
        tabManager.flushCache();
      },
    },
    setTitleBlock: async (input) => (await import('../print/ui/ai-sheets')).aiSetTitleBlock(tab, input),
    exportSheets: async (pages) => (await import('../print/ui/ai-sheets')).aiExportSheets(tab, pages),
    review: {
      list: async (input) => (await import('../ui/review/ai-review')).aiListComments(tab, input),
      addComment: async (input) => (await import('../ui/review/ai-review')).aiAddComment(tab, input),
      setStatus: async (input) => (await import('../ui/review/ai-review')).aiSetReviewStatus(tab, input),
    },
    exportDesignReport: async (sections, lang) => (await import('../ui/design-report/ai-report')).aiExportDesignReport(tab, sections, lang),
    exportScenario: async (scenarioId, format, options) => {
      const handle = installedScenarios();
      if (!handle) throw new Error('scenario export is not available');
      return handle.exportScenarioFile(tab.id, scenarioId, format, options);
    },
  };
}

/** Target = the active tab at the time of each call. */
export function activeTabTarget(tabManager: TabManager): AiTarget | null {
  const tab = tabManager.getActiveTab();
  return tab ? tabTarget(tab, tabManager) : null;
}
