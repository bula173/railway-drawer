/**
 * @file test-spec-files.ts
 * @brief A test specification as a file: XLSX (summary + sheet per test case), CSV, Markdown or PDF.
 *        The XLSX writer and the PDF modules are loaded on demand (this module is itself lazy).
 */
import type { TestSpec } from './test-spec';
import { testSpecCsv, testSpecFileName, testSpecMarkdown, testSpecTables } from './test-spec-export';
import type { TestSpecPdfDeps } from './test-spec-pdf';

export type TestSpecFormat = 'xlsx' | 'csv' | 'md' | 'pdf';
export const TEST_SPEC_FORMATS: readonly TestSpecFormat[] = ['xlsx', 'csv', 'md', 'pdf'];

const MIME: Record<TestSpecFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv;charset=utf-8',
  md: 'text/markdown;charset=utf-8',
  pdf: 'application/pdf',
};

export async function buildTestSpecFile(spec: TestSpec, format: TestSpecFormat, pdfDeps: TestSpecPdfDeps = {}): Promise<{ blob: Blob; fileName: string }> {
  const fileName = testSpecFileName(spec.diagramName, format);
  if (format === 'xlsx') {
    const { buildXlsx } = await import('../railway/xlsx');
    return { blob: new Blob([buildXlsx(testSpecTables(spec)) as BlobPart], { type: MIME.xlsx }), fileName };
  }
  if (format === 'csv') return { blob: new Blob([testSpecCsv(spec)], { type: MIME.csv }), fileName };
  if (format === 'md') return { blob: new Blob([testSpecMarkdown(spec)], { type: MIME.md }), fileName };
  const { buildTestSpecPdf } = await import('./test-spec-pdf');
  return { blob: new Blob([await buildTestSpecPdf(spec, pdfDeps)], { type: MIME.pdf }), fileName };
}
