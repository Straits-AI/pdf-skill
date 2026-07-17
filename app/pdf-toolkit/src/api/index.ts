/**
 * Programmatic API — a single dispatch entry point for workflow products,
 * backend systems, MCP servers, and other agents (memo §3.3).
 *
 * Example:
 *   const result = await runOperation({
 *     operation: 'fill_form',
 *     input: 'application.pdf',
 *     data: 'applicant.json',
 *     output: 'completed.pdf',
 *     flatten: true,
 *   });
 */

import type { OperationResult } from '../util/result.js';
import { inspectPdf } from '../inspector/inspect.js';
import { mergePdfs, splitPdf, extractPages, deletePages, reorderPages, rotatePages } from '../operations/structural.js';
import { formInspect, formFill, formFlatten, formClear } from '../operations/forms.js';
import { templateFill, templateBatch, templateInspect } from '../operations/templates.js';
import { addText, addImage, addShape } from '../operations/overlays.js';
import { headerFooter, pageNumber } from '../operations/headersFooters.js';
import { watermark, stamp } from '../operations/watermarks.js';
import { encryptPdf, decryptPdf, permissionsPdf, sanitizePdf } from '../operations/security.js';
import { compressPdf } from '../operations/compression.js';
import { extractText, extractImages, extractAttachments } from '../operations/extraction.js';
import { renderPages } from '../operations/render.js';
import { validatePdf } from '../validators/validate.js';
import { planOperations } from '../planner/classify.js';

export interface OperationRequest {
  operation: string;
  input?: string;
  inputs?: string[];
  output?: string;
  [key: string]: unknown;
}

export async function runOperation(req: OperationRequest): Promise<OperationResult> {
  const input = req.input as string;
  const output = req.output as string;
  switch (req.operation) {
    case 'inspect':
      return inspectPdf(input, { password: req.password as string | undefined });
    case 'merge':
      return mergePdfs(req.inputs as string[], output);
    case 'split':
      return splitPdf(input, req.ranges as string, (req.outputDir as string) ?? output);
    case 'extract_pages':
      return extractPages(input, req.pages as string, output);
    case 'delete_pages':
      return deletePages(input, req.pages as string, output);
    case 'reorder':
      return reorderPages(input, req.order as string, output);
    case 'rotate':
      return rotatePages(input, req.pages as string | undefined, req.degrees as number, output);
    case 'form_inspect':
      return formInspect(input);
    case 'fill_form':
      return formFill(input, req.data as string, output, { flatten: req.flatten as boolean | undefined });
    case 'flatten_form':
      return formFlatten(input, output);
    case 'clear_form':
      return formClear(input, output);
    case 'template_inspect':
      return templateInspect(req.template as string);
    case 'fill_template':
      return templateFill(req.template as string, { dataPath: req.data as string | undefined, output, inputPdf: input });
    case 'template_batch':
      return templateBatch(req.template as string, {
        dataPath: req.data as string,
        outputDir: (req.outputDir as string) ?? output,
        inputPdf: input,
        namePattern: req.namePattern as string | undefined,
      });
    case 'add_text':
      return addText(input, { ...(req as never), output });
    case 'add_image':
      return addImage(input, { ...(req as never), output });
    case 'add_shape':
      return addShape(input, { ...(req as never), output });
    case 'header':
      return headerFooter(input, 'header', { ...(req as never), output });
    case 'footer':
    case 'add_footer':
      return headerFooter(input, 'footer', { ...(req as never), output });
    case 'page_number':
      return pageNumber(input, { ...(req as never), output });
    case 'watermark':
      return watermark(input, { ...(req as never), output });
    case 'stamp':
      return stamp(input, { ...(req as never), preset: req.preset as string, output });
    case 'encrypt':
      return encryptPdf(input, { ...(req as never), output });
    case 'decrypt':
      return decryptPdf(input, req.password as string, output);
    case 'permissions':
      return permissionsPdf(input, req.password as string | undefined);
    case 'sanitize':
      return sanitizePdf(input, output);
    case 'compress':
      return compressPdf(input, { ...(req as never), output });
    case 'extract':
      return extractText(input, { ...(req as never), output });
    case 'extract_images':
      return extractImages(input, (req.outputDir as string) ?? output, req.password as string | undefined);
    case 'extract_attachments':
      return extractAttachments(input, (req.outputDir as string) ?? output, req.password as string | undefined);
    case 'render':
      return renderPages(input, { ...(req as never), outputDir: (req.outputDir as string) ?? output });
    case 'validate':
      return validatePdf(input, {
        expectPages: req.expectPages as number | undefined,
        expectEncrypted: req.expectEncrypted as boolean | undefined,
        password: req.password as string | undefined,
      });
    case 'plan':
      return planOperations(String(req.intent ?? ''), input, req.password as string | undefined);
    default:
      return {
        ok: false,
        operation: req.operation,
        input: input ? [input] : [],
        summary: `Unknown operation "${req.operation}".`,
        warnings: [],
        manifest: { operations: [], engine: [], startedAt: new Date().toISOString(), durationMs: 0 },
        error: `Unknown operation "${req.operation}".`,
      };
  }
}

export * from '../util/result.js';
export type { InspectionReport } from '../inspector/inspect.js';
export type { TemplateDefinition, TemplateField } from '../schemas/template.js';
