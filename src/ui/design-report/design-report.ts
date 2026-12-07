/**
 * @file design-report.ts
 * @brief Builds the design report of a tab (collect the data, lay out the PDF) and saves it;
 *        shared by the dialog (design-report-dialog.ts) and the AI tool `export_design_report`.
 *        Loaded on first use.
 */
import { downloadBlob } from '../../railway/install-railway-data';
import { rasterizeSvgMarkup } from '../../scenarios/scenario-pdf';
import { renderXmlToSvgDocument } from '../diagram-image-export';
import { collectReportData, type ReportSource } from './report-data';
import { buildDesignReportPdf, type DesignReportDeps, type DesignReportResult } from './report-pdf';
import { reportFileName, type ReportLang, type ReportSectionId } from './report-plan';

export interface DesignReportRequest {
  /** Enabled sections in order. */
  sections: ReportSectionId[];
  lang: ReportLang;
  signal?: AbortSignal;
  onProgress?(done: number, total: number, label: string): void;
}

export interface DesignReportFile extends DesignReportResult {
  blob: Blob;
  fileName: string;
}

/** Test seam: replaces the default PDF dependencies. */
let depsOverride: Partial<DesignReportDeps> | null = null;
export function setDesignReportDeps(deps: Partial<DesignReportDeps> | null): void {
  depsOverride = deps;
}

export async function buildDesignReport(source: ReportSource, req: DesignReportRequest): Promise<DesignReportFile> {
  req.onProgress?.(0, 1, 'Collecting the data');
  const data = await collectReportData(source, new Set(req.sections), req.lang);
  const result = await buildDesignReportPdf(
    data,
    { sections: req.sections, signal: req.signal, onProgress: req.onProgress },
    { renderDrawingPng: async (xml) => rasterizeSvgMarkup(await renderXmlToSvgDocument(xml), 2), ...depsOverride }
  );
  return { ...result, blob: new Blob([result.bytes], { type: 'application/pdf' }), fileName: reportFileName(data.titleBlock.project || data.projectName, 'pdf') };
}

/** Builds and downloads the report. */
export async function exportDesignReport(source: ReportSource, req: DesignReportRequest): Promise<DesignReportFile> {
  const file = await buildDesignReport(source, req);
  downloadBlob(file.blob, file.fileName);
  return file;
}
