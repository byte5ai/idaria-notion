#!/usr/bin/env node
/**
 * test.mjs — bundle each `tests/*.test.ts` with esbuild and run it with the
 * built-in `node:test` runner. No extra test dependency: esbuild is already
 * the build tool, and bundling resolves the `.js` import specifiers to the
 * `.ts` sources the same way the plugin build does.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { build } from 'esbuild';

const root = process.cwd();
const outDir = join(root, 'out', 'test');
rmSync(outDir, { recursive: true, force: true });

const tests = readdirSync(join(root, 'tests')).filter((f) => f.endsWith('.test.ts'));
if (tests.length === 0) {
  console.error('no tests found in tests/');
  process.exit(1);
}

await build({
  entryPoints: tests.map((f) => join(root, 'tests', f)),
  outdir: outDir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  logLevel: 'warning',
  external: ['@omadia/plugin-api', 'pg', 'zod'],
});

const files = readdirSync(outDir)
  .filter((f) => f.endsWith('.test.mjs'))
  .map((f) => join(outDir, f));
const run = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(run.status ?? 1);
