# PDF Toolkit — Command Reference

All commands accept `--json` (machine-readable output; always use it) and are run as `node cli/pdf.cjs <command> ...`. Page ranges are 1-based: `"1-5,8,12-15"`; `all` is the default where a range is optional. Passwords: `--password <pw>`, `--password-env <var>`, or the `PDF_PASSWORD` environment variable.

Contents: inspect · plan · doctor · merge · split · extract-pages · delete-pages · reorder · rotate · to-image · form · template · add-text · add-image · add-shape · header/footer · page-number · watermark · stamp · encrypt · decrypt · permissions · sanitize · compress · extract · extract-images · extract-attachments · validate

## inspect

```bash
pdf inspect document.pdf [--password PW] [--shallow]
```

Reports pages, size, PDF version, encryption/password state, digital signatures, form type (acroform/xfa/none) and field count, per-page classification (digital/scanned/empty), embedded-font gaps, attachments, metadata, structural problems, and actionable warnings.

## plan

```bash
pdf plan document.pdf --intent "fill this application form and add page numbers"
```

Classifies intent, emits the operation list, and lists blockers (encrypted, signed, XFA, scanned pages, roadmap features). Always ends modifying pipelines with a `validate` step.

## doctor

```bash
pdf doctor
```

Reports availability of Node, qpdf, poppler binaries, and Ghostscript. `ok:false` means required binaries are missing.

## merge

```bash
pdf merge a.pdf b.pdf c.pdf -o merged.pdf
```

## split

```bash
pdf split report.pdf --ranges "1-5;6-10;11-20" --output-dir parts/
```

Semicolons separate output parts → `report-part1.pdf`, `-part2.pdf`, …

## extract-pages / delete-pages / reorder / rotate

```bash
pdf extract-pages report.pdf --pages "1-3,8,12-15" -o excerpt.pdf
pdf delete-pages report.pdf --pages "2,4-6" -o trimmed.pdf
pdf reorder report.pdf --order "3,1,2,4-12" -o reordered.pdf   # must list every page once
pdf rotate scanned.pdf --pages "2,4,6" --degrees 90 -o fixed.pdf   # 0|90|180|270
```

## to-image

```bash
pdf to-image document.pdf --pages "1-3" --format png --resolution 150 --output-dir previews/
```

Renders pages for visual validation and coordinate inference. Read the PNGs to decide x/y placement before overlay commands.

Converting pixel positions in a render to overlay coordinates (points, bottom-left origin): `x_pt = x_px ÷ dpi × 72` and `y_pt = pageHeight_pt − (y_px ÷ dpi × 72)`, where `pageHeight_pt` comes from `inspect` (`pageSizePt.height`) and `dpi` is the `--resolution` used (default 150). For template JSON (mm, top-left origin) use `mm = px ÷ dpi × 25.4` with no y-flip.

## form (AcroForm)

```bash
pdf form inspect application.pdf
pdf form fill application.pdf --data applicant.json [--flatten] -o completed.pdf
pdf form clear application.pdf -o blank.pdf
pdf form flatten completed.pdf -o final.pdf
```

Data JSON is keyed by exact field name. Values: string for text/dropdown/radio, boolean for checkbox. The result reports `filled`, `unmatched` (data keys with no field), `readOnlySkipped`, and empty required fields. `--flatten` bakes values into the page (no longer editable) — keep the source as the editable version.

## template (static layouts)

See templates.md for the schema. Coordinates are mm from the top-left.

```bash
pdf template inspect invoice-template.json
pdf template fill invoice-template.json --data invoice.json -o invoice.pdf
pdf template fill invoice-template.json -o preview.pdf          # no --data: placeholder preview
pdf template batch invoice-template.json --data rows.csv --output-dir out/ --name-pattern "invoice-{{invoice_no}}"
```

Batch accepts `.json` (array), `.jsonl`, or `.csv`; writes a `batch-manifest.json` listing succeeded/failed rows separately.

## add-text / add-image / add-shape

Points, bottom-left origin. One page per invocation.

```bash
pdf add-text certificate.pdf --page 1 --text "Soh Wei Meng" --x 80 --y 120 \
  --width 130 --align center --font-size 24 --font helvetica-bold --color "#1a1a6e" -o out.pdf
pdf add-image doc.pdf --page 1 --image logo.png --x 450 --y 760 --width 80 -o out.pdf
pdf add-shape doc.pdf --page 1 --shape rectangle --x 40 --y 780 --width 200 --height 30 \
  --color "#0000ff" [--fill-color "#eeeeff"] -o out.pdf        # rectangle|ellipse|line
```

`add-text` fails with `FONT_REQUIRED` for non-Latin text unless `--font-file font.ttf` is given.

## header / footer

```bash
pdf footer report.pdf --left "Whyme Labs" --center "Confidential" \
  --right "Page {page} of {total}" --exclude-pages "1" -o out.pdf
```

Tokens: `{page}` `{total}` `{title}` `{filename}` `{date}` `{version}`. Options: `--pages`, `--exclude-pages`, `--different-first-page`, `--font`, `--font-file`, `--font-size`, `--color`, `--opacity`, `--margin`, `--title`, `--version`. `header` is identical but placed at the top.

## page-number

```bash
pdf page-number report.pdf --format "Page {page} of {total}" --position center --exclude-pages "1" -o out.pdf
```

## watermark

```bash
pdf watermark proposal.pdf --text "CONFIDENTIAL" --rotation 45 --opacity 0.12 --repeat -o out.pdf
pdf watermark proposal.pdf --preset DRAFT --pages "2-9" -o out.pdf
```

Options: `--opacity`, `--rotation`, `--font-size`, `--font-file`, `--color`, `--repeat` (tile), `--spacing`, `--pages`. Presets: DRAFT, CONFIDENTIAL, INTERNAL USE ONLY, COPY, VOID, APPROVED, REJECTED. Watermarks are overlays — underlying text stays extractable (warning included in the result).

## stamp

```bash
pdf stamp contract.pdf --preset APPROVED [--rotation -20] [--font-size 60] -o out.pdf
```

## encrypt

```bash
pdf encrypt report.pdf --user-password "viewer" --owner-password "admin" \
  --deny-copy --allow-print low-resolution -o protected.pdf
```

AES-256. Flags: `--deny-copy`, `--deny-print` or `--allow-print low-resolution|full`, `--deny-edit`, `--deny-annotate`, `--deny-form`. Passwords never appear in results or manifests. Without `--owner-password`, a random owner password is generated and discarded (`ownerPasswordGenerated: true` in the result): the user password still decrypts, but permissions cannot be changed later.

## decrypt

```bash
pdf decrypt protected.pdf --password-env PDF_PW -o unlocked.pdf
```

Requires a valid password; wrong passwords return `INVALID_PASSWORD` and nothing is produced. Never retry with guessed passwords.

## permissions

```bash
pdf permissions protected.pdf --password-env PDF_PW
```

Reports encryption status and print/extract/modify/annotate/form/assemble/accessibility flags.

## sanitize

```bash
pdf sanitize report.pdf -o clean.pdf
```

Strips title/author/subject/keywords/creator and resets dates. Page content is untouched — this is not redaction.

## compress

```bash
pdf compress presentation.pdf --profile email --target-size 8MB -o small.pdf
```

Profiles: `lossless` (structure only), `email`, `web` (linearized), `print`, `aggressive`, `grayscale`, `archive`. With Ghostscript installed, profiles downsample images; without it they fall back to lossless qpdf rewrites and the result says so. `--target-size` is a goal, not a guarantee; unmet targets produce a warning. Output never exceeds the input (falls back to a copy). Result includes `originalSize`, `outputSize`, `reductionPercentage`, `targetMet`.

## extract

```bash
pdf extract report.pdf --format text -o report.txt
pdf extract report.pdf --format markdown --pages "1-5" [--no-page-markers] -o report.md
pdf extract invoice.pdf --format json            # per-page text in result.data.text
```

Without `-o`, the payload is embedded in `result.data.text`. Pages with almost no text trigger a scanned-page warning.

## extract-images / extract-attachments

```bash
pdf extract-images scans.pdf --output-dir imgs/
pdf extract-attachments dossier.pdf --output-dir files/
```

## validate

```bash
pdf validate out.pdf [--expect-pages 12] [--expect-encrypted true] [--password-env PDF_PW]
```

Structural check (qpdf), page count/encryption assertions, size, and SHA-256. `data.valid:false` means the file failed — do not deliver it.

## Exit codes and errors

`0` = ok, `1` = failed. Frequent error codes: `ENCRYPTED_INPUT` (decrypt first), `INVALID_PASSWORD`, `FONT_REQUIRED` (pass --font-file), `BAD_PAGE_RANGE`, `BAD_TEMPLATE`, `MISSING_BINARY` (run doctor), `BAD_USAGE` (missing/unknown flags — check the command reference). With `--json`, every failure — including usage errors — is a JSON object on stdout.
