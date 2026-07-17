import { writeFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pdfToText, pdfAttachments, pdfExtractImages, pdfInfo } from '../adapters/poppler.js';
import { ResultBuilder, OpError, type OperationResult } from '../util/result.js';
import { parsePageRange } from '../util/pagerange.js';

/**
 * Extraction engine — text (plain/Markdown/JSON) and embedded assets.
 * OCR is only needed when the inspector reports scanned pages; this engine
 * never silently OCRs (the OCR engine owns that decision).
 */

export interface ExtractOptions {
  format?: 'text' | 'markdown' | 'json';
  pages?: string;
  includePageMarkers?: boolean;
  password?: string;
  output?: string;
}

export interface ExtractedPage {
  page: number;
  text: string;
  charCount: number;
}

export async function extractText(input: string, opts: ExtractOptions): Promise<OperationResult> {
  const rb = new ResultBuilder('extract', [input]).engine('poppler');
  const format = opts.format ?? 'text';
  const info = await pdfInfo(input, opts.password);
  const pageCount = info.pages ?? 0;
  if (pageCount === 0) throw new OpError('Could not determine page count for extraction.', 'OPEN_FAILED');
  const pages = parsePageRange(opts.pages, pageCount);

  const extracted: ExtractedPage[] = [];
  for (const p of pages) {
    const text = await pdfToText(input, { page: p, layout: format === 'text', password: opts.password });
    extracted.push({ page: p, text: text.trim(), charCount: text.replace(/\s+/g, '').length });
  }
  const emptyPages = extracted.filter((e) => e.charCount < 20).map((e) => e.page);
  if (emptyPages.length > 0) {
    rb.warn(
      `Page(s) ${emptyPages.join(', ')} yielded almost no text. If they are scans, run OCR (roadmap) rather than assuming they are empty.`,
    );
  }

  let payload: string;
  if (format === 'json') {
    payload = JSON.stringify({ file: basename(input), pages: extracted }, null, 2);
  } else if (format === 'markdown') {
    payload = extracted
      .map((e) => (opts.includePageMarkers !== false ? `## Page ${e.page}\n\n${e.text}\n` : `${e.text}\n`))
      .join('\n');
  } else {
    payload = extracted.map((e) => e.text).join('\n\n');
  }

  if (opts.output) await writeFile(opts.output, payload, 'utf8');
  rb.step({ type: 'extract', format, pages: pages.length });
  const totalChars = extracted.reduce((n, e) => n + e.charCount, 0);
  return rb.done(opts.output, `Extracted ${totalChars} character(s) from ${pages.length} page(s) of ${basename(input)} as ${format}.`, {
    format,
    pages: extracted.map((e) => ({ page: e.page, charCount: e.charCount })),
    ...(opts.output ? {} : { text: payload }),
  });
}

export async function extractImages(input: string, outputDir: string, password?: string): Promise<OperationResult> {
  const rb = new ResultBuilder('extract-images', [input]).engine('poppler');
  await mkdir(outputDir, { recursive: true });
  const files = await pdfExtractImages(input, join(outputDir, 'img'), password);
  rb.step({ type: 'extract_images', count: files.length });
  if (files.length === 0) rb.warn('No embedded raster images found.');
  return rb.done(outputDir, `Extracted ${files.length} image(s) from ${basename(input)} into ${outputDir}.`, { files });
}

export async function extractAttachments(input: string, outputDir: string, password?: string): Promise<OperationResult> {
  const rb = new ResultBuilder('extract-attachments', [input]).engine('poppler');
  const names = await pdfAttachments(input, password);
  await mkdir(outputDir, { recursive: true });
  if (names.length === 0) {
    rb.warn('No embedded attachments found.');
    return rb.done(outputDir, `No embedded attachments in ${basename(input)}.`, { files: [] });
  }
  const { run } = await import('../adapters/proc.js');
  const args = ['-saveall', '-o', outputDir];
  if (password !== undefined) args.push('-upw', password);
  args.push(input);
  await run('pdfdetach', args, { secrets: password !== undefined ? [password] : [] });
  rb.step({ type: 'extract_attachments', count: names.length });
  return rb.done(outputDir, `Extracted ${names.length} attachment(s) from ${basename(input)} into ${outputDir}.`, {
    files: names.map((n) => join(outputDir, n)),
  });
}
