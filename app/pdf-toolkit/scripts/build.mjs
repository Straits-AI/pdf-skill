#!/usr/bin/env node
/**
 * Bundle the CLI and API into self-contained CJS files.
 * The bundled dist/pdf.cjs runs with a bare Node 20+ runtime plus external
 * binaries (qpdf, poppler) — no node_modules required.
 */
import { build } from 'esbuild';
import { chmod } from 'node:fs/promises';

const shared = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  minify: true,
  sourcemap: false,
  logLevel: 'info',
};

await build({
  ...shared,
  entryPoints: ['src/cli/index.ts'],
  outfile: 'dist/pdf.cjs',
});

await build({
  ...shared,
  entryPoints: ['src/api/index.ts'],
  outfile: 'dist/api.cjs',
});

await chmod('dist/pdf.cjs', 0o755);
console.log('Built dist/pdf.cjs and dist/api.cjs');
