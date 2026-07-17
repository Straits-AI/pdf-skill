# PDF Toolkit

Agent-native PDF operations: inspect, edit, fill, transform, secure, extract, and validate PDF documents through one coherent CLI and structured API.

PDF handling is expressed through **document intent**, not low-level PDF manipulation commands. The toolkit inspects a document, classifies the job, routes to the right engine, executes, and validates the output — returning structured results, warnings, and machine-readable manifests for every operation.

This repository contains the TypeScript source. The distributable agent skill (bundled CLI + `SKILL.md`) is built from it.

## Quick start

Requires Node 20+, `qpdf`, and poppler-utils. Ghostscript is optional (better compression).

```bash
npm install
npm run build        # bundles dist/pdf.cjs (self-contained CLI) and dist/api.cjs
node dist/pdf.cjs doctor --json
```

```bash
node dist/pdf.cjs inspect contract.pdf --json
node dist/pdf.cjs merge agreement.pdf appendix.pdf -o complete-agreement.pdf
node dist/pdf.cjs form fill application.pdf --data applicant.json --flatten -o completed.pdf
node dist/pdf.cjs watermark document.pdf --text "CONFIDENTIAL" --opacity 0.15 --rotation 45 -o out.pdf
node dist/pdf.cjs compress report.pdf --profile email -o report-small.pdf
node dist/pdf.cjs validate complete-agreement.pdf --json
```

## What's implemented (MVP)

- **Inspection** — pages, encryption, signatures, AcroForm/XFA detection, scan detection, fonts, attachments, metadata, structural check
- **Structural** — merge, split, extract/delete/reorder/rotate pages
- **Forms** — inspect, fill (JSON), clear, flatten
- **Templates** — declarative JSON mappings (mm, top-left), text/multiline/date/image/QR/barcode/checkmark/line/rectangle fields, preview, batch generation from JSON/JSONL/CSV
- **Overlays** — add text/images/shapes at PDF coordinates
- **Headers/footers/page numbers** — slots, tokens, ranges, exclusions
- **Watermarks/stamps** — text, presets (DRAFT, CONFIDENTIAL, ...), tiled, per-page
- **Security** — AES-256 encryption, user/owner passwords, permission flags, decryption, permissions report, metadata sanitize
- **Compression** — profiles (lossless/email/web/print/aggressive/grayscale/archive), target sizes, never-grows guard
- **Extraction** — text/Markdown/JSON per page, embedded images, attachments
- **Rendering** — pages to PNG/JPEG
- **Validation** — structural check, page-count/encryption assertions, SHA-256
- **Planning** — `pdf plan --intent "..."` classifies intent and lists blockers

Roadmap (by design, not yet in this build): OCR, true content redaction, link annotations, visual template designer, managed API.

## Programmatic API

```js
const { runOperation } = require('./dist/api.cjs');

const result = await runOperation({
  operation: 'fill_form',
  input: 'application.pdf',
  data: 'applicant.json',
  output: 'completed.pdf',
  flatten: true,
});
```

Every operation returns `{ ok, operation, output, summary, warnings, data, manifest }`.

## Development

```bash
npm run fixtures     # generate fixtures/
npm test             # end-to-end smoke suite (31 scenarios)
npm run typecheck    # tsc --noEmit (strict, clean)
```

Engines: pdf-lib (pages/forms/overlays/templates), qpdf (encryption/validation/compression), poppler (info/text/render/images), qrcode + bwip-js (codes), fontkit (custom fonts). Adapters isolate each engine so it can be replaced.

See [docs/architecture.md](docs/architecture.md).
