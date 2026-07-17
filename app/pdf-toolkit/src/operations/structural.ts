import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';
import { loadPdf, savePdf } from '../adapters/pdfLib.js';
import { ResultBuilder, OpError, type OperationResult } from '../util/result.js';
import { parsePageRange, parsePageOrder } from '../util/pagerange.js';

/**
 * Structural engine — merge, split, page extraction, deletion, reordering,
 * rotation. Preserves page dimensions, vector graphics, and text layers by
 * copying pages natively (never rasterizing).
 *
 * Known limitation (surfaced as a warning): document outlines/bookmarks and
 * file attachments are not carried over by pdf-lib page copies.
 */

function warnIfBookmarksLost(doc: PDFDocument, rb: ResultBuilder): void {
  try {
    if (doc.catalog.has(PDFName.of('Outlines'))) {
      rb.warn('Source document has bookmarks/outlines that are not preserved by this operation.');
    }
  } catch {
    /* best-effort */
  }
}

export async function mergePdfs(inputs: string[], output: string): Promise<OperationResult> {
  const rb = new ResultBuilder('merge', inputs).engine('pdf-lib');
  if (inputs.length < 2) throw new OpError('Merge requires at least two input files.', 'BAD_ARGS');
  const out = await PDFDocument.create();
  let total = 0;
  for (const input of inputs) {
    const src = await loadPdf(input, rb);
    warnIfBookmarksLost(src, rb);
    const pages = await out.copyPages(src, src.getPageIndices());
    for (const page of pages) out.addPage(page);
    total += pages.length;
    rb.step({ type: 'append', file: basename(input), pages: pages.length });
  }
  const bytes = await savePdf(out, output);
  return rb.done(output, `Merged ${inputs.length} documents (${total} pages) into ${basename(output)}.`, {
    inputs: inputs.length,
    pages: total,
    outputSizeBytes: bytes,
  });
}

export interface SplitResult {
  files: { file: string; pages: number[] }[];
}

export async function splitPdf(input: string, rangesExpr: string, outputDir: string): Promise<OperationResult<SplitResult>> {
  const rb = new ResultBuilder('split', [input]).engine('pdf-lib');
  const src = await loadPdf(input, rb);
  warnIfBookmarksLost(src, rb);
  const pageCount = src.getPageCount();
  // Split ranges are comma-separated groups: "1-5,6-10,11-20" -> three files.
  const groups = rangesExpr.split(';').length > 1 ? rangesExpr.split(';') : splitIntoGroups(rangesExpr);
  await mkdir(outputDir, { recursive: true });
  const files: { file: string; pages: number[] }[] = [];
  const stem = basename(input).replace(/\.pdf$/i, '');
  for (let i = 0; i < groups.length; i++) {
    const pages = parsePageRange(groups[i], pageCount);
    const part = await PDFDocument.create();
    const copied = await part.copyPages(src, pages.map((p) => p - 1));
    for (const page of copied) part.addPage(page);
    const name = join(outputDir, `${stem}-part${i + 1}.pdf`);
    await savePdf(part, name);
    files.push({ file: name, pages });
    rb.step({ type: 'split_part', file: basename(name), pages: pages.length });
  }
  return rb.done(outputDir, `Split ${basename(input)} into ${files.length} part(s) in ${outputDir}.`, { files });
}

/**
 * "1-5,6-10,11-20" is ambiguous: commas separate both pages and parts.
 * Convention: semicolons separate parts; when only commas are used, treat
 * hyphenated groups as part boundaries (matching the memo's examples).
 */
function splitIntoGroups(expr: string): string[] {
  const tokens = expr.split(',').map((t) => t.trim()).filter(Boolean);
  if (tokens.every((t) => t.includes('-'))) return tokens;
  // Mixed or single tokens: one part containing the whole expression.
  return [expr];
}

export async function extractPages(input: string, pagesExpr: string, output: string): Promise<OperationResult> {
  const rb = new ResultBuilder('extract-pages', [input]).engine('pdf-lib');
  const src = await loadPdf(input, rb);
  const pages = parsePageRange(pagesExpr, src.getPageCount());
  warnIfBookmarksLost(src, rb);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, pages.map((p) => p - 1));
  for (const page of copied) out.addPage(page);
  await savePdf(out, output);
  rb.step({ type: 'extract_pages', pages });
  return rb.done(output, `Extracted ${pages.length} page(s) (${pagesExpr}) from ${basename(input)}.`, {
    pages,
    pageCount: pages.length,
  });
}

export async function deletePages(input: string, pagesExpr: string, output: string): Promise<OperationResult> {
  const rb = new ResultBuilder('delete-pages', [input]).engine('pdf-lib');
  const src = await loadPdf(input, rb);
  warnIfBookmarksLost(src, rb);
  const pageCount = src.getPageCount();
  const toDelete = new Set(parsePageRange(pagesExpr, pageCount));
  if (toDelete.size >= pageCount) {
    throw new OpError('Cannot delete every page of a document.', 'BAD_PAGE_RANGE');
  }
  const keep: number[] = [];
  for (let p = 1; p <= pageCount; p++) if (!toDelete.has(p)) keep.push(p - 1);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, keep);
  for (const page of copied) out.addPage(page);
  await savePdf(out, output);
  rb.step({ type: 'delete_pages', pages: [...toDelete].sort((a, b) => a - b) });
  return rb.done(output, `Deleted ${toDelete.size} page(s) from ${basename(input)}; ${keep.length} remain.`, {
    deleted: [...toDelete].sort((a, b) => a - b),
    remaining: keep.length,
  });
}

export async function reorderPages(input: string, orderExpr: string, output: string): Promise<OperationResult> {
  const rb = new ResultBuilder('reorder', [input]).engine('pdf-lib');
  const src = await loadPdf(input, rb);
  warnIfBookmarksLost(src, rb);
  const order = parsePageOrder(orderExpr, src.getPageCount());
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, order.map((p) => p - 1));
  for (const page of copied) out.addPage(page);
  await savePdf(out, output);
  rb.step({ type: 'reorder', order });
  return rb.done(output, `Reordered ${order.length} page(s) of ${basename(input)} as "${orderExpr}".`, { order });
}

export async function rotatePages(
  input: string,
  pagesExpr: string | undefined,
  degreesValue: number,
  output: string,
): Promise<OperationResult> {
  const rb = new ResultBuilder('rotate', [input]).engine('pdf-lib');
  if (![0, 90, 180, 270].includes(degreesValue)) {
    throw new OpError('Rotation must be one of 0, 90, 180, 270 degrees.', 'BAD_ARGS');
  }
  const doc = await loadPdf(input, rb);
  const pages = parsePageRange(pagesExpr, doc.getPageCount());
  for (const p of pages) {
    const page = doc.getPage(p - 1);
    const current = page.getRotation().angle;
    page.setRotation(degrees((current + degreesValue) % 360));
  }
  await savePdf(doc, output);
  rb.step({ type: 'rotate', pages, degrees: degreesValue });
  return rb.done(output, `Rotated ${pages.length} page(s) of ${basename(input)} by ${degreesValue}°.`, {
    pages,
    degrees: degreesValue,
  });
}
