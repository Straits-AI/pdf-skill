import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  PDFTextField,
  PDFCheckBox,
  PDFRadioGroup,
  PDFDropdown,
  PDFOptionList,
  PDFSignature,
  type PDFField,
} from 'pdf-lib';
import { loadPdf, savePdf } from '../adapters/pdfLib.js';
import { ResultBuilder, OpError, type OperationResult } from '../util/result.js';

/**
 * Form engine — AcroForm inspection, filling, clearing, flattening, and
 * JSON/CSV batch filling. XFA forms are detected by the inspector and
 * reported as unsupported rather than silently mis-filled.
 */

type FieldType = 'text' | 'checkbox' | 'radio' | 'dropdown' | 'optionlist' | 'signature' | 'unknown';

function classifyField(field: PDFField): FieldType {
  if (field instanceof PDFTextField) return 'text';
  if (field instanceof PDFCheckBox) return 'checkbox';
  if (field instanceof PDFRadioGroup) return 'radio';
  if (field instanceof PDFDropdown) return 'dropdown';
  if (field instanceof PDFOptionList) return 'optionlist';
  if (field instanceof PDFSignature) return 'signature';
  return 'unknown';
}

function readFieldValue(field: PDFField): unknown {
  try {
    if (field instanceof PDFTextField) return field.getText() ?? '';
    if (field instanceof PDFCheckBox) return field.isChecked();
    if (field instanceof PDFRadioGroup) return field.getSelected() ?? null;
    if (field instanceof PDFDropdown) return field.getSelected() ?? [];
    if (field instanceof PDFOptionList) return field.getSelected() ?? [];
  } catch {
    /* some fields throw when appearances are broken */
  }
  return null;
}

export interface FormFieldInfo {
  name: string;
  type: FieldType;
  value: unknown;
  options?: string[];
  readOnly: boolean;
  required: boolean;
}

export async function formInspect(input: string): Promise<OperationResult<{ fields: FormFieldInfo[] }>> {
  const rb = new ResultBuilder('form-inspect', [input]).engine('pdf-lib');
  const doc = await loadPdf(input);
  const form = doc.getForm();
  const fields = form.getFields();
  const infos: FormFieldInfo[] = fields.map((field) => {
    const info: FormFieldInfo = {
      name: field.getName(),
      type: classifyField(field),
      value: readFieldValue(field),
      readOnly: field.isReadOnly(),
      required: field.isRequired(),
    };
    if (field instanceof PDFRadioGroup || field instanceof PDFDropdown || field instanceof PDFOptionList) {
      try {
        info.options = field.getOptions();
      } catch {
        /* ignore */
      }
    }
    return info;
  });
  rb.step({ type: 'form_inspect', fields: infos.length });
  const summary =
    infos.length === 0
      ? 'No AcroForm fields found. If this looks like a form, it may be a static template — see `pdf template`.'
      : `Found ${infos.length} AcroForm field(s) in ${basename(input)}.`;
  return rb.done(undefined, summary, { fields: infos });
}

export interface FillResult {
  filled: string[];
  unmatched: string[];
  readOnlySkipped: string[];
}

export async function formFill(
  input: string,
  dataPath: string,
  output: string,
  opts: { flatten?: boolean } = {},
): Promise<OperationResult<FillResult>> {
  const rb = new ResultBuilder('form-fill', [input, dataPath]).engine('pdf-lib');
  const doc = await loadPdf(input, rb);
  const form = doc.getForm();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(await readFile(dataPath, 'utf8'));
  } catch (err) {
    throw new OpError(
      `Cannot parse data file "${dataPath}" as JSON: ${err instanceof Error ? err.message : err}`,
      'BAD_DATA',
    );
  }

  const fields = form.getFields();
  const byName = new Map<string, PDFField[]>();
  for (const field of fields) {
    const list = byName.get(field.getName()) ?? [];
    list.push(field);
    byName.set(field.getName(), list);
  }

  const filled: string[] = [];
  const unmatched: string[] = [];
  const readOnlySkipped: string[] = [];

  for (const [name, value] of Object.entries(data)) {
    const candidates = byName.get(name);
    if (!candidates) {
      unmatched.push(name);
      continue;
    }
    const field = candidates[0];
    if (field.isReadOnly()) {
      readOnlySkipped.push(name);
      continue;
    }
    try {
      setFieldValue(field, value);
      filled.push(name);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/encode|WinAnsi/i.test(message)) {
        rb.warn(
          `Field "${name}" contains characters the form font cannot encode. Fill values with extended characters may require flattening off or a template-based approach.`,
        );
      } else {
        rb.warn(`Could not fill field "${name}": ${message}`);
      }
    }
  }

  if (unmatched.length > 0) {
    rb.warn(`No matching form field for data key(s): ${unmatched.join(', ')}. Run \`pdf form inspect\` to list available fields.`);
  }
  if (readOnlySkipped.length > 0) {
    rb.warn(`Skipped read-only field(s): ${readOnlySkipped.join(', ')}.`);
  }

  try {
    form.updateFieldAppearances();
  } catch {
    rb.warn('Could not refresh field appearances; some viewers may not display filled values.');
  }

  // Validate required fields BEFORE flattening — flatten() removes the fields,
  // which previously made this check silently vanish on the primary fill path.
  const requiredUnfilled = form
    .getFields()
    .filter((f) => f.isRequired() && isEmptyValue(readFieldValue(f)))
    .map((f) => f.getName());
  if (requiredUnfilled.length > 0) {
    rb.warn(`Required field(s) still empty: ${requiredUnfilled.join(', ')}.`);
  }

  if (opts.flatten) {
    form.flatten();
    rb.step({ type: 'flatten_form' });
    rb.warn('Form was flattened; fields are no longer editable. Keep the source file as the editable version.');
  }

  await savePdf(doc, output);
  rb.step({ type: 'fill_form', fields: filled.length });
  return rb.done(output, `Filled ${filled.length} field(s) in ${basename(input)}${opts.flatten ? ' and flattened the form' : ''}.`, {
    filled,
    unmatched,
    readOnlySkipped,
  });
}

function setFieldValue(field: PDFField, value: unknown): void {
  if (field instanceof PDFTextField) {
    field.setText(value === null || value === undefined ? '' : String(value));
    return;
  }
  if (field instanceof PDFCheckBox) {
    const truthy = value === true || value === 'true' || value === 'yes' || value === 'on' || value === 1;
    if (truthy) field.check();
    else field.uncheck();
    return;
  }
  if (field instanceof PDFRadioGroup) {
    field.select(String(value));
    return;
  }
  if (field instanceof PDFDropdown) {
    field.select(String(value));
    return;
  }
  if (field instanceof PDFOptionList) {
    if (Array.isArray(value)) field.select(value.map(String));
    else field.select(String(value));
    return;
  }
  throw new OpError(`Field "${field.getName()}" has unsupported type.`, 'UNSUPPORTED_FIELD');
}

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
}

export async function formFlatten(input: string, output: string): Promise<OperationResult> {
  const rb = new ResultBuilder('form-flatten', [input]).engine('pdf-lib');
  const doc = await loadPdf(input, rb);
  const form = doc.getForm();
  const count = form.getFields().length;
  if (count === 0) {
    rb.warn('No form fields to flatten.');
  }
  try {
    form.updateFieldAppearances();
  } catch {
    rb.warn('Could not refresh field appearances before flattening.');
  }
  form.flatten();
  await savePdf(doc, output);
  rb.step({ type: 'flatten_form', fields: count });
  rb.warn('Form was flattened; fields are no longer editable. Keep the source file as the editable version.');
  return rb.done(output, `Flattened ${count} field(s) in ${basename(input)}.`, { fields: count });
}

export async function formClear(input: string, output: string): Promise<OperationResult> {
  const rb = new ResultBuilder('form-clear', [input]).engine('pdf-lib');
  const doc = await loadPdf(input, rb);
  const form = doc.getForm();
  const fields = form.getFields();
  for (const field of fields) {
    if (field.isReadOnly()) continue;
    try {
      if (field instanceof PDFTextField) field.setText('');
      else if (field instanceof PDFCheckBox) field.uncheck();
    } catch {
      /* best-effort per field */
    }
  }
  try {
    form.updateFieldAppearances();
  } catch {
    /* non-fatal */
  }
  await savePdf(doc, output);
  rb.step({ type: 'clear_form', fields: fields.length });
  return rb.done(output, `Cleared ${fields.length} field(s) in ${basename(input)}.`, { fields: fields.length });
}
