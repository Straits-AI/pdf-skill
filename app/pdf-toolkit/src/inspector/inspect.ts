import { readFile } from 'node:fs/promises';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { pdfInfo, pdfToText, pdfFonts, pdfImages, pdfAttachments, type FontInfo } from '../adapters/poppler.js';
import { qpdfCheck } from '../adapters/qpdf.js';
import { hasDigitalSignature } from '../adapters/pdfLib.js';
import { ResultBuilder, OpError, type OperationResult } from '../util/result.js';

/**
 * Inspection engine — first-class capability. Every agent workflow should
 * begin here: the inspection report drives job classification, constraint
 * checks, and routing.
 */

export interface InspectOptions {
  password?: string;
  deep?: boolean; // run per-page text/image analysis for scan detection
}

export interface InspectionReport {
  file: string;
  fileSizeBytes: number;
  pages?: number;
  pageSizePt?: { width: number; height: number };
  pdfVersion?: string;
  encrypted: boolean;
  needsPassword: boolean;
  signed: boolean;
  formType: 'acroform' | 'xfa' | 'none' | 'unknown';
  formFields: number;
  formFieldNames?: string[];
  pageTypes?: { digital: number; scanned: number; empty: number };
  fonts?: FontInfo[];
  missingEmbeddedFonts?: string[];
  attachments?: string[];
  metadata?: Record<string, string | undefined>;
  structure?: { ok: boolean; warnings: string[]; errors: string[] };
  warnings: string[];
}

export async function inspectPdf(file: string, opts: InspectOptions = {}): Promise<OperationResult<InspectionReport>> {
  const rb = new ResultBuilder('inspect', [file]).engine('poppler').engine('qpdf').engine('pdf-lib');
  let fileSizeBytes: number;
  try {
    fileSizeBytes = (await stat(file)).size;
  } catch {
    throw new OpError(`Cannot read input file "${file}".`, 'INPUT_NOT_FOUND');
  }
  const report: InspectionReport = {
    file: basename(file),
    fileSizeBytes,
    encrypted: false,
    needsPassword: false,
    signed: false,
    formType: 'none',
    formFields: 0,
    warnings: [],
  };

  const bytes = await readFile(file);
  const rawText = bytes.toString('latin1');

  // --- Encryption & password state ---------------------------------------
  let info;
  try {
    info = await pdfInfo(file, opts.password);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/password|encrypted|incorrect/i.test(message)) {
      report.encrypted = true;
      report.needsPassword = true;
      report.warnings.push('Document is encrypted and requires a password. Re-run with --password to inspect fully.');
      report.formType = 'unknown';
      for (const w of report.warnings) rb.warn(w);
      return rb
        .step({ type: 'inspect', mode: 'limited' })
        .done(undefined, 'Document is encrypted; limited inspection only.', report);
    }
    throw err;
  }

  report.encrypted = info.encrypted ?? false;
  report.pages = info.pages;
  report.pageSizePt = info.pageSizePt;
  report.pdfVersion = info.pdfVersion;
  report.metadata = {
    title: info.title,
    author: info.author,
    subject: info.subject,
    keywords: info.keywords,
    creator: info.creator,
    producer: info.producer,
    creationDate: info.creationDate,
    modDate: info.modDate,
  };

  // --- Digital signatures --------------------------------------------------
  report.signed = hasDigitalSignature(bytes);
  if (report.signed) {
    report.warnings.push('Editing may invalidate an existing digital signature.');
  }

  // --- Forms (AcroForm / XFA) ----------------------------------------------
  const hasXfa = /\/XFA\b/.test(rawText);
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, throwOnInvalidObject: false });
    const form = doc.getForm();
    const fields = form.getFields();
    report.formFields = fields.length;
    if (fields.length > 0) {
      report.formType = 'acroform';
      report.formFieldNames = fields.map((f) => f.getName());
    }
  } catch {
    if (hasXfa) report.formType = 'xfa';
  }
  if (hasXfa) {
    report.formType = 'xfa';
    report.warnings.push('Document contains an XFA form. XFA filling is not supported; flatten or convert the form first.');
  }

  // --- Structure check -------------------------------------------------------
  try {
    const check = await qpdfCheck(file, opts.password);
    report.structure = { ok: check.ok, warnings: check.warnings, errors: check.errors };
    if (!check.ok) {
      report.warnings.push('qpdf reports potential structural problems in this PDF.');
    }
  } catch {
    // Non-fatal: inspection continues without the structural check.
  }

  // --- Deep analysis: fonts, images, scan detection, attachments ------------
  if (opts.deep !== false && !report.needsPassword) {
    try {
      report.fonts = await pdfFonts(file, opts.password);
      report.missingEmbeddedFonts = report.fonts.filter((f) => !f.embedded).map((f) => f.name);
      if (report.missingEmbeddedFonts.length > 0) {
        report.warnings.push(
          `Non-embedded fonts detected (${report.missingEmbeddedFonts.join(', ')}). Rendering may substitute fonts.`,
        );
      }
    } catch {
      /* font analysis is best-effort */
    }
    try {
      report.attachments = await pdfAttachments(file, opts.password);
    } catch {
      /* attachment listing is best-effort */
    }
    try {
      const pageCount = report.pages ?? 0;
      const images = await pdfImages(file, opts.password);
      const imagesByPage = new Map<number, number>();
      for (const im of images) imagesByPage.set(im.page, (imagesByPage.get(im.page) ?? 0) + 1);
      let digital = 0;
      let scanned = 0;
      let empty = 0;
      for (let p = 1; p <= pageCount; p++) {
        let text = '';
        try {
          text = await pdfToText(file, { page: p, password: opts.password, layout: false });
        } catch {
          /* treat as no text */
        }
        const chars = text.replace(/\s+/g, '').length;
        const imageCount = imagesByPage.get(p) ?? 0;
        if (chars >= 20) digital++;
        else if (imageCount > 0) scanned++;
        else empty++;
      }
      report.pageTypes = { digital, scanned, empty };
      if (scanned > 0) {
        report.warnings.push(
          `${scanned} page(s) appear to be scanned images without a text layer. OCR is required before text extraction or search-and-redact will work on them.`,
        );
      }
    } catch {
      /* scan detection is best-effort */
    }
  }

  for (const w of report.warnings) rb.warn(w);
  rb.step({ type: 'inspect', pages: report.pages, deep: opts.deep !== false });
  const summary = report.needsPassword
    ? 'Document is encrypted; password required.'
    : `Inspected ${report.pages ?? '?'} page(s): ${report.formType === 'none' ? 'no form' : `${report.formType} with ${report.formFields} field(s)`}${report.signed ? ', digitally signed' : ''}.`;
  return rb.done(undefined, summary, report);
}
