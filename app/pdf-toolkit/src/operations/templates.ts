import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve, dirname } from 'node:path';
import { degrees, type PDFPage, type PDFFont } from 'pdf-lib';
import QRCode from 'qrcode';
import bwipjs from 'bwip-js';
import { loadPdf, savePdf, resolveFont } from '../adapters/pdfLib.js';
import { ResultBuilder, OpError, type OperationResult } from '../util/result.js';
import { mmToPt, parseColor } from '../util/units.js';
import type { TemplateDefinition, TemplateField } from '../schemas/template.js';

/**
 * Template engine — reusable declarative field mappings over static PDFs.
 * Discover the layout once, save the JSON, reuse it indefinitely (memo §7.2).
 */

interface LoadedTemplate {
  def: TemplateDefinition;
  baseDir: string;
}

async function loadTemplate(templatePath: string): Promise<LoadedTemplate> {
  let def: TemplateDefinition;
  try {
    def = JSON.parse(await readFile(templatePath, 'utf8'));
  } catch (err) {
    throw new OpError(
      `Cannot parse template "${templatePath}": ${err instanceof Error ? err.message : err}`,
      'BAD_TEMPLATE',
    );
  }
  if (!def.templateId || !Array.isArray(def.fields)) {
    throw new OpError(`Template "${templatePath}" must contain "templateId" and a "fields" array.`, 'BAD_TEMPLATE');
  }
  return { def, baseDir: dirname(resolve(templatePath)) };
}

/** Interpolate {{key}} placeholders against the data row. */
function bind(template: string | undefined, data: Record<string, unknown>): string {
  if (template === undefined) return '';
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key: string) => {
    const value = data[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

export async function templateInspect(templatePath: string): Promise<OperationResult> {
  const rb = new ResultBuilder('template-inspect', [templatePath]);
  const { def } = await loadTemplate(templatePath);
  const summary = `Template "${def.templateId}" defines ${def.fields.length} field(s).`;
  rb.step({ type: 'template_inspect', fields: def.fields.length });
  return rb.done(undefined, summary, {
    templateId: def.templateId,
    basePdf: def.basePdf,
    fields: def.fields.map((f) => ({ name: f.name, type: f.type, page: f.page })),
  });
}

export interface TemplateFillOptions {
  dataPath?: string; // JSON object; omit to render placeholder preview
  output: string;
  inputPdf?: string; // overrides template.basePdf
}

export async function templateFill(templatePath: string, opts: TemplateFillOptions): Promise<OperationResult> {
  const rb = new ResultBuilder('template-fill', [templatePath]).engine('pdf-lib');
  const { def, baseDir } = await loadTemplate(templatePath);
  const basePdf = opts.inputPdf ?? (def.basePdf ? resolve(baseDir, def.basePdf) : undefined);
  if (!basePdf) {
    throw new OpError('No base PDF: pass an input file or set "basePdf" in the template.', 'BAD_TEMPLATE');
  }
  let data: Record<string, unknown> = {};
  if (opts.dataPath) {
    try {
      data = JSON.parse(await readFile(opts.dataPath, 'utf8'));
    } catch (err) {
      throw new OpError(`Cannot parse data file "${opts.dataPath}": ${err instanceof Error ? err.message : err}`, 'BAD_DATA');
    }
  } else {
    // Preview mode: show field names so layout can be verified visually.
    for (const field of def.fields) data[field.name] = `{${field.name}}`;
    rb.warn('Preview mode: rendering field names as placeholder values.');
  }

  const doc = await loadPdf(basePdf, rb);
  const rendered = await renderFields(doc, def.fields, data, rb);
  await savePdf(doc, opts.output);
  rb.step({ type: 'template_fill', template: def.templateId, fields: rendered });
  return rb.done(opts.output, `Filled ${rendered} template field(s) from "${def.templateId}" into ${basename(opts.output)}.`, {
    templateId: def.templateId,
    fieldsRendered: rendered,
  });
}

async function renderFields(
  doc: Awaited<ReturnType<typeof loadPdf>>,
  fields: TemplateField[],
  data: Record<string, unknown>,
  rb: ResultBuilder,
): Promise<number> {
  let rendered = 0;
  const fontCache = new Map<string, PDFFont>();
  for (const field of fields) {
    const pageIndex = field.page - 1;
    if (pageIndex < 0 || pageIndex >= doc.getPageCount()) {
      rb.warn(`Field "${field.name}": page ${field.page} does not exist (document has ${doc.getPageCount()} page(s)); skipped.`);
      continue;
    }
    const page = doc.getPage(pageIndex);
    const { height: pageHeight } = page.getSize();
    const rawValue = field.value !== undefined ? bind(field.value, data) : data[field.name];
    const value = rawValue === undefined || rawValue === null ? '' : String(rawValue);
    const x = mmToPt(field.x);
    const width = field.width !== undefined ? mmToPt(field.width) : undefined;
    const height = field.height !== undefined ? mmToPt(field.height) : undefined;
    // Convert top-left mm origin to bottom-left pt origin.
    const top = mmToPt(field.y);
    const boxHeight = height ?? mmToPt(field.size ?? 10);
    const yBottom = pageHeight - top - boxHeight;

    const opacity = field.opacity ?? 1;
    const color = parseColor(field.color);

    switch (field.type) {
      case 'text':
      case 'multiline-text':
      case 'date': {
        const fontKey = field.fontFile ?? field.font ?? 'helvetica';
        if (!fontCache.has(fontKey)) fontCache.set(fontKey, await resolveFont(doc, { font: field.font, fontFile: field.fontFile }));
        const font = fontCache.get(fontKey)!;
        let text = value;
        if (field.type === 'date') text = formatDate(value || new Date().toISOString(), field.dateFormat ?? 'YYYY-MM-DD');
        const fontSize = field.fontSize ?? 11;
        drawTextBlock(page, font, text, {
          x,
          yTop: pageHeight - top,
          width,
          height: boxHeight,
          fontSize,
          align: field.align ?? 'left',
          color,
          opacity,
          multiline: field.type === 'multiline-text',
          maxLines: field.maxLines,
          lineHeight: field.lineHeight ?? 1.2,
          overflow: field.overflow ?? (field.type === 'multiline-text' ? 'wrap' : 'shrink'),
          onOverflow: (msg) => rb.warn(`Field "${field.name}": ${msg}`),
        });
        break;
      }
      case 'image': {
        const imagePath = resolve(process.cwd(), bind(field.value, data) || String(rawValue ?? ''));
        let bytes: Buffer;
        try {
          bytes = await readFile(imagePath);
        } catch {
          rb.warn(`Field "${field.name}": image file not found: ${imagePath}; skipped.`);
          continue;
        }
        const embedded = /(\.png)$/i.test(imagePath) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const w = width ?? mmToPt(30);
        const h = height ?? (embedded.height / embedded.width) * w;
        page.drawImage(embedded, { x, y: pageHeight - top - h, width: w, height: h, opacity });
        break;
      }
      case 'qr': {
        const sizePt = mmToPt(field.size ?? field.width ?? 25);
        const png = await QRCode.toBuffer(value, { margin: 0, width: 512 });
        const img = await doc.embedPng(png);
        page.drawImage(img, { x, y: pageHeight - top - sizePt, width: sizePt, height: sizePt, opacity });
        break;
      }
      case 'barcode': {
        const sizeW = width ?? mmToPt(50);
        const sizeH = height ?? mmToPt(15);
        try {
          const png = await bwipjs.toBuffer({
            bcid: field.barcodeType ?? 'code128',
            text: value,
            scale: 3,
            includetext: false,
          });
          const img = await doc.embedPng(png);
          page.drawImage(img, { x, y: pageHeight - top - sizeH, width: sizeW, height: sizeH, opacity });
        } catch (err) {
          rb.warn(`Field "${field.name}": barcode generation failed: ${err instanceof Error ? err.message : err}`);
          continue;
        }
        break;
      }
      case 'checkmark': {
        const s = mmToPt(field.size ?? 5);
        const y = pageHeight - top - s;
        page.drawLine({ start: { x, y: y + s * 0.45 }, end: { x: x + s * 0.35, y }, thickness: s * 0.14, color, opacity });
        page.drawLine({ start: { x: x + s * 0.35, y }, end: { x: x + s, y: y + s }, thickness: s * 0.14, color, opacity });
        break;
      }
      case 'line': {
        const thickness = field.height ? mmToPt(field.height) : 0.8;
        page.drawLine({
          start: { x, y: pageHeight - top },
          end: { x: x + (width ?? mmToPt(40)), y: pageHeight - top },
          thickness,
          color,
          opacity,
        });
        break;
      }
      case 'rectangle': {
        page.drawRectangle({
          x,
          y: yBottom,
          width: width ?? mmToPt(20),
          height: boxHeight,
          borderColor: color,
          borderWidth: 1,
          opacity,
        });
        break;
      }
      default:
        rb.warn(`Field "${field.name}": unsupported type "${String(field.type)}"; skipped.`);
        continue;
    }
    rendered++;
  }
  return rendered;
}

function formatDate(value: string, format: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return format
    .replace(/YYYY/g, String(d.getFullYear()))
    .replace(/MM/g, pad(d.getMonth() + 1))
    .replace(/DD/g, pad(d.getDate()))
    .replace(/HH/g, pad(d.getHours()))
    .replace(/mm/g, pad(d.getMinutes()));
}

interface DrawTextBlockOptions {
  x: number;
  yTop: number; // pt, top edge of the text box (bottom-left origin space)
  width?: number;
  height: number;
  fontSize: number;
  align: 'left' | 'center' | 'right';
  color: ReturnType<typeof parseColor>;
  opacity: number;
  multiline: boolean;
  maxLines?: number;
  lineHeight: number;
  overflow: 'shrink' | 'wrap' | 'clip' | 'error';
  onOverflow: (msg: string) => void;
}

function drawTextBlock(page: PDFPage, font: PDFFont, text: string, opts: DrawTextBlockOptions): void {
  let fontSize = opts.fontSize;
  const boxWidth = opts.width;

  if (!opts.multiline && boxWidth) {
    const textWidth = font.widthOfTextAtSize(text, fontSize);
    if (textWidth > boxWidth) {
      if (opts.overflow === 'error') {
        opts.onOverflow(`text overflows its ${Math.round(boxWidth)}pt box and overflow=error.`);
        return;
      }
      if (opts.overflow === 'shrink') {
        const scale = boxWidth / textWidth;
        fontSize = Math.max(5, Math.floor(fontSize * scale * 10) / 10);
        if (fontSize <= 5.01) opts.onOverflow('text had to be shrunk to the 5pt floor; consider a wider box.');
      } else if (opts.overflow === 'clip') {
        opts.onOverflow('text exceeds its box and was clipped (overflow=clip).');
      }
    }
  }

  const lines: string[] = [];
  if (opts.multiline && boxWidth) {
    for (const rawLine of text.split('\n')) {
      lines.push(...wrapLine(font, rawLine, fontSize, boxWidth));
    }
  } else {
    lines.push(text);
  }
  const limited = opts.maxLines ? lines.slice(0, opts.maxLines) : lines;
  if (opts.maxLines && lines.length > opts.maxLines) {
    opts.onOverflow(`content exceeded maxLines=${opts.maxLines}; extra lines were dropped.`);
  }

  const lineStep = fontSize * opts.lineHeight;
  limited.forEach((line, i) => {
    const lineWidth = font.widthOfTextAtSize(line, fontSize);
    let x = opts.x;
    if (opts.align === 'center' && boxWidth) x = opts.x + (boxWidth - lineWidth) / 2;
    else if (opts.align === 'right' && boxWidth) x = opts.x + boxWidth - lineWidth;
    const baseline = opts.yTop - fontSize * 0.8 - i * lineStep;
    page.drawText(line, { x, y: baseline, size: fontSize, font, color: opts.color, opacity: opts.opacity });
  });
}

function wrapLine(font: PDFFont, line: string, fontSize: number, maxWidth: number): string[] {
  const words = line.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current === '' ? word : `${current} ${word}`;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current !== '') out.push(current);
      current = word;
    }
  }
  if (current !== '') out.push(current);
  return out.length > 0 ? out : [''];
}

// ---------------------------------------------------------------------------
// Batch generation
// ---------------------------------------------------------------------------

export interface BatchOptions {
  dataPath: string; // .json (array) | .jsonl | .csv
  outputDir: string;
  inputPdf?: string;
  namePattern?: string; // e.g. "certificate-{{name}}" (default: {stem}-{index})
}

export async function templateBatch(templatePath: string, opts: BatchOptions): Promise<OperationResult> {
  const rb = new ResultBuilder('template-batch', [templatePath, opts.dataPath]).engine('pdf-lib');
  const { def, baseDir } = await loadTemplate(templatePath);
  const basePdf = opts.inputPdf ?? (def.basePdf ? resolve(baseDir, def.basePdf) : undefined);
  if (!basePdf) throw new OpError('No base PDF: pass an input file or set "basePdf" in the template.', 'BAD_TEMPLATE');
  const rows = await readDataRows(opts.dataPath);
  if (rows.length === 0) throw new OpError(`Data file "${opts.dataPath}" contains no rows.`, 'BAD_DATA');
  await mkdir(opts.outputDir, { recursive: true });

  const succeeded: { row: number; file: string }[] = [];
  const failed: { row: number; error: string }[] = [];
  const stem = def.templateId.replace(/[^\w.-]+/g, '_');

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      const doc = await loadPdf(basePdf, i === 0 ? rb : undefined);
      await renderFields(doc, def.fields, row, new ResultBuilder('batch-row', []));
      const name = opts.namePattern
        ? bind(opts.namePattern, row).replace(/[\\/:*?"<>|]+/g, '_') || `${stem}-${i + 1}`
        : `${stem}-${i + 1}`;
      const file = join(opts.outputDir, `${name}.pdf`);
      await savePdf(doc, file);
      succeeded.push({ row: i + 1, file });
    } catch (err) {
      failed.push({ row: i + 1, error: err instanceof Error ? err.message : String(err) });
    }
  }

  const manifestPath = join(opts.outputDir, 'batch-manifest.json');
  await writeFile(
    manifestPath,
    JSON.stringify({ template: def.templateId, total: rows.length, succeeded, failed }, null, 2),
  );
  rb.step({ type: 'template_batch', total: rows.length, ok: succeeded.length, failed: failed.length });
  if (failed.length > 0) rb.warn(`${failed.length} row(s) failed; see batch-manifest.json for details.`);
  return rb.done(
    opts.outputDir,
    `Generated ${succeeded.length}/${rows.length} document(s) from template "${def.templateId}".`,
    { total: rows.length, succeeded, failed, manifest: manifestPath },
  );
}

async function readDataRows(dataPath: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(dataPath, 'utf8');
  if (/\.jsonl$/i.test(dataPath)) {
    return text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  }
  if (/\.csv$/i.test(dataPath)) return parseCsv(text);
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new OpError('JSON batch data must be an array of objects.', 'BAD_DATA');
  return parsed;
}

/** Minimal RFC-4180 CSV parser (quoted fields, embedded commas/newlines). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some((v) => v !== '')) rows.push(row);
  }
  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));
}

/** Rotation helper reused by overlays (kept local to avoid extra imports there). */
export { degrees };
