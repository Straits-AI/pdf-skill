# Architecture

The toolkit is an orchestration layer over specialized engines — no single PDF library is the product.

```
User or Agent
     │
     ▼
Intent Parser  (planner/classify.ts — intent + inspection → operation plan + blockers)
     │
     ▼
PDF Inspector  (inspector/inspect.ts — first-class capability, drives routing)
     │
     ▼
Operation Planner ──▶ engines ──▶ Validation Engine (validators/validate.ts)
     │
     ▼
Output PDF + Operation Manifest
```

## Engine responsibilities (adapters/)

| Engine | Backend | Responsibilities |
|---|---|---|
| Structural | pdf-lib | merge, split, page surgery, rotation |
| Form | pdf-lib | AcroForm inspect/fill/clear/flatten |
| Template | pdf-lib + qrcode + bwip-js | declarative overlays, batch generation |
| Overlay | pdf-lib + fontkit | text/image/shape insertion, custom fonts |
| Security | qpdf | AES-256 encrypt/decrypt, permissions |
| Compression | Ghostscript → qpdf fallback | profiles, linearization, flate recompression |
| Extraction | poppler | text, images, attachments |
| Rendering | poppler | page rasterization for validation/previews |
| Validation | qpdf + poppler | structure, assertions, hashing |

Each adapter exposes a small typed interface (`adapters/qpdf.ts`, `poppler.ts`, `pdfLib.ts`), so an engine can be replaced (e.g. swapping the template backend for pdfme) without touching operations.

## Operation result contract

Every operation returns `OperationResult`:

```json
{
  "ok": true,
  "operation": "fill_form",
  "input": ["application.pdf"],
  "output": "completed.pdf",
  "summary": "Filled 6 field(s) ...",
  "warnings": ["Form was flattened; fields are no longer editable."],
  "data": { "filled": [...], "unmatched": [...] },
  "manifest": { "operations": [...], "engine": ["pdf-lib"], "durationMs": 42 }
}
```

Passwords are never included in results, warnings, manifests, or logs.

## Routing invariants

1. Inspection precedes modification.
2. Encrypted input without credentials stops the pipeline (`ENCRYPTED_INPUT`).
3. Signed documents produce a signature-invalidation warning before any edit.
4. Scanned pages route away from text-layer operations (extraction reports them; OCR is the roadmap answer).
5. Every modifying pipeline ends in validation; visually sensitive operations add a render-and-look step.
6. Outputs are new files — originals are never modified in place.

## Coordinate systems

- CLI overlay commands: PDF points, bottom-left origin.
- Template JSON: millimetres, top-left origin (visual-designer convention).

## Roadmap mapping (from the product memo)

- Phase 2 remainder: XFA handling, richer table fields in templates
- Phase 3: true redaction with extraction-proof validation, annotations
- Phase 4: OCR engine (local + managed), schema/table extraction
- Phase 5: browser template designer
- Phase 6: containerized worker, managed API, audit logs, tenant isolation
