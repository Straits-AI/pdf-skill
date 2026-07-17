import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pdfToImages } from '../adapters/poppler.js';
import { ResultBuilder, type OperationResult } from '../util/result.js';
import { parsePageRange } from '../util/pagerange.js';
import { pdfInfo } from '../adapters/poppler.js';

/**
 * Rendering engine — exports PDF pages as images for visual validation,
 * preview generation, and agent-side coordinate inference.
 */

export interface RenderCliOptions {
  pages?: string;
  format?: 'png' | 'jpeg';
  resolution?: number;
  password?: string;
  outputDir: string;
}

export async function renderPages(input: string, opts: RenderCliOptions): Promise<OperationResult> {
  const rb = new ResultBuilder('to-image', [input]).engine('poppler');
  const info = await pdfInfo(input, opts.password);
  const pageCount = info.pages ?? 0;
  const pages = parsePageRange(opts.pages, pageCount);
  await mkdir(opts.outputDir, { recursive: true });
  const stem = basename(input).replace(/\.pdf$/i, '');
  const files = await pdfToImages(input, join(opts.outputDir, stem), {
    pages,
    format: opts.format ?? 'png',
    resolution: opts.resolution ?? 150,
    password: opts.password,
  });
  rb.step({ type: 'render', pages: pages.length, format: opts.format ?? 'png', resolution: opts.resolution ?? 150 });
  return rb.done(opts.outputDir, `Rendered ${files.length} page image(s) from ${basename(input)} into ${opts.outputDir}.`, {
    files,
  });
}
