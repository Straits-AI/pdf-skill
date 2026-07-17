import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';
import * as fontkit from 'fontkit';
import { OpError } from '../util/result.js';

/**
 * pdf-lib adapter — document loading/saving and font resolution shared by the
 * form, overlay, template, watermark, and header/footer engines.
 */

/**
 * Detect a digital signature: a signature dictionary has /ByteRange, and we
 * require /Sig as well to distinguish real signatures from unsigned fields.
 * Single source of truth shared by the inspector and the modifying engines.
 */
export function hasDigitalSignature(bytes: Uint8Array): boolean {
  const raw = Buffer.from(bytes).toString('latin1');
  return /\/ByteRange\s*\[/.test(raw) && /\/Sig\b/.test(raw);
}

export const SIGNATURE_WARNING =
  'Document is digitally signed; this modification invalidates the existing signature.';

interface Warner {
  warn(message: string): unknown;
}

/**
 * Warn on `rb` when a file carries a digital signature. Used by engines that
 * modify through external binaries (qpdf, ghostscript) and never call loadPdf.
 */
export async function warnIfSigned(path: string, rb: Warner): Promise<void> {
  try {
    if (hasDigitalSignature(await readFile(path))) rb.warn(SIGNATURE_WARNING);
  } catch {
    /* unreadable inputs fail later with a proper error */
  }
}

/**
 * Load a PDF for modification. When `rb` is given, a signature-invalidation
 * warning is attached if the document is digitally signed (memo §11: every
 * operation that may invalidate a signature must include the warning in its
 * result). Read-only callers omit `rb`.
 */
export async function loadPdf(path: string, rb?: Warner): Promise<PDFDocument> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch {
    throw new OpError(`Cannot read input file "${path}".`, 'INPUT_NOT_FOUND');
  }
  if (rb && hasDigitalSignature(bytes)) rb.warn(SIGNATURE_WARNING);
  try {
    const doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
    doc.registerFontkit(fontkit);
    return doc;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/encrypted|password/i.test(message)) {
      throw new OpError(
        `"${path}" is encrypted. Supply a decrypted copy first (pdf decrypt) — the toolkit never bypasses protection.`,
        'ENCRYPTED_INPUT',
      );
    }
    throw new OpError(`Failed to open "${path}": ${message}`, 'OPEN_FAILED');
  }
}

export async function savePdf(doc: PDFDocument, path: string): Promise<number> {
  const bytes = await doc.save({ useObjectStreams: true });
  await writeFile(path, bytes);
  return bytes.length;
}

/**
 * Resolve a font: a built-in standard font by name, or a custom TTF/OTF file
 * (required for text beyond WinAnsi/Latin-1, e.g. CJK).
 */
export async function resolveFont(
  doc: PDFDocument,
  opts: { font?: string; fontFile?: string } = {},
): Promise<PDFFont> {
  if (opts.fontFile) {
    let bytes: Buffer;
    try {
      bytes = await readFile(opts.fontFile);
    } catch {
      throw new OpError(`Cannot read font file "${opts.fontFile}".`, 'FONT_NOT_FOUND');
    }
    try {
      return await doc.embedFont(bytes, { subset: true });
    } catch (err) {
      throw new OpError(
        `Failed to embed font "${opts.fontFile}": ${err instanceof Error ? err.message : err}`,
        'FONT_EMBED_FAILED',
      );
    }
  }
  const name = (opts.font ?? 'helvetica').toLowerCase().replace(/[\s_-]+/g, '');
  const standard: Record<string, string> = {
    helvetica: StandardFonts.Helvetica,
    helveticabold: StandardFonts.HelveticaBold,
    helveticaoblique: StandardFonts.HelveticaOblique,
    helveticaitalic: StandardFonts.HelveticaOblique,
    times: StandardFonts.TimesRoman,
    timesroman: StandardFonts.TimesRoman,
    timesbold: StandardFonts.TimesRomanBold,
    timesitalic: StandardFonts.TimesRomanItalic,
    courier: StandardFonts.Courier,
    courierbold: StandardFonts.CourierBold,
    courieroblique: StandardFonts.CourierOblique,
    symbol: StandardFonts.Symbol,
    zapfdingbats: StandardFonts.ZapfDingbats,
  };
  const fontName = standard[name];
  if (!fontName) {
    throw new OpError(
      `Unknown built-in font "${opts.font}". Available: helvetica, helvetica-bold, times, times-bold, courier, courier-bold, symbol, zapfdingbats — or pass --font-file for a TTF/OTF.`,
      'BAD_FONT',
    );
  }
  return doc.embedFont(fontName);
}

/** True when the text cannot be encoded with the standard WinAnsi fonts. */
export function needsCustomFont(text: string): boolean {
  // WinAnsi covers U+0000–U+00FF plus a specific set of punctuation (em/en
  // dashes, curly quotes, bullets, ...) mapped into 0x80–0x9F. Anything
  // beyond that — CJK, most scripts — needs an embedded TTF/OTF.
  const WINANSI_EXTRA = new Set(
    [...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'].map((c) => c.codePointAt(0)!),
  );
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp > 0xff && !WINANSI_EXTRA.has(cp)) return true;
  }
  return false;
}

/** A4 portrait in points, for document generation. */
export const A4 = { width: 595.28, height: 841.89 };
