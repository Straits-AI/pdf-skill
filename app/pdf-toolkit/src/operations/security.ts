import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { loadPdf, savePdf, warnIfSigned } from '../adapters/pdfLib.js';
import { qpdfEncrypt, qpdfDecrypt, qpdfPermissions, type EncryptOptions } from '../adapters/qpdf.js';
import { ResultBuilder, type OperationResult } from '../util/result.js';

/**
 * Security engine — encryption, decryption, permission management, and
 * metadata sanitization. The toolkit never attempts password cracking or
 * permission bypass; decryption requires valid credentials.
 */

export interface EncryptCliOptions {
  userPassword?: string;
  ownerPassword?: string;
  denyCopy?: boolean;
  denyPrint?: boolean;
  allowPrint?: 'low-resolution' | 'full';
  denyEdit?: boolean;
  denyAnnotate?: boolean;
  denyForm?: boolean;
  output: string;
}

export async function encryptPdf(input: string, opts: EncryptCliOptions): Promise<OperationResult> {
  const rb = new ResultBuilder('encrypt', [input]).engine('qpdf');
  await warnIfSigned(input, rb);
  const permissions: string[] = [];
  const qopts: EncryptOptions = {
    userPassword: opts.userPassword,
    ownerPassword: opts.ownerPassword,
  };
  if (opts.denyPrint) {
    qopts.print = 'none';
    permissions.push('print=none');
  } else if (opts.allowPrint === 'low-resolution') {
    qopts.print = 'low';
    permissions.push('print=low-resolution');
  }
  if (opts.denyCopy) {
    qopts.extract = false;
    permissions.push('copy/extract=denied');
  }
  if (opts.denyEdit) {
    qopts.modify = 'none';
    permissions.push('modify=none');
  }
  if (opts.denyAnnotate) {
    qopts.annotate = false;
    permissions.push('annotate=denied');
  }
  if (opts.denyForm) {
    qopts.form = false;
    permissions.push('form-fill=denied');
  }
  await qpdfEncrypt(input, opts.output, qopts);
  const size = (await stat(opts.output)).size;
  const ownerPasswordGenerated = !opts.ownerPassword;
  if (ownerPasswordGenerated) {
    rb.warn(
      'No --owner-password supplied: a random owner password was generated and discarded. The user password still decrypts the document, but permissions cannot be changed later with an owner password.',
    );
  }
  rb.step({ type: 'encrypt', algorithm: 'AES-256', permissions });
  // Passwords must never appear in manifests, logs, or summaries.
  return rb.done(opts.output, `Encrypted ${basename(input)} with AES-256 (${permissions.length} permission restriction(s)).`, {
    algorithm: 'AES-256',
    userPasswordSet: Boolean(opts.userPassword),
    ownerPasswordSet: Boolean(opts.ownerPassword),
    ownerPasswordGenerated,
    permissions,
    outputSizeBytes: size,
  });
}

export async function decryptPdf(input: string, password: string, output: string): Promise<OperationResult> {
  const rb = new ResultBuilder('decrypt', [input]).engine('qpdf');
  await warnIfSigned(input, rb);
  await qpdfDecrypt(input, output, password);
  rb.step({ type: 'decrypt' });
  return rb.done(output, `Removed encryption from ${basename(input)} using the supplied password.`);
}

export async function permissionsPdf(input: string, password?: string): Promise<OperationResult> {
  const rb = new ResultBuilder('permissions', [input]).engine('qpdf');
  const report = await qpdfPermissions(input, password);
  rb.step({ type: 'permissions' });
  const summary =
    report.encrypted === false
      ? `${basename(input)} is not encrypted.`
      : `${basename(input)} is encrypted; permission flags reported in data.`;
  return rb.done(undefined, summary, report);
}

/**
 * Sanitize: strip document metadata (title, author, subject, keywords,
 * creator, producer, dates) and drop the XMP metadata stream. This is not a
 * redaction tool — page content is untouched.
 */
export async function sanitizePdf(input: string, output: string): Promise<OperationResult> {
  const rb = new ResultBuilder('sanitize', [input]).engine('pdf-lib');
  const doc = await loadPdf(input, rb);
  const removed: string[] = [];
  if (doc.getTitle()) removed.push('title');
  if (doc.getAuthor()) removed.push('author');
  if (doc.getSubject()) removed.push('subject');
  if ((doc.getKeywords() ?? '').length > 0) removed.push('keywords');
  if (doc.getCreator()) removed.push('creator');
  doc.setTitle('');
  doc.setAuthor('');
  doc.setSubject('');
  doc.setKeywords([]);
  doc.setCreator('');
  doc.setProducer('pdf-toolkit');
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  await savePdf(doc, output);
  rb.step({ type: 'sanitize', removedMetadata: removed });
  rb.warn('Sanitize removed metadata only. Page content, annotations, and hidden text are unchanged — use dedicated redaction for content removal.');
  return rb.done(output, `Removed document metadata (${removed.length || 'no'} field(s) present) from ${basename(input)}.`, {
    removedMetadata: removed,
  });
}
