import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { degrees } from 'pdf-lib';
import { loadPdf, savePdf, resolveFont, needsCustomFont } from '../adapters/pdfLib.js';
import { ResultBuilder, OpError, type OperationResult } from '../util/result.js';
import { parsePageRange } from '../util/pagerange.js';
import { parseColor } from '../util/units.js';

/**
 * Overlay engine — coordinate-aware insertion of new content onto existing
 * pages. Coordinates are PDF points with the native bottom-left origin.
 * For repeatable placements, prefer `pdf template` so the layout is saved
 * once and reused.
 */

export interface AddTextOptions {
  page: number;
  text: string;
  x: number;
  y: number;
  width?: number;
  align?: 'left' | 'center' | 'right';
  font?: string;
  fontFile?: string;
  fontSize?: number;
  color?: string;
  opacity?: number;
  rotation?: number;
  output: string;
}

export async function addText(input: string, opts: AddTextOptions): Promise<OperationResult> {
  const rb = new ResultBuilder('add-text', [input]).engine('pdf-lib');
  if (opts.rotation !== undefined && ![0, 90, 180, 270].includes(opts.rotation)) {
    throw new OpError('Text rotation must be one of 0, 90, 180, 270.', 'BAD_ARGS');
  }
  const doc = await loadPdf(input, rb);
  const pageCount = doc.getPageCount();
  if (opts.page < 1 || opts.page > pageCount) {
    throw new OpError(`Page ${opts.page} is out of range: document has ${pageCount} page(s).`, 'BAD_PAGE_RANGE');
  }
  if (!opts.fontFile && needsCustomFont(opts.text)) {
    throw new OpError(
      'Text contains characters outside the Latin-1 range. Pass --font-file with a TTF/OTF that covers them.',
      'FONT_REQUIRED',
    );
  }
  const font = await resolveFont(doc, { font: opts.font, fontFile: opts.fontFile });
  const page = doc.getPage(opts.page - 1);
  const size = opts.fontSize ?? 12;
  const color = parseColor(opts.color);
  let x = opts.x;
  if (opts.width && opts.align && opts.align !== 'left') {
    const textWidth = font.widthOfTextAtSize(opts.text, size);
    if (opts.align === 'center') x = opts.x + (opts.width - textWidth) / 2;
    else if (opts.align === 'right') x = opts.x + opts.width - textWidth;
  }
  page.drawText(opts.text, {
    x,
    y: opts.y,
    size,
    font,
    color,
    opacity: opts.opacity ?? 1,
    rotate: degrees(opts.rotation ?? 0),
  });
  await savePdf(doc, opts.output);
  rb.step({ type: 'add_text', page: opts.page, chars: opts.text.length });
  return rb.done(opts.output, `Added text to page ${opts.page} of ${basename(input)}.`, {
    page: opts.page,
    x,
    y: opts.y,
    fontSize: size,
  });
}

export interface AddImageOptions {
  page: number;
  image: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  opacity?: number;
  rotation?: number;
  output: string;
}

export async function addImage(input: string, opts: AddImageOptions): Promise<OperationResult> {
  const rb = new ResultBuilder('add-image', [input, opts.image]).engine('pdf-lib');
  const doc = await loadPdf(input, rb);
  const pageCount = doc.getPageCount();
  if (opts.page < 1 || opts.page > pageCount) {
    throw new OpError(`Page ${opts.page} is out of range: document has ${pageCount} page(s).`, 'BAD_PAGE_RANGE');
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(opts.image);
  } catch {
    throw new OpError(`Cannot read image "${opts.image}".`, 'INPUT_NOT_FOUND');
  }
  const ext = extname(opts.image).toLowerCase();
  const embedded = ext === '.png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  const width = opts.width ?? embedded.width;
  const height = opts.height ?? (embedded.height / embedded.width) * width;
  const page = doc.getPage(opts.page - 1);
  page.drawImage(embedded, {
    x: opts.x,
    y: opts.y,
    width,
    height,
    opacity: opts.opacity ?? 1,
    rotate: degrees(opts.rotation ?? 0),
  });
  await savePdf(doc, opts.output);
  rb.step({ type: 'add_image', page: opts.page, width, height });
  return rb.done(opts.output, `Added image to page ${opts.page} of ${basename(input)}.`, {
    page: opts.page,
    width,
    height,
  });
}

export interface AddShapeOptions {
  page: number;
  shape: 'rectangle' | 'line' | 'ellipse';
  x: number;
  y: number;
  width?: number;
  height?: number;
  x2?: number;
  y2?: number;
  color?: string;
  fillColor?: string;
  thickness?: number;
  opacity?: number;
  output: string;
}

export async function addShape(input: string, opts: AddShapeOptions): Promise<OperationResult> {
  const rb = new ResultBuilder('add-shape', [input]).engine('pdf-lib');
  const doc = await loadPdf(input, rb);
  const pageCount = doc.getPageCount();
  if (opts.page < 1 || opts.page > pageCount) {
    throw new OpError(`Page ${opts.page} is out of range: document has ${pageCount} page(s).`, 'BAD_PAGE_RANGE');
  }
  const page = doc.getPage(opts.page - 1);
  const color = parseColor(opts.color);
  const opacity = opts.opacity ?? 1;
  if (opts.shape === 'rectangle') {
    page.drawRectangle({
      x: opts.x,
      y: opts.y,
      width: opts.width ?? 50,
      height: opts.height ?? 20,
      borderColor: color,
      borderWidth: opts.thickness ?? 1,
      color: opts.fillColor ? parseColor(opts.fillColor) : undefined,
      opacity,
    });
  } else if (opts.shape === 'ellipse') {
    page.drawEllipse({
      x: opts.x,
      y: opts.y,
      xScale: opts.width ?? 50,
      yScale: opts.height ?? 20,
      borderColor: color,
      borderWidth: opts.thickness ?? 1,
      color: opts.fillColor ? parseColor(opts.fillColor) : undefined,
      opacity,
    });
  } else {
    page.drawLine({
      start: { x: opts.x, y: opts.y },
      end: { x: opts.x2 ?? opts.x + 50, y: opts.y2 ?? opts.y },
      thickness: opts.thickness ?? 1,
      color,
      opacity,
    });
  }
  await savePdf(doc, opts.output);
  rb.step({ type: 'add_shape', shape: opts.shape, page: opts.page });
  return rb.done(opts.output, `Added ${opts.shape} to page ${opts.page} of ${basename(input)}.`, { page: opts.page });
}

export { parsePageRange };
