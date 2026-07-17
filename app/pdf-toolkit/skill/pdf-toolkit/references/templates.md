# Template System

Declarative JSON mappings over static (non-fillable) PDFs. Discover a layout once, save the mapping, reuse it indefinitely — for certificates, invoices, letters, badges, statements.

Contents: schema · field types · data binding · overflow · batch generation · workflow for mapping a new layout

## Schema

```json
{
  "templateId": "invoice-v1",
  "basePdf": "invoice-base.pdf",
  "description": "Simple invoice overlay",
  "fields": [
    { "name": "customer_name", "type": "text", "page": 1,
      "x": 35, "y": 77, "width": 90, "height": 6, "fontSize": 12 }
  ]
}
```

- `templateId` (required), `fields` (required array).
- `basePdf` is resolved relative to the template file; override per run with `--input`.
- Coordinates are **millimetres from the top-left corner** of the page. `fontSize` is in points.

## Field types

| type | binds | key options |
|---|---|---|
| `text` | string | `fontSize`, `font`, `fontFile`, `color`, `align` (left/center/right), `overflow` |
| `multiline-text` | string (wraps, `\n` honoured) | + `maxLines`, `lineHeight` |
| `date` | date string or empty (= today) | `dateFormat` tokens `YYYY MM DD HH mm` |
| `image` | path to PNG/JPEG | `width`, `height` (mm; aspect kept if only width) |
| `qr` | string encoded as QR | `size` (mm) |
| `barcode` | string encoded as barcode | `barcodeType` (default `code128`; any bwip-js type), `width`, `height` |
| `checkmark` | presence renders a tick | `size` (mm) |
| `line` | — | `width` (length, mm), `height` (thickness, mm) |
| `rectangle` | — | `width`, `height`, `color` |

Common options: `page` (1-based), `x`, `y` (mm), `color` (`#rrggbb`, `rgb(r,g,b)`, or named), `opacity` (0–1), `value` (static text or `"{{key}}"` interpolation).

Fonts: built-ins are `helvetica`, `helvetica-bold`, `helvetica-oblique`, `times`, `times-bold`, `courier`, `courier-bold`. For CJK/other scripts set `fontFile` (TTF/OTF, resolved from the working directory).

## Data binding

- A field's value comes from `data[field.name]`, unless the field has a `value` — then `value` is used, with `{{key}}` placeholders interpolated from the data row.
- Missing keys render as empty strings.
- Preview a layout without data: `pdf template fill tpl.json -o preview.pdf` renders `{field.name}` placeholders.

## Overflow behaviour (`overflow`)

- `shrink` (default for `text`): reduce font size until the value fits `width`, floor 5pt.
- `wrap` (default for `multiline-text`): wrap into the box; combine with `maxLines`.
- `clip`: draw as-is and warn.
- `error`: skip the field and warn.

Overflow events appear in result `warnings`. Test long values before production use.

## Batch generation

```bash
pdf template batch certificate-template.json --data participants.csv \
  --output-dir certificates/ --name-pattern "certificate-{{name}}"
```

- Data: `.json` (array of objects), `.jsonl`, or `.csv` (first row = headers, quoted fields supported).
- One PDF per row; `--name-pattern` interpolates row values (default `{templateId}-{index}`).
- `batch-manifest.json` in the output dir lists `succeeded` and `failed` rows separately — always check it.

## Workflow: mapping a new layout

1. Render the base PDF: `pdf to-image base.pdf --pages 1 --output-dir preview/`.
2. Open the PNG; estimate field positions. The render is 150 DPI: `mm = pixels ÷ 150 × 25.4` from the top-left.
3. Write the template JSON; preview with placeholders: `pdf template fill tpl.json -o preview.pdf`.
4. Render `preview.pdf` and compare against step 1; adjust coordinates.
5. Test with real data, including the longest expected values; check overflow warnings.
6. Save the template with the base PDF — it is now a reusable asset.
