#!/usr/bin/env node
import { Command, Option } from 'commander';
import { hasBinary } from '../adapters/proc.js';
import { inspectPdf } from '../inspector/inspect.js';
import { planOperations } from '../planner/classify.js';
import { mergePdfs, splitPdf, extractPages, deletePages, reorderPages, rotatePages } from '../operations/structural.js';
import { formInspect, formFill, formFlatten, formClear } from '../operations/forms.js';
import { templateFill, templateBatch, templateInspect } from '../operations/templates.js';
import { addText, addImage, addShape } from '../operations/overlays.js';
import { headerFooter, pageNumber } from '../operations/headersFooters.js';
import { watermark, stamp, STAMP_PRESETS } from '../operations/watermarks.js';
import { encryptPdf, decryptPdf, permissionsPdf, sanitizePdf } from '../operations/security.js';
import { compressPdf, type CompressionProfile } from '../operations/compression.js';
import { extractText, extractImages, extractAttachments } from '../operations/extraction.js';
import { renderPages } from '../operations/render.js';
import { validatePdf } from '../validators/validate.js';
import { OpError, type OperationResult } from '../util/result.js';

/**
 * pdf — agent-native PDF toolkit CLI (memo §22).
 *
 * Conventions:
 *   --json            machine-readable OperationResult on stdout (for agents)
 *   --password-env V  read passwords from environment variable V (never log them)
 *   exit code 0       result.ok === true
 *   exit code 1       operation failed; JSON error on stdout/stderr
 */

const program = new Command();
program
  .name('pdf')
  .description('Agent-native PDF toolkit: inspect, edit, fill, transform, secure, extract, and validate PDF documents.')
  .version('0.1.0');

// Detect --json from argv directly: usage errors (missing args, unknown
// options) are raised before any action hook runs, and they must honour the
// JSON contract too.
let jsonMode = process.argv.includes('--json');
program.hook('preAction', (thisCommand) => {
  const opts = thisCommand.optsWithGlobals() as { json?: boolean };
  jsonMode = jsonMode || Boolean(opts.json);
});
program.addOption(new Option('--json', 'emit machine-readable JSON output').default(false));
program.exitOverride();
program.configureOutput({
  writeErr: (str) => {
    if (!jsonMode) process.stderr.write(str);
  },
});

function passwordFrom(opts: { password?: string; passwordEnv?: string }): string | undefined {
  if (opts.password !== undefined) return opts.password;
  if (opts.passwordEnv) {
    const value = process.env[opts.passwordEnv];
    if (value === undefined) throw new OpError(`Environment variable ${opts.passwordEnv} is not set.`, 'MISSING_SECRET');
    return value;
  }
  if (process.env.PDF_PASSWORD !== undefined) return process.env.PDF_PASSWORD;
  return undefined;
}

function emit(result: OperationResult): void {
  if (jsonMode) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  if (result.ok) {
    process.stdout.write(`OK  ${result.summary}\n`);
    if (result.output) process.stdout.write(`    output: ${result.output}\n`);
  } else {
    process.stderr.write(`FAIL ${result.summary}\n`);
  }
  for (const w of result.warnings) process.stderr.write(`warn ${w}\n`);
  if (result.data !== undefined && jsonMode === false && !result.ok) {
    process.stderr.write(JSON.stringify(result.data, null, 2) + '\n');
  }
}

async function guard(fn: () => Promise<OperationResult>): Promise<void> {
  try {
    const result = await fn();
    emit(result);
    if (!result.ok) process.exitCode = 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (jsonMode) {
      process.stdout.write(
        JSON.stringify({ ok: false, summary: message, error: message, warnings: [] }, null, 2) + '\n',
      );
    } else {
      process.stderr.write(`FAIL ${message}\n`);
    }
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// Inspection & planning
// ---------------------------------------------------------------------------

program
  .command('inspect')
  .description('Inspect a PDF: pages, encryption, signatures, forms, fonts, scan detection, structure.')
  .argument('<file>', 'input PDF')
  .option('--password <pw>', 'document password')
  .option('--password-env <var>', 'read password from environment variable')
  .option('--shallow', 'skip deep per-page analysis', false)
  .action((file, opts) =>
    guard(() => inspectPdf(file, { password: passwordFrom(opts), deep: !opts.shallow })),
  );

program
  .command('plan')
  .description('Classify an intent and produce a structured operation plan with blockers.')
  .argument('<file>', 'input PDF')
  .requiredOption('--intent <text>', 'natural-language intent, e.g. "fill this form and add a footer"')
  .option('--password <pw>', 'document password')
  .option('--password-env <var>', 'read password from environment variable')
  .action((file, opts) => guard(() => planOperations(opts.intent, file, passwordFrom(opts))));

program
  .command('doctor')
  .description('Check runtime dependencies (node, qpdf, poppler, ghostscript).')
  .action(() =>
    guard(async () => {
      const checks: Record<string, boolean> = {};
      for (const bin of ['qpdf', 'pdfinfo', 'pdftotext', 'pdftoppm', 'pdffonts', 'pdfimages', 'pdfdetach', 'gs']) {
        checks[bin] = await hasBinary(bin);
      }
      const requiredOk = ['qpdf', 'pdfinfo', 'pdftotext', 'pdftoppm'].every((b) => checks[b]);
      return {
        ok: requiredOk,
        operation: 'doctor',
        input: [],
        summary: requiredOk
          ? `Environment OK. Optional ghostscript (gs): ${checks.gs ? 'available' : 'missing (compression falls back to lossless qpdf)'}.`
          : `Missing required binaries: ${Object.entries(checks).filter(([, ok]) => !ok).map(([b]) => b).join(', ')}`,
        warnings: checks.gs ? [] : ['Ghostscript not found: image-downsampling compression profiles fall back to lossless qpdf.'],
        data: { node: process.version, binaries: checks },
        manifest: { operations: [{ type: 'doctor' }], engine: [], startedAt: new Date().toISOString(), durationMs: 0 },
        ...(requiredOk ? {} : { error: 'missing required binaries' }),
      };
    }),
  );

// ---------------------------------------------------------------------------
// Structural operations
// ---------------------------------------------------------------------------

program
  .command('merge')
  .description('Merge two or more PDFs into one.')
  .argument('<files...>', 'input PDFs, in order')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((files, opts) => guard(() => mergePdfs(files, opts.output)));

program
  .command('split')
  .description('Split a PDF into parts. Separate parts with semicolons: "1-5;6-10;11-20".')
  .argument('<file>', 'input PDF')
  .requiredOption('--ranges <ranges>', 'page ranges, e.g. "1-5;6-10;11-20"')
  .requiredOption('--output-dir <dir>', 'directory for the parts')
  .action((file, opts) => guard(() => splitPdf(file, opts.ranges, opts.outputDir)));

program
  .command('extract-pages')
  .description('Extract selected pages into a new PDF.')
  .argument('<file>', 'input PDF')
  .requiredOption('--pages <pages>', 'page range, e.g. "1-3,8,12-15"')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) => guard(() => extractPages(file, opts.pages, opts.output)));

program
  .command('delete-pages')
  .description('Delete pages from a PDF.')
  .argument('<file>', 'input PDF')
  .requiredOption('--pages <pages>', 'page range, e.g. "2,4-6"')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) => guard(() => deletePages(file, opts.pages, opts.output)));

program
  .command('reorder')
  .description('Reorder pages; must list every page exactly once: "3,1,2,4-12".')
  .argument('<file>', 'input PDF')
  .requiredOption('--order <order>', 'full page permutation, e.g. "3,1,2,4-12"')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) => guard(() => reorderPages(file, opts.order, opts.output)));

program
  .command('rotate')
  .description('Rotate pages by 0/90/180/270 degrees.')
  .argument('<file>', 'input PDF')
  .option('--pages <pages>', 'page range (default: all)')
  .requiredOption('--degrees <deg>', '0 | 90 | 180 | 270')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) => guard(() => rotatePages(file, opts.pages, parseInt(opts.degrees, 10), opts.output)));

program
  .command('to-image')
  .description('Render pages to PNG/JPEG images (for previews and visual validation).')
  .argument('<file>', 'input PDF')
  .option('--pages <pages>', 'page range (default: all)')
  .option('--format <fmt>', 'png | jpeg', 'png')
  .option('--resolution <dpi>', 'render resolution in DPI', '150')
  .requiredOption('--output-dir <dir>', 'directory for images')
  .option('--password <pw>', 'document password')
  .option('--password-env <var>', 'read password from environment variable')
  .action((file, opts) =>
    guard(() =>
      renderPages(file, {
        pages: opts.pages,
        format: opts.format,
        resolution: parseInt(opts.resolution, 10),
        outputDir: opts.outputDir,
        password: passwordFrom(opts),
      }),
    ),
  );

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

const form = program.command('form').description('AcroForm inspection, filling, clearing, flattening.');

form
  .command('inspect')
  .description('List form fields with names, types, values, and options.')
  .argument('<file>', 'input PDF')
  .action((file) => guard(() => formInspect(file)));

form
  .command('fill')
  .description('Fill AcroForm fields from a JSON object keyed by field name.')
  .argument('<file>', 'input PDF')
  .requiredOption('--data <file>', 'JSON data file')
  .option('--flatten', 'flatten the form after filling', false)
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) => guard(() => formFill(file, opts.data, opts.output, { flatten: opts.flatten })));

form
  .command('flatten')
  .description('Flatten form fields into static page content.')
  .argument('<file>', 'input PDF')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) => guard(() => formFlatten(file, opts.output)));

form
  .command('clear')
  .description('Clear all editable form field values.')
  .argument('<file>', 'input PDF')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) => guard(() => formClear(file, opts.output)));

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const template = program.command('template').description('Declarative JSON templates over static PDFs.');

template
  .command('inspect')
  .description('Validate a template JSON and list its fields.')
  .argument('<template>', 'template JSON file')
  .action((tpl) => guard(() => templateInspect(tpl)));

template
  .command('fill')
  .description('Fill a static PDF using a saved template mapping (mm, top-left origin).')
  .argument('<template>', 'template JSON file')
  .option('--input <file>', 'base PDF (overrides template.basePdf)')
  .option('--data <file>', 'JSON data object; omit for a placeholder preview')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((tpl, opts) => guard(() => templateFill(tpl, { dataPath: opts.data, output: opts.output, inputPdf: opts.input })));

template
  .command('batch')
  .description('Generate one PDF per data row (JSON array, JSONL, or CSV).')
  .argument('<template>', 'template JSON file')
  .requiredOption('--data <file>', '.json (array) | .jsonl | .csv')
  .requiredOption('--output-dir <dir>', 'directory for generated PDFs')
  .option('--input <file>', 'base PDF (overrides template.basePdf)')
  .option('--name-pattern <pattern>', 'output name, e.g. "certificate-{{name}}"')
  .action((tpl, opts) =>
    guard(() =>
      templateBatch(tpl, {
        dataPath: opts.data,
        outputDir: opts.outputDir,
        inputPdf: opts.input,
        namePattern: opts.namePattern,
      }),
    ),
  );

// ---------------------------------------------------------------------------
// Overlays
// ---------------------------------------------------------------------------

program
  .command('add-text')
  .description('Draw text at PDF coordinates (points, bottom-left origin).')
  .argument('<file>', 'input PDF')
  .requiredOption('--page <n>', '1-based page number')
  .requiredOption('--text <text>', 'text to draw')
  .requiredOption('--x <pt>', 'x position in points')
  .requiredOption('--y <pt>', 'y position in points')
  .option('--width <pt>', 'box width for alignment')
  .option('--align <align>', 'left | center | right', 'left')
  .option('--font <name>', 'built-in font (helvetica, helvetica-bold, times, courier, ...)')
  .option('--font-file <path>', 'TTF/OTF to embed (required for non-Latin text)')
  .option('--font-size <pt>', 'font size in points', '12')
  .option('--color <color>', '#rrggbb | rgb(r,g,b) | named colour')
  .option('--opacity <n>', '0..1')
  .option('--rotation <deg>', '0 | 90 | 180 | 270')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) =>
    guard(() =>
      addText(file, {
        page: parseInt(opts.page, 10),
        text: opts.text,
        x: parseFloat(opts.x),
        y: parseFloat(opts.y),
        width: opts.width ? parseFloat(opts.width) : undefined,
        align: opts.align,
        font: opts.font,
        fontFile: opts.fontFile,
        fontSize: parseFloat(opts.fontSize),
        color: opts.color,
        opacity: opts.opacity ? parseFloat(opts.opacity) : undefined,
        rotation: opts.rotation ? parseInt(opts.rotation, 10) : undefined,
        output: opts.output,
      }),
    ),
  );

program
  .command('add-image')
  .description('Place an image (PNG/JPEG) at PDF coordinates.')
  .argument('<file>', 'input PDF')
  .requiredOption('--page <n>', '1-based page number')
  .requiredOption('--image <file>', 'PNG or JPEG image')
  .requiredOption('--x <pt>', 'x position in points')
  .requiredOption('--y <pt>', 'y position in points')
  .option('--width <pt>', 'width in points (height scales proportionally if omitted)')
  .option('--height <pt>', 'height in points')
  .option('--opacity <n>', '0..1')
  .option('--rotation <deg>', 'rotation in degrees')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) =>
    guard(() =>
      addImage(file, {
        page: parseInt(opts.page, 10),
        image: opts.image,
        x: parseFloat(opts.x),
        y: parseFloat(opts.y),
        width: opts.width ? parseFloat(opts.width) : undefined,
        height: opts.height ? parseFloat(opts.height) : undefined,
        opacity: opts.opacity ? parseFloat(opts.opacity) : undefined,
        rotation: opts.rotation ? parseInt(opts.rotation, 10) : undefined,
        output: opts.output,
      }),
    ),
  );

program
  .command('add-shape')
  .description('Draw a rectangle, ellipse, or line at PDF coordinates.')
  .argument('<file>', 'input PDF')
  .requiredOption('--page <n>', '1-based page number')
  .requiredOption('--shape <shape>', 'rectangle | ellipse | line')
  .requiredOption('--x <pt>', 'x position in points')
  .requiredOption('--y <pt>', 'y position in points')
  .option('--width <pt>', 'width (rectangle/ellipse)')
  .option('--height <pt>', 'height (rectangle/ellipse)')
  .option('--x2 <pt>', 'line end x')
  .option('--y2 <pt>', 'line end y')
  .option('--color <color>', 'border colour')
  .option('--fill-color <color>', 'fill colour')
  .option('--thickness <pt>', 'border/line thickness')
  .option('--opacity <n>', '0..1')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) =>
    guard(() =>
      addShape(file, {
        page: parseInt(opts.page, 10),
        shape: opts.shape,
        x: parseFloat(opts.x),
        y: parseFloat(opts.y),
        width: opts.width ? parseFloat(opts.width) : undefined,
        height: opts.height ? parseFloat(opts.height) : undefined,
        x2: opts.x2 ? parseFloat(opts.x2) : undefined,
        y2: opts.y2 ? parseFloat(opts.y2) : undefined,
        color: opts.color,
        fillColor: opts.fillColor,
        thickness: opts.thickness ? parseFloat(opts.thickness) : undefined,
        opacity: opts.opacity ? parseFloat(opts.opacity) : undefined,
        output: opts.output,
      }),
    ),
  );

// ---------------------------------------------------------------------------
// Headers, footers, page numbers
// ---------------------------------------------------------------------------

function addHeaderFooterOptions(cmd: Command): Command {
  return cmd
    .option('--left <text>', 'left slot text (tokens: {page} {total} {title} {filename} {date} {version})')
    .option('--center <text>', 'centre slot text')
    .option('--right <text>', 'right slot text')
    .option('--pages <pages>', 'page range (default: all)')
    .option('--exclude-pages <pages>', 'pages to skip, e.g. "1"')
    .option('--different-first-page <text>', 'alternate text for page 1 (centre slot)')
    .option('--font <name>', 'built-in font name')
    .option('--font-file <path>', 'TTF/OTF to embed')
    .option('--font-size <pt>', 'font size in points', '9')
    .option('--color <color>', 'text colour (default: gray)')
    .option('--opacity <n>', '0..1')
    .option('--margin <pt>', 'margin from page edge in points', '36')
    .option('--title <text>', 'value for the {title} token')
    .option('--version <text>', 'value for the {version} token')
    .requiredOption('-o, --output <file>', 'output PDF');
}

function hfOpts(opts: Record<string, string | undefined>) {
  return {
    left: opts.left,
    center: opts.center,
    right: opts.right,
    pages: opts.pages,
    excludePages: opts.excludePages,
    differentFirstPage: opts.differentFirstPage,
    font: opts.font,
    fontFile: opts.fontFile,
    fontSize: opts.fontSize ? parseFloat(opts.fontSize) : undefined,
    color: opts.color,
    opacity: opts.opacity ? parseFloat(opts.opacity) : undefined,
    margin: opts.margin ? parseFloat(opts.margin) : undefined,
    title: opts.title,
    version: opts.version,
    output: opts.output as string,
  };
}

addHeaderFooterOptions(
  program.command('header').description('Add a header line to pages.').argument('<file>', 'input PDF'),
).action((file, opts) => guard(() => headerFooter(file, 'header', hfOpts(opts))));

addHeaderFooterOptions(
  program.command('footer').description('Add a footer line to pages.').argument('<file>', 'input PDF'),
).action((file, opts) => guard(() => headerFooter(file, 'footer', hfOpts(opts))));

program
  .command('page-number')
  .description('Add page numbers (footer). Default: "Page {page} of {total}" centred.')
  .argument('<file>', 'input PDF')
  .option('--format <fmt>', 'format string with {page}/{total}', 'Page {page} of {total}')
  .option('--position <pos>', 'left | center | right', 'center')
  .option('--exclude-pages <pages>', 'pages to skip, e.g. "1"')
  .option('--font-size <pt>', 'font size in points', '9')
  .option('--color <color>', 'text colour')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) =>
    guard(() =>
      pageNumber(file, {
        format: opts.format,
        position: opts.position,
        excludePages: opts.excludePages,
        fontSize: opts.fontSize ? parseFloat(opts.fontSize) : undefined,
        color: opts.color,
        output: opts.output,
      }),
    ),
  );

// ---------------------------------------------------------------------------
// Watermark & stamps
// ---------------------------------------------------------------------------

program
  .command('watermark')
  .description('Apply a text watermark (diagonal, centred, or tiled).')
  .argument('<file>', 'input PDF')
  .option('--text <text>', 'watermark text; supports dynamic values if combined with batch workflows')
  .option('--preset <name>', `preset: ${Object.keys(STAMP_PRESETS).join(' | ')}`)
  .option('--pages <pages>', 'page range (default: all)')
  .option('--opacity <n>', '0..1 (default from preset or 0.15)')
  .option('--rotation <deg>', 'rotation in degrees', '45')
  .option('--font-size <pt>', 'font size in points', '48')
  .option('--font-file <path>', 'TTF/OTF to embed for non-Latin text')
  .option('--color <color>', 'text colour')
  .option('--repeat', 'tile the watermark across each page', false)
  .option('--spacing <pt>', 'spacing between tiled copies', '160')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) =>
    guard(() =>
      watermark(file, {
        text: opts.text,
        preset: opts.preset,
        pages: opts.pages,
        opacity: opts.opacity ? parseFloat(opts.opacity) : undefined,
        rotation: opts.rotation ? parseFloat(opts.rotation) : undefined,
        fontSize: opts.fontSize ? parseFloat(opts.fontSize) : undefined,
        fontFile: opts.fontFile,
        color: opts.color,
        repeat: opts.repeat,
        spacing: opts.spacing ? parseFloat(opts.spacing) : undefined,
        output: opts.output,
      }),
    ),
  );

program
  .command('stamp')
  .description('Apply a preset stamp (DRAFT, CONFIDENTIAL, APPROVED, ...).')
  .argument('<file>', 'input PDF')
  .requiredOption('--preset <name>', `preset: ${Object.keys(STAMP_PRESETS).join(' | ')}`)
  .option('--pages <pages>', 'page range (default: all)')
  .option('--opacity <n>', '0..1')
  .option('--rotation <deg>', 'rotation in degrees', '-20')
  .option('--font-size <pt>', 'font size in points', '60')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) =>
    guard(() =>
      stamp(file, {
        preset: opts.preset,
        pages: opts.pages,
        opacity: opts.opacity ? parseFloat(opts.opacity) : undefined,
        rotation: opts.rotation ? parseFloat(opts.rotation) : undefined,
        fontSize: opts.fontSize ? parseFloat(opts.fontSize) : undefined,
        output: opts.output,
      }),
    ),
  );

// ---------------------------------------------------------------------------
// Security
// ---------------------------------------------------------------------------

program
  .command('encrypt')
  .description('Encrypt with AES-256 and set permission restrictions.')
  .argument('<file>', 'input PDF')
  .option('--user-password <pw>', 'password required to open the document')
  .option('--owner-password <pw>', 'password that controls permissions')
  .option('--deny-copy', 'disable text/image extraction', false)
  .addOption(new Option('--allow-print <level>', 'printing level').choices(['low-resolution', 'full']))
  .option('--deny-print', 'disable printing entirely', false)
  .option('--deny-edit', 'disable modification', false)
  .option('--deny-annotate', 'disable annotations', false)
  .option('--deny-form', 'disable form filling', false)
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) =>
    guard(() =>
      encryptPdf(file, {
        userPassword: opts.userPassword,
        ownerPassword: opts.ownerPassword,
        denyCopy: opts.denyCopy,
        denyPrint: opts.denyPrint,
        allowPrint: opts.allowPrint,
        denyEdit: opts.denyEdit,
        denyAnnotate: opts.denyAnnotate,
        denyForm: opts.denyForm,
        output: opts.output,
      }),
    ),
  );

program
  .command('decrypt')
  .description('Remove encryption with a valid password. Never attempts to crack.')
  .argument('<file>', 'input PDF')
  .option('--password <pw>', 'document password')
  .option('--password-env <var>', 'read password from environment variable')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) =>
    guard(async () => {
      const pw = passwordFrom(opts);
      if (pw === undefined) {
        throw new OpError('Decryption requires --password or --password-env.', 'MISSING_SECRET');
      }
      return decryptPdf(file, pw, opts.output);
    }),
  );

program
  .command('permissions')
  .description('Inspect encryption status and permission flags.')
  .argument('<file>', 'input PDF')
  .option('--password <pw>', 'document password')
  .option('--password-env <var>', 'read password from environment variable')
  .action((file, opts) => guard(() => permissionsPdf(file, passwordFrom(opts))));

program
  .command('sanitize')
  .description('Strip document metadata (title, author, dates, ...). Not redaction.')
  .argument('<file>', 'input PDF')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) => guard(() => sanitizePdf(file, opts.output)));

// ---------------------------------------------------------------------------
// Compression
// ---------------------------------------------------------------------------

program
  .command('compress')
  .description('Compress with a profile: lossless | email | web | print | aggressive | grayscale | archive.')
  .argument('<file>', 'input PDF')
  .addOption(
    new Option('--profile <name>', 'compression profile')
      .choices(['lossless', 'email', 'web', 'print', 'aggressive', 'grayscale', 'archive'])
      .default('email'),
  )
  .option('--target-size <size>', 'target size, e.g. "8MB" (a goal, not a guarantee)')
  .requiredOption('-o, --output <file>', 'output PDF')
  .action((file, opts) =>
    guard(() =>
      compressPdf(file, { profile: opts.profile as CompressionProfile, targetSize: opts.targetSize, output: opts.output }),
    ),
  );

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

program
  .command('extract')
  .description('Extract text as text | markdown | json.')
  .argument('<file>', 'input PDF')
  .addOption(new Option('--format <fmt>', 'output format').choices(['text', 'markdown', 'json']).default('text'))
  .option('--pages <pages>', 'page range (default: all)')
  .option('--no-page-markers', 'omit "## Page N" markers in markdown')
  .option('--password <pw>', 'document password')
  .option('--password-env <var>', 'read password from environment variable')
  .option('-o, --output <file>', 'output file (default: text embedded in JSON result)')
  .action((file, opts) =>
    guard(() =>
      extractText(file, {
        format: opts.format,
        pages: opts.pages,
        includePageMarkers: opts.pageMarkers,
        password: passwordFrom(opts),
        output: opts.output,
      }),
    ),
  );

program
  .command('extract-images')
  .description('Extract embedded raster images.')
  .argument('<file>', 'input PDF')
  .requiredOption('--output-dir <dir>', 'directory for images')
  .option('--password <pw>', 'document password')
  .option('--password-env <var>', 'read password from environment variable')
  .action((file, opts) => guard(() => extractImages(file, opts.outputDir, passwordFrom(opts))));

program
  .command('extract-attachments')
  .description('Extract embedded file attachments.')
  .argument('<file>', 'input PDF')
  .requiredOption('--output-dir <dir>', 'directory for attachments')
  .option('--password <pw>', 'document password')
  .option('--password-env <var>', 'read password from environment variable')
  .action((file, opts) => guard(() => extractAttachments(file, opts.outputDir, passwordFrom(opts))));

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

program
  .command('validate')
  .description('Validate structure, page count, and encryption state.')
  .argument('<file>', 'input PDF')
  .option('--expect-pages <n>', 'assert an exact page count')
  .option('--expect-encrypted <bool>', 'assert encryption state (true|false)')
  .option('--password <pw>', 'document password')
  .option('--password-env <var>', 'read password from environment variable')
  .action((file, opts) =>
    guard(() =>
      validatePdf(file, {
        expectPages: opts.expectPages ? parseInt(opts.expectPages, 10) : undefined,
        expectEncrypted: opts.expectEncrypted ? opts.expectEncrypted === 'true' : undefined,
        password: passwordFrom(opts),
      }),
    ),
  );

program.parseAsync(process.argv).catch((err) => {
  const ce = err as { code?: string; exitCode?: number; message?: string };
  if (typeof ce?.code === 'string' && ce.code.startsWith('commander.')) {
    // Usage errors, --help, --version. Commander already wrote its output
    // (suppressed on stderr in JSON mode); emit the JSON equivalent here.
    process.exitCode = ce.exitCode ?? 1;
    if (jsonMode && (ce.exitCode ?? 1) !== 0) {
      const message = (ce.message ?? 'Invalid usage.').replace(/^error:\s*/i, '');
      process.stdout.write(
        JSON.stringify({ ok: false, summary: message, error: message, code: 'BAD_USAGE', warnings: [] }, null, 2) + '\n',
      );
    }
    return;
  }
  process.stderr.write(`FAIL ${err instanceof Error ? err.message : err}\n`);
  process.exitCode = 1;
});
