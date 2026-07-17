## What

<!-- What does this PR change, and why? -->

## Checklist

- [ ] `npm run typecheck` passes
- [ ] `npm test` passes (31 scenarios)
- [ ] New/changed commands are documented in `skill/pdf-toolkit/references/commands.md`
- [ ] Skill bundle resynced if `src/` changed (`cp dist/pdf.cjs skill/pdf-toolkit/cli/pdf.cjs`)
- [ ] No passwords or secrets can reach logs, results, or error surfaces
