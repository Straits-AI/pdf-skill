import { basename } from 'node:path';
import { loadPdf, savePdf, resolveFont, needsCustomFont } from '../adapters/pdfLib.js';
import { ResultBuilder, type OperationResult } from '../util/result.js';
import { parsePageRange, parseOptionalPages } from '../util/pagerange.js';
import { parseColor } from '../util/units.js';

/**
 * Header/footer engine — static text plus dynamic tokens per page.
 *
 * Supported tokens: {page} {total} {title} {filename} {date} {version}
 */

export interface HeaderFooterOptions {
  left?: string;
  center?: string;
  right?: string;
  pages?: string; // page range expression
  excludePages?: string;
  differentFirstPage?: string; // header/footer text for page 1 (replaces all three slots)
  font?: string;
  fontFile?: string;
  fontSize?: number;
  color?: string;
  opacity?: number;
  margin?: number; // pt from page edge, default 36 (0.5in)
  title?: string;
  version?: string;
  output: string;
}

type Kind = 'header' | 'footer';

export async function headerFooter(input: string, kind: Kind, opts: HeaderFooterOptions): Promise<OperationResult> {
  const rb = new ResultBuilder(kind, [input]).engine('pdf-lib');
  const doc = await loadPdf(input, rb);
  const pageCount = doc.getPageCount();
  const font = await resolveFont(doc, { font: opts.font, fontFile: opts.fontFile });
  const fontSize = opts.fontSize ?? 9;
  const color = parseColor(opts.color, parseColor('gray'));
  const margin = opts.margin ?? 36;
  const opacity = opts.opacity ?? 1;

  const targetPages = parsePageRange(opts.pages, pageCount);
  const excluded = parseOptionalPages(opts.excludePages, pageCount);
  const filename = basename(input);

  let applied = 0;
  for (const pageNumber of targetPages) {
    if (excluded.has(pageNumber)) continue;
    const page = doc.getPage(pageNumber - 1);
    const { width, height } = page.getSize();
    const tokens: Record<string, string> = {
      page: String(pageNumber),
      total: String(pageCount),
      title: opts.title ?? doc.getTitle() ?? '',
      filename,
      date: new Date().toISOString().slice(0, 10),
      version: opts.version ?? '',
    };
    const render = (template: string | undefined): string | undefined =>
      template === undefined ? undefined : template.replace(/\{(\w+)\}/g, (_, k: string) => tokens[k] ?? '');

    if (pageNumber === 1 && opts.differentFirstPage !== undefined) {
      const text = render(opts.differentFirstPage) ?? '';
      drawSlot(page, font, text, width / 2 - font.widthOfTextAtSize(text, fontSize) / 2, kind, height, margin, fontSize, color, opacity);
      applied++;
      continue;
    }

    const slots: Array<[string | undefined, (tw: number) => number]> = [
      [render(opts.left), () => margin],
      [render(opts.center), (tw) => width / 2 - tw / 2],
      [render(opts.right), (tw) => width - margin - tw],
    ];
    for (const [text, xOf] of slots) {
      if (!text) continue;
      if (needsCustomFont(text) && !opts.fontFile) {
        rb.warn(`Text "${text}" needs a custom font; pass --font-file. Slot skipped.`);
        continue;
      }
      const tw = font.widthOfTextAtSize(text, fontSize);
      drawSlot(page, font, text, xOf(tw), kind, height, margin, fontSize, color, opacity);
    }
    applied++;
  }

  await savePdf(doc, opts.output);
  rb.step({ type: kind === 'header' ? 'add_header' : 'add_footer', pages: applied });
  return rb.done(opts.output, `Added ${kind} to ${applied} page(s) of ${basename(input)}.`, { pages: applied });
}

function drawSlot(
  page: { drawText: (t: string, o: Record<string, unknown>) => void },
  font: never,
  text: string,
  x: number,
  kind: Kind,
  pageHeight: number,
  margin: number,
  fontSize: number,
  color: unknown,
  opacity: number,
): void {
  const y = kind === 'header' ? pageHeight - margin - fontSize * 0.2 : margin - fontSize * 0.6;
  page.drawText(text, { x, y, size: fontSize, font, color, opacity } as never);
}

export async function pageNumber(
  input: string,
  opts: Omit<HeaderFooterOptions, 'center'> & { format?: string; position?: 'left' | 'center' | 'right' },
): Promise<OperationResult> {
  const format = opts.format ?? 'Page {page} of {total}';
  const position = opts.position ?? 'center';
  return headerFooter(input, 'footer', {
    ...opts,
    left: position === 'left' ? format : undefined,
    center: position === 'center' ? format : undefined,
    right: position === 'right' ? format : undefined,
  });
}
