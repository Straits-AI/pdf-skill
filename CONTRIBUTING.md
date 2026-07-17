# Contributing to PDF Skill

Thanks for your interest in contributing! This document covers the workflow and expectations for changes.

## Development setup

Requirements: Node 20+, `qpdf`, poppler-utils, and optionally Ghostscript.

```bash
# macOS
brew install qpdf poppler ghostscript

# Debian/Ubuntu
sudo apt-get install qpdf poppler-utils ghostscript
```

```bash
cd app/pdf-toolkit
npm install
npm run build        # bundles dist/pdf.cjs and dist/api.cjs
npm run typecheck    # strict tsc --noEmit, must stay clean
npm test             # 31-scenario end-to-end smoke suite
node dist/pdf.cjs doctor --json   # verify your environment
```

## Project layout

- `app/pdf-toolkit/src/` — TypeScript source. Engines live in `operations/`, external tools are isolated behind `adapters/`, and the inspector/planner/validator implement the inspect → classify → execute → validate pipeline.
- `app/pdf-toolkit/skill/pdf-toolkit/` — the distributable agent skill (SKILL.md + bundled CLI + references).
- `app/pdf-toolkit/tests/smoke.mjs` — end-to-end tests that run every CLI command against generated fixtures.

## Making changes

1. Keep the operation contract: every operation returns a structured `OperationResult` (`ok`, `summary`, `warnings`, `data`, `manifest`). Warnings are first-class output — surface anything an agent should relay to the user.
2. Never let passwords reach logs, manifests, error details, or child-process error surfaces. Pass secrets to `run()` via `opts.secrets` so they are scrubbed.
3. New CLI commands need: a `--json`-compatible result, an entry in `skill/pdf-toolkit/references/commands.md`, and at least one smoke-test scenario.
4. After changing `src/`, sync the skill bundle:
   ```bash
   npm run build
   cp dist/pdf.cjs skill/pdf-toolkit/cli/pdf.cjs
   (cd skill && zip -rq ../../../pdf-toolkit.skill pdf-toolkit)
   ```
   CI fails if `dist/pdf.cjs` and the bundled skill CLI diverge.
5. Run `npm run typecheck && npm test` before opening a PR.

## Scope and non-goals

The toolkit is an orchestration layer over specialized engines (pdf-lib, qpdf, poppler, ghostscript) — not a new PDF parser. Out of scope by design: password cracking or permission bypass, pixel-perfect arbitrary editing of existing content, and faking redaction with visual overlays. See `app/pdf-toolkit/docs/architecture.md` for the roadmap (OCR, true redaction, annotations, table extraction).

## Reporting bugs

Open a GitHub issue with the command you ran, the JSON output (redact any sensitive paths/values), and `pdf doctor --json` output. For security issues, see [SECURITY.md](SECURITY.md).
