/**
 * @file target.ts
 * @brief What the AI tools operate on: one diagram tab (its graph, undo history, Railway Script
 *        store and session) plus optional services (shape catalogue, templates, image rendering,
 *        downloads, new tabs). The app builds one from the active tab (app-target.ts); tests build
 *        one from a test graph. Keeping this an interface makes the tools testable in jsdom and lets
 *        the shape catalogue grow (feature/all-shapes) without touching the tools.
 */
import type { Graph, GraphDataModel } from '@maxgraph/core';
import type { PaletteEntry } from '../drawio-shapes/palettes';
import type { RailwayScriptStore } from '../railway-script/script-store';
import type { ApplyOutcome, SessionStatus } from '../railway-script/session';
import type { ScenarioSet } from '../scenarios/scenario-model';
import type { DiagramTemplate } from '../ui/templates/template-types';

/** The part of ScriptSession the tools use. */
export interface AiScriptSession {
  apply(): Promise<ApplyOutcome>;
  status(): SessionStatus;
  isDirty(): boolean;
}

/** One shape of the catalogue: a palette entry plus where it comes from. */
export interface CatalogShape {
  /** Stable name for add_shapes (`<palette>-<index>-<slug>` = the palette entry id). */
  name: string;
  title: string;
  /** Palette / library title ("General", "ERTMS", "My library"...). */
  palette: string;
  /** Library id: ertms, etcs-extra, rail-pl, track-layout, general, misc, …, user:<id> (default: slug of `palette`). */
  library?: string;
  entry: PaletteEntry;
}

/**
 * Shape catalogue. Tolerant on purpose: any source that can list palette entries can back it
 * (draw.io palettes, ERTMS library, user libraries, palettes added later).
 */
export interface ShapeCatalog {
  /** Every shape (loads lazily; may be slow the first time). */
  all(): Promise<CatalogShape[]>;
}

/** One drawing page (draw.io `<diagram>`) of the tab; index 0 = the main page (Railway Script, scenarios). */
export interface AiPage {
  index: number;
  id: string;
  name: string;
  shown: boolean;
}

/** The drawing pages of the tab. Page operations are not undoable (showing a page clears the undo history). */
export interface AiPages {
  list(): AiPage[];
  shownIndex(): number;
  /** Adds an empty page after the last one; resolves its index. */
  add(name: string): number;
  rename(index: number, name: string): void;
  /** Shows page `index` in the tab's graph (the graph object stays the same). */
  show(index: number): Promise<void>;
  remove(index: number): Promise<void>;
}

/** One diagram tab of the app (a project of its own). */
export interface AiTab {
  id: string;
  name: string;
  active: boolean;
}

/** The app's diagram tabs. Selecting / creating a tab makes it the target of the next tool calls. */
export interface AiTabs {
  list(): AiTab[];
  /** Opens a blank tab named `name` (tab label and project name) and makes it active. */
  create(name: string): AiTab;
  /** Renames a tab (label and project name: Save / Export file name, title bar). */
  rename(id: string, name: string): void;
  select(id: string): void;
}

export interface AiTarget {
  /** Graph of the tab the tools act on. */
  readonly graph: Graph;
  /** Tab / project name. */
  tabName(): string;
  readonly scriptStore: RailwayScriptStore;
  /** The tab's Railway Script session (one per tab; created on demand). */
  scriptSession(): Promise<AiScriptSession>;
  undo(): void;
  canUndo(): boolean;
  /** The edit undo() would undo next (turn undo checks it is the AI's own edit). */
  nextUndoEdit?(): object | null;
  /** draw.io `<mxGraphModel>` of the tab. */
  modelXml(): string;
  /** The tab as a `.drawio` file (`<mxfile>`). */
  projectXml(): string;
  catalog?: ShapeCatalog;
  templates?(): Promise<DiagramTemplate[]>;
  /** Opens a template as a new tab (and makes it active); returns the tab name. */
  openTemplateInNewTab?(template: DiagramTemplate): string | Promise<string>;
  /** PNG (base64, no data: prefix) of a model XML. */
  renderPng?(modelXml: string): Promise<string>;
  /** SVG document text of a model XML. */
  renderSvg?(modelXml: string): Promise<string>;
  /** Saves a file in the user's browser. */
  download?(name: string, content: string | Blob, mime: string): void;
  /** An off-screen read-only graph on `model` (configured like the tab graphs) for snapshots; destroyed by the caller. */
  scratchGraph?(model: GraphDataModel): Graph;
  /** The tab's scenarios (the Scenarios panel's store); missing = scenarios not available. */
  scenarios?(): ScenarioSet;
  /** Called after a tool changed the scenarios (the app writes the tab cache at once). */
  scenariosChanged?(): void;
  /** Opens the read-only scenario view at step `index` (0-based) for the user. */
  showScenario?(scenarioId: string, index: number): void;
  /** Builds a scenario document and saves it in the user's browser; resolves the file name (and the document, when available). */
  exportScenario?(
    scenarioId: string,
    format: ScenarioExportFormat,
    options: { orientation?: 'portrait' | 'landscape'; showChanges?: boolean }
  ): Promise<string | { fileName: string; blob: Blob }>;
  /** Print sheets (src/print): title block / revisions / sheet setup of the shown page; resolves what is set now. */
  setTitleBlock?(input: Record<string, unknown>): Promise<object>;
  /** Drawing pages of the tab; missing = one page only (headless mode). */
  pages?: AiPages;
  /** The app's diagram tabs; missing = this tab only (headless mode). */
  tabs?: AiTabs;
  /** Saves the sheets PDF (1-based page numbers; all when empty) in the user's browser. */
  exportSheets?(pages: number[]): Promise<{ fileName: string; sheets: number }>;
  /** Saves the design report PDF (src/ui/design-report) in the user's browser. */
  /** Review comments and statuses of the tab (src/ui/review/ai-review.ts; changes are one undo step each). */
  review?: {
    list(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    addComment(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    setStatus(input: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
  exportDesignReport?(sections: string[], lang?: 'pl' | 'en'): Promise<{ fileName: string; pages: number; contents: Array<{ number: string; title: string; page: number }> }>;
}

export type ScenarioExportFormat = 'html' | 'pdf' | 'slides';
