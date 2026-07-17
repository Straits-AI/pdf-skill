import { inspectPdf, type InspectionReport } from '../inspector/inspect.js';
import { ResultBuilder, type OperationResult, type OperationManifestEntry } from '../util/result.js';

/**
 * Operation planner — maps natural-language intent plus an inspection report
 * to a structured operation plan. This is the routing layer of the
 * orchestration architecture: deterministic, transparent, and overridable.
 */

export interface PlanResult {
  intent: string;
  classification: string[];
  plan: OperationManifestEntry[];
  blockers: string[];
  requires: string[];
}

const INTENT_RULES: Array<{ re: RegExp; classification: string; ops: OperationManifestEntry[]; requires?: string[] }> = [
  { re: /\bmerge|combine|join\b/i, classification: 'structural', ops: [{ type: 'merge' }] },
  { re: /\bsplit\b/i, classification: 'structural', ops: [{ type: 'split' }] },
  { re: /\bextract pages?|pull pages?|pages? \d/i, classification: 'structural', ops: [{ type: 'extract_pages' }] },
  { re: /\brotate\b/i, classification: 'structural', ops: [{ type: 'rotate' }] },
  { re: /\breorder|rearrange|shuffle\b/i, classification: 'structural', ops: [{ type: 'reorder' }] },
  { re: /\bfill\b.*\b(form|application)\b|\bform\b/i, classification: 'form-filling', ops: [{ type: 'fill_form' }], requires: ['acroform'] },
  { re: /\bflatten\b/i, classification: 'form-filling', ops: [{ type: 'flatten_form' }] },
  { re: /\bwatermark\b/i, classification: 'overlay', ops: [{ type: 'watermark' }] },
  { re: /\bstamp\b/i, classification: 'overlay', ops: [{ type: 'stamp' }] },
  { re: /\bfooter|header|page numbers?\b/i, classification: 'overlay', ops: [{ type: 'add_footer' }] },
  { re: /\bencrypt|password[- ]protect|protect\b/i, classification: 'security', ops: [{ type: 'encrypt' }], requires: ['password'] },
  { re: /\bdecrypt|unlock|remove (the )?password\b/i, classification: 'security', ops: [{ type: 'decrypt' }], requires: ['password'] },
  { re: /\bcompress|shrink|reduce (the )?(file )?size|for email\b/i, classification: 'compression', ops: [{ type: 'compress' }] },
  { re: /\bocr\b/i, classification: 'ocr', ops: [{ type: 'ocr' }] },
  { re: /\bredact\b/i, classification: 'redaction', ops: [{ type: 'redact' }] },
  { re: /\bextract (the )?(text|data|tables?)|tables? to|to (markdown|csv|json)\b/i, classification: 'extraction', ops: [{ type: 'extract' }] },
  { re: /\binspect|analy[sz]e|what is in|check\b/i, classification: 'inspection', ops: [{ type: 'inspect' }] },
  { re: /\brender|to images?|preview|screenshots?\b/i, classification: 'render', ops: [{ type: 'render' }] },
  { re: /\bvalidate|verify\b/i, classification: 'validation', ops: [{ type: 'validate' }] },
];

const ROADMAP_TYPES = new Set(['ocr', 'redact']);

export async function planOperations(intent: string, input: string, password?: string): Promise<OperationResult<PlanResult>> {
  const rb = new ResultBuilder('plan', [input]);
  const inspection = (await inspectPdf(input, { password })).data as InspectionReport;

  const matches = INTENT_RULES.filter((rule) => rule.re.test(intent));
  const classification = [...new Set(matches.map((m) => m.classification))];
  const plan = matches.flatMap((m) => m.ops);
  const requires = [...new Set(matches.flatMap((m) => m.requires ?? []))];

  const blockers: string[] = [];
  if (inspection.needsPassword && !password) {
    blockers.push('Document is encrypted: a password is required before any operation can run.');
  }
  if (inspection.signed && plan.some((op) => op.type !== 'inspect' && op.type !== 'validate' && op.type !== 'extract')) {
    blockers.push('Document is digitally signed: modification may invalidate the signature. Confirm with the user before proceeding.');
  }
  if (requires.includes('acroform')) {
    if (inspection.formType === 'xfa') blockers.push('Document uses an XFA form, which is not supported. Convert/flatten it first.');
    else if (inspection.formType !== 'acroform') {
      blockers.push('No AcroForm fields detected. If this is a static form, use `pdf template fill` with a saved layout instead.');
    }
  }
  if (classification.includes('extraction') && (inspection.pageTypes?.scanned ?? 0) > 0) {
    blockers.push(`${inspection.pageTypes!.scanned} page(s) are scanned images: text extraction needs OCR first (OCR engine is on the roadmap).`);
  }

  // Always end a modifying pipeline with validation (memo §20 step 6).
  const modifying = plan.some((op) => !['inspect', 'validate', 'extract', 'render'].includes(op.type));
  if (modifying) plan.push({ type: 'validate' });

  const roadmap = plan.filter((op) => ROADMAP_TYPES.has(op.type)).map((op) => op.type);
  for (const t of roadmap) {
    blockers.push(`"${t}" is on the post-MVP roadmap and not yet implemented in this build.`);
  }

  if (plan.length === 0) {
    plan.push({ type: 'inspect' });
    classification.push('inspection');
    blockers.push('Intent did not match a known operation; defaulting to inspection. Use explicit CLI commands for precise control.');
  }

  const result: PlanResult = { intent, classification, plan, blockers, requires };
  rb.step({ type: 'plan', operations: plan.map((p) => p.type) });
  return rb.done(
    undefined,
    blockers.length > 0
      ? `Planned ${plan.length} operation(s) with ${blockers.length} blocker(s) to resolve first.`
      : `Planned ${plan.length} operation(s): ${plan.map((p) => p.type).join(' → ')}.`,
    result,
  );
}
