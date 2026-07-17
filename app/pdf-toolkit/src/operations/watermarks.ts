import { basename } from 'node:path';
import { degrees } from 'pdf-lib';
import { loadPdf, savePdf, resolveFont, needsCustomFont } from '../adapters/pdfLib.js';
import { ResultBuilder, OpError, type OperationResult } from '../util/result.js';
import { parsePageRange } from '../util/pagerange.js';
import { parseColor } from '../util/units.js';

/**
 * Watermark and stamp engine. Supports text/image watermarks with opacity,
 * rotation, tiling, per-page ranges, and common presets. Watermarks are drawn
 * as overlays; pdf-lib cannot paint *below* existing content, so the engine
 * defaults to low opacity to keep underlying text readable.
 */

export const STAMP_PRESETS: Record<string, { color: string; opacity: number }> = {
  DRAFT: { color: '#9e9e9e', opacity: 0.18 },
  CONFIDENTIAL: { color: '#b71c1c', opacity: 0.15 },
  'INTERNAL USE ONLY': { color: '#e65100', opacity: 0.15 },
  COPY: { color: '#9e9e9e', opacity: 0.18 },
  VOID: { color: '#b71c1c', opacity: 0.2 },
  APPROVED: { color: '#1b5e20', opacity: 0.25 },
  REJECTED: { color: '#b71c1c', opacity: 0.25 },
};

export interface WatermarkOptions {
  text?: string;
  preset?: string; // DRAFT | CONFIDENTIAL | ... (see STAMP_PRESETS)
  pages?: string;
  opacity?: number;
  rotation?: number; // degrees, typically 45
  fontSize?: number;
  font?: string;
  fontFile?: string;
  color?: string;
  repeat?: boolean; // tile across the page
  spacing?: number; // pt between tiled copies
  output: string;
}

export async function watermark(input: string, opts: WatermarkOptions): Promise<OperationResult> {
  const rb = new ResultBuilder('watermark', [input]).engine('pdf-lib');
  let text = opts.text;
  let color = opts.color;
  let opacity = opts.opacity;
  if (opts.preset) {
    const key = opts.preset.toUpperCase();
    const preset = STAMP_PRESETS[key];
    if (!preset) {
      throw new OpError(
        `Unknown preset "${opts.preset}". Available: ${Object.keys(STAMP_PRESETS).join(', ')}.`,
        'BAD_PRESET',
      );
    }
    text = text ?? key;
    color = color ?? preset.color;
    opacity = opacity ?? preset.opacity;
  }
  if (!text) throw new OpError('Watermark requires --text or --preset.', 'BAD_ARGS');
  if (needsCustomFont(text) && !opts.fontFile) {
    throw new OpError(
      'Watermark text contains characters outside Latin-1. Pass --font-file with a TTF/OTF that covers them.',
      'FONT_REQUIRED',
    );
  }
  const doc = await loadPdf(input, rb);
  const pageCount = doc.getPageCount();
  const font = await resolveFont(doc, { font: opts.font ?? 'helvetica-bold', fontFile: opts.fontFile });
  const fontSize = opts.fontSize ?? 48;
  const rotation = opts.rotation ?? 45;
  const fillColor = parseColor(color ?? '#9e9e9e');
  const fillOpacity = opacity ?? 0.15;
  const pages = parsePageRange(opts.pages, pageCount);

  for (const p of pages) {
    const page = doc.getPage(p - 1);
    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(text, fontSize);
    if (opts.repeat) {
      const spacing = opts.spacing ?? 160;
      const stepX = textWidth + spacing;
      const stepY = fontSize + spacing;
      for (let y = -stepY; y < height + stepY; y += stepY) {
        for (let x = -stepX; x < width + stepX; x += stepX) {
          page.drawText(text, {
            x,
            y,
            size: fontSize,
            font,
            color: fillColor,
            opacity: fillOpacity,
            rotate: degrees(rotation),
          });
        }
      }
    } else {
      // pdf-lib rotates around the text origin; offset so the text's
      // midpoint lands on the page centre for any rotation angle.
      const rad = (rotation * Math.PI) / 180;
      page.drawText(text, {
        x: width / 2 - (textWidth / 2) * Math.cos(rad),
        y: height / 2 - (textWidth / 2) * Math.sin(rad),
        size: fontSize,
        font,
        color: fillColor,
        opacity: fillOpacity,
        rotate: degrees(rotation),
      });
    }
  }
  await savePdf(doc, opts.output);
  rb.step({ type: 'watermark', pages, text, repeat: opts.repeat ?? false });
  rb.warn('Watermark is an overlay, not redaction: underlying content remains extractable.');
  return rb.done(opts.output, `Applied watermark "${text}" to ${pages.length} page(s) of ${basename(input)}.`, {
    pages,
    text,
    opacity: fillOpacity,
    rotation,
  });
}

export async function stamp(
  input: string,
  opts: Omit<WatermarkOptions, 'preset'> & { preset: string },
): Promise<OperationResult> {
  const rb = new ResultBuilder('stamp', [input]).engine('pdf-lib');
  const result = await watermark(input, { ...opts, rotation: opts.rotation ?? -20, fontSize: opts.fontSize ?? 60 });
  return { ...result, operation: 'stamp', manifest: { ...result.manifest, operations: [{ type: 'stamp', preset: opts.preset }] } };
}
