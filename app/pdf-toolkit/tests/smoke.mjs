#!/usr/bin/env node
/**
 * Smoke tests: run every CLI command end-to-end against generated fixtures
 * and assert structured results. Requires dist/pdf.cjs (run build first).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'dist', 'pdf.cjs');
const FIX = join(ROOT, 'fixtures');
const OUT = await mkdtemp(join(tmpdir(), 'pdftk-test-'));

let passed = 0;
let failed = 0;
const failures = [];

async function pdf(...args) {
  const { stdout } = await run('node', [CLI, ...args, '--json'], { maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, error: err.message });
    console.log(`  FAIL ${name}: ${err.message}`);
  }
}

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

console.log(`pdf-toolkit smoke tests\nCLI: ${CLI}\nOUT: ${OUT}\n`);

await check('doctor', async () => {
  const r = await pdf('doctor');
  assert(r.ok === true, `environment not ready: ${r.summary}`);
});

await check('inspect report', async () => {
  const r = await pdf('inspect', join(FIX, 'report.pdf'));
  assert(r.ok && r.data.pages === 12, 'expected 12 pages');
  assert(r.data.formType === 'none', 'expected no form');
  assert(r.data.pageTypes.digital === 12, 'expected 12 digital pages');
});

await check('inspect form fields', async () => {
  const r = await pdf('inspect', join(FIX, 'application.pdf'));
  assert(r.ok && r.data.formType === 'acroform' && r.data.formFields === 6, `expected acroform/6, got ${r.data.formType}/${r.data.formFields}`);
});

await check('inspect detects scanned pages', async () => {
  const r = await pdf('inspect', join(FIX, 'scanned.pdf'));
  assert(r.ok && r.data.pageTypes.scanned === 2, `expected 2 scanned pages, got ${JSON.stringify(r.data.pageTypes)}`);
  assert(r.warnings.some((w) => /OCR/i.test(w)), 'expected OCR warning');
});

await check('merge', async () => {
  const out = join(OUT, 'merged.pdf');
  const r = await pdf('merge', join(FIX, 'report.pdf'), join(FIX, 'letterhead.pdf'), '-o', out);
  assert(r.ok && r.data.pages === 15, 'expected 15 merged pages');
  const v = await pdf('validate', out, '--expect-pages', '15');
  assert(v.ok && v.data.valid, 'merged output failed validation');
});

await check('split', async () => {
  const r = await pdf('split', join(FIX, 'report.pdf'), '--ranges', '1-5;6-10;11-12', '--output-dir', join(OUT, 'parts'));
  assert(r.ok && r.data.files.length === 3, 'expected 3 parts');
  assert(r.data.files[0].pages.length === 5, 'part 1 should have 5 pages');
});

await check('extract-pages', async () => {
  const out = join(OUT, 'excerpt.pdf');
  const r = await pdf('extract-pages', join(FIX, 'report.pdf'), '--pages', '1-3,8,12', '-o', out);
  assert(r.ok && r.data.pageCount === 5, 'expected 5 extracted pages');
});

await check('delete-pages', async () => {
  const out = join(OUT, 'deleted.pdf');
  const r = await pdf('delete-pages', join(FIX, 'report.pdf'), '--pages', '1,12', '-o', out);
  assert(r.ok && r.data.remaining === 10, 'expected 10 remaining pages');
});

await check('reorder', async () => {
  const out = join(OUT, 'reordered.pdf');
  const r = await pdf('reorder', join(FIX, 'report.pdf'), '--order', '3,1,2,4-12', '-o', out);
  assert(r.ok, 'reorder failed');
  const t = await pdf('extract', out, '--pages', '1');
  assert(/Section 3/.test(t.data.text), 'page 1 should now be Section 3');
});

await check('rotate', async () => {
  const out = join(OUT, 'rotated.pdf');
  const r = await pdf('rotate', join(FIX, 'report.pdf'), '--pages', '2,4', '--degrees', '90', '-o', out);
  assert(r.ok, 'rotate failed');
});

await check('form inspect', async () => {
  const r = await pdf('form', 'inspect', join(FIX, 'application.pdf'));
  assert(r.ok && r.data.fields.length === 6, 'expected 6 fields');
  assert(r.data.fields.some((f) => f.type === 'dropdown' && f.options.includes('Premium')), 'dropdown options missing');
});

await check('form fill + flatten', async () => {
  const out = join(OUT, 'filled.pdf');
  const r = await pdf('form', 'fill', join(FIX, 'application.pdf'), '--data', join(FIX, 'applicant.json'), '--flatten', '-o', out);
  assert(r.ok, `fill failed: ${r.error}`);
  assert(r.data.filled.length === 6, `expected 6 filled, got ${r.data.filled.length}`);
  assert(r.data.unmatched.includes('unknown_key'), 'expected unmatched key report');
  const t = await pdf('extract', out);
  assert(/Soh Wei Meng/.test(t.data.text), 'filled value not visible after flatten');
});

await check('form clear', async () => {
  const filled = join(OUT, 'filled2.pdf');
  await pdf('form', 'fill', join(FIX, 'application.pdf'), '--data', join(FIX, 'applicant.json'), '-o', filled);
  const out = join(OUT, 'cleared.pdf');
  const r = await pdf('form', 'clear', filled, '-o', out);
  assert(r.ok, 'clear failed');
});

await check('template fill', async () => {
  const out = join(OUT, 'invoice.pdf');
  const r = await pdf('template', 'fill', join(FIX, 'invoice-template.json'), '--data', join(FIX, 'invoice-data.json'), '-o', out);
  assert(r.ok, `template fill failed: ${r.error}`);
  const t = await pdf('extract', out);
  assert(/Acme Corporation/.test(t.data.text) && /INV-2026-0042/.test(t.data.text), 'template values missing');
});

await check('template batch from CSV', async () => {
  const r = await pdf('template', 'batch', join(FIX, 'invoice-template.json'), '--data', join(FIX, 'participants.csv'), '--output-dir', join(OUT, 'batch'), '--name-pattern', 'invoice-{{invoice_no}}');
  assert(r.ok && r.data.succeeded.length === 3, `expected 3 docs, got ${JSON.stringify(r.data.succeeded)}`);
});

await check('add-text', async () => {
  const out = join(OUT, 'named.pdf');
  const r = await pdf('add-text', join(FIX, 'letterhead.pdf'), '--page', '1', '--text', 'Soh Wei Meng', '--x', '80', '--y', '120', '--width', '130', '--align', 'center', '--font-size', '24', '-o', out);
  assert(r.ok, 'add-text failed');
  const t = await pdf('extract', out, '--pages', '1');
  assert(/Soh Wei Meng/.test(t.data.text), 'added text not extractable');
});

await check('add-image', async () => {
  const img = join(OUT, 'qr.png');
  await run('node', ['-e', `import('qrcode').then(q=>q.default.toFile('${img}','hello',{width:200}))`], { cwd: ROOT });
  const out = join(OUT, 'imaged.pdf');
  const r = await pdf('add-image', join(FIX, 'letterhead.pdf'), '--page', '1', '--image', img, '--x', '450', '--y', '700', '--width', '80', '-o', out);
  assert(r.ok, 'add-image failed');
});

await check('add-shape', async () => {
  const out = join(OUT, 'shaped.pdf');
  const r = await pdf('add-shape', join(FIX, 'letterhead.pdf'), '--page', '1', '--shape', 'rectangle', '--x', '40', '--y', '780', '--width', '200', '--height', '30', '--color', '#0000ff', '-o', out);
  assert(r.ok, 'add-shape failed');
});

await check('footer with tokens', async () => {
  const out = join(OUT, 'footered.pdf');
  const r = await pdf('footer', join(FIX, 'report.pdf'), '--left', 'Whyme Labs', '--center', 'Confidential', '--right', 'Page {page} of {total}', '--exclude-pages', '1', '-o', out);
  assert(r.ok && r.data.pages === 11, `expected 11 pages, got ${r.data.pages}`);
  const t = await pdf('extract', out, '--pages', '2');
  assert(/Page 2 of 12/.test(t.data.text), 'footer token expansion failed');
});

await check('page-number', async () => {
  const out = join(OUT, 'numbered.pdf');
  const r = await pdf('page-number', join(FIX, 'report.pdf'), '--exclude-pages', '1', '-o', out);
  assert(r.ok, 'page-number failed');
});

await check('watermark preset tiled', async () => {
  const out = join(OUT, 'watermarked.pdf');
  const r = await pdf('watermark', join(FIX, 'letterhead.pdf'), '--preset', 'CONFIDENTIAL', '--repeat', '-o', out);
  assert(r.ok, 'watermark failed');
  assert(r.warnings.some((w) => /not redaction/i.test(w)), 'expected redaction caveat warning');
});

await check('stamp', async () => {
  const out = join(OUT, 'stamped.pdf');
  const r = await pdf('stamp', join(FIX, 'letterhead.pdf'), '--preset', 'APPROVED', '-o', out);
  assert(r.ok, 'stamp failed');
});

await check('encrypt + permissions + decrypt', async () => {
  const enc = join(OUT, 'protected.pdf');
  const r = await pdf('encrypt', join(FIX, 'report.pdf'), '--user-password', 'viewer-pw', '--owner-password', 'owner-pw', '--deny-copy', '--allow-print', 'low-resolution', '-o', enc);
  assert(r.ok, `encrypt failed: ${r.error}`);
  assert(!JSON.stringify(r).includes('viewer-pw'), 'password leaked into result');
  const p = await pdf('permissions', enc, '--password', 'owner-pw');
  assert(p.ok && p.data.encrypted === true, 'expected encrypted=true');
  assert(/low/.test(p.data.permissions.print ?? ''), 'expected print=low');
  const dec = join(OUT, 'unlocked.pdf');
  const d = await pdf('decrypt', enc, '--password', 'viewer-pw', '-o', dec);
  assert(d.ok, `decrypt failed: ${d.error}`);
  const v = await pdf('validate', dec);
  assert(v.ok && v.data.valid, 'decrypted file invalid');
});

await check('decrypt rejects wrong password', async () => {
  const enc = join(OUT, 'protected2.pdf');
  await pdf('encrypt', join(FIX, 'report.pdf'), '--user-password', 'right-pw', '-o', enc);
  let threw = false;
  try {
    await pdf('decrypt', enc, '--password', 'wrong-pw', '-o', join(OUT, 'nope.pdf'));
  } catch {
    threw = true;
  }
  assert(threw, 'wrong password should fail');
});

await check('compress', async () => {
  const out = join(OUT, 'compressed.pdf');
  const r = await pdf('compress', join(FIX, 'report.pdf'), '--profile', 'email', '-o', out);
  assert(r.ok, `compress failed: ${r.error}`);
  assert(r.data.originalSize > 0 && r.data.outputSize > 0, 'sizes missing');
  const v = await pdf('validate', out);
  assert(v.ok && v.data.valid, 'compressed output invalid');
});

await check('extract formats', async () => {
  const md = await pdf('extract', join(FIX, 'report.pdf'), '--format', 'markdown', '--pages', '1-2');
  assert(/## Page 1/.test(md.data.text), 'markdown page markers missing');
  const js = await pdf('extract', join(FIX, 'report.pdf'), '--format', 'json', '--pages', '1-3');
  const parsed = JSON.parse(js.data.text);
  assert(parsed.pages.length === 3, 'json extraction page count wrong');
});

await check('extract-images', async () => {
  const r = await pdf('extract-images', join(FIX, 'scanned.pdf'), '--output-dir', join(OUT, 'imgs'));
  assert(r.ok && r.data.files.length >= 2, 'expected at least 2 images');
});

await check('to-image', async () => {
  const r = await pdf('to-image', join(FIX, 'report.pdf'), '--pages', '1-2', '--output-dir', join(OUT, 'render'));
  assert(r.ok && r.data.files.length === 2, 'expected 2 rendered pages');
  const size = (await stat(r.data.files[0])).size;
  assert(size > 1000, 'rendered image suspiciously small');
});

await check('validate expectations', async () => {
  const bad = await pdf('validate', join(FIX, 'report.pdf'), '--expect-pages', '99');
  assert(bad.ok && bad.data.valid === false, 'expected validation failure for wrong page count');
});

await check('sanitize strips metadata', async () => {
  const out = join(OUT, 'sanitized.pdf');
  const r = await pdf('sanitize', join(FIX, 'report.pdf'), '-o', out);
  assert(r.ok, 'sanitize failed');
  const i = await pdf('inspect', out);
  assert(!i.data.metadata.title && !i.data.metadata.author, 'metadata not stripped');
});

await check('plan routes intent', async () => {
  const r = await pdf('plan', join(FIX, 'application.pdf'), '--intent', 'fill this application form');
  assert(r.ok && r.data.plan.some((op) => op.type === 'fill_form'), 'plan should include fill_form');
  assert(r.data.plan.some((op) => op.type === 'validate'), 'plan should end with validate');
  const r2 = await pdf('plan', join(FIX, 'scanned.pdf'), '--intent', 'extract the text');
  assert(r2.data.blockers.some((b) => /OCR/i.test(b)), 'expected OCR blocker for scanned doc');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(JSON.stringify(failures, null, 2));
  process.exit(1);
}
