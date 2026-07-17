import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { qpdfCheck } from '../adapters/qpdf.js';
import { pdfInfo } from '../adapters/poppler.js';
import { ResultBuilder, type OperationResult } from '../util/result.js';

/**
 * Validation engine — structural validation (opens correctly, page count,
 * dimensions, encryption state, no malformed objects) plus optional semantic
 * expectations. Visual validation builds on `pdf to-image` renderings.
 */

export interface ValidateOptions {
  expectPages?: number;
  expectEncrypted?: boolean;
  password?: string;
}

export interface ValidationReport {
  file: string;
  opensCorrectly: boolean;
  pageCount?: number;
  pageCountMatches?: boolean;
  encrypted?: boolean;
  encryptionMatches?: boolean;
  structureOk: boolean;
  structureWarnings: string[];
  structureErrors: string[];
  sha256: string;
  sizeBytes: number;
  valid: boolean;
}

export async function validatePdf(input: string, opts: ValidateOptions = {}): Promise<OperationResult<ValidationReport>> {
  const rb = new ResultBuilder('validate', [input]).engine('qpdf').engine('poppler');
  const bytes = await readFile(input);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const sizeBytes = (await stat(input)).size;

  const check = await qpdfCheck(input, opts.password);
  const report: ValidationReport = {
    file: basename(input),
    opensCorrectly: check.ok,
    structureOk: check.ok,
    structureWarnings: check.warnings,
    structureErrors: check.errors,
    sha256,
    sizeBytes,
    valid: check.ok,
  };

  try {
    const info = await pdfInfo(input, opts.password);
    report.pageCount = info.pages;
    report.encrypted = info.encrypted;
    if (opts.expectPages !== undefined) {
      report.pageCountMatches = info.pages === opts.expectPages;
      if (!report.pageCountMatches) {
        rb.warn(`Expected ${opts.expectPages} page(s) but found ${info.pages}.`);
        report.valid = false;
      }
    }
    if (opts.expectEncrypted !== undefined) {
      report.encryptionMatches = info.encrypted === opts.expectEncrypted;
      if (!report.encryptionMatches) {
        rb.warn(`Expected encrypted=${opts.expectEncrypted} but found ${info.encrypted}.`);
        report.valid = false;
      }
    }
  } catch (err) {
    if (opts.password === undefined && /password/i.test(String(err instanceof Error ? err.message : err))) {
      report.encrypted = true;
      rb.warn('Document is encrypted; pass --password for full validation.');
    } else {
      report.valid = false;
      report.structureErrors.push(String(err instanceof Error ? err.message : err));
    }
  }

  if (!check.ok) rb.warn('Structural check reported problems; see data.structureErrors.');
  rb.step({ type: 'validate', valid: report.valid });
  const summary = report.valid
    ? `${basename(input)} passed validation (${report.pageCount ?? '?'} page(s), sha256 ${sha256.slice(0, 12)}…).`
    : `${basename(input)} FAILED validation.`;
  return rb.done(undefined, summary, report);
}
