#!/usr/bin/env node
// Typechecks each mod folder. Uses the engine-laid tsconfig when present, else
// a temporary one pointing at $CLAUDE_CODE_DTS, else skips.
import { existsSync, mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const mods = ['workbench', 'workbench-hq', 'workbench-memory'].map((m) => join(root, 'plugins', m));

function hasTs(dir) {
  if (!existsSync(dir)) return false;
  return readdirSync(dir, { withFileTypes: true, recursive: true }).some(
    (e) => e.isFile() && /\.tsx?$/.test(e.name) && !/node_modules/.test(e.parentPath ?? e.path),
  );
}
function run(cfg) {
  const r = spawnSync(process.execPath, [tsc, '-p', cfg, '--noEmit'], { stdio: 'inherit' });
  return r.status ?? 1;
}

let failed = false;
let ranAny = false;
for (const mod of mods) {
  if (!hasTs(mod)) continue;
  const engineCfg = join(mod, '.claude-plugin', 'types', 'tsconfig.json');
  if (existsSync(engineCfg)) {
    ranAny = true;
    if (run(engineCfg) !== 0) failed = true;
  } else if (process.env.CLAUDE_CODE_DTS && existsSync(process.env.CLAUDE_CODE_DTS)) {
    const dir = mkdtempSync(join(tmpdir(), 'wb-tsc-'));
    const cfg = join(dir, 'tsconfig.json');
    // The shape claude-code.d.ts documents for a hooks module: no DOM, no Node types.
    writeFileSync(cfg, JSON.stringify({
      compilerOptions: {
        target: 'es2023', lib: ['es2023'], types: [],
        module: 'esnext', moduleResolution: 'bundler',
        strict: true, noUncheckedIndexedAccess: true, noEmit: true, skipLibCheck: true,
        jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Fragment',
      },
      files: [resolve(process.env.CLAUDE_CODE_DTS)],
      include: [join(mod, '**/*.ts'), join(mod, '**/*.tsx')],
      exclude: [join(mod, '**/node_modules')],
    }));
    ranAny = true;
    try {
      if (run(cfg) !== 0) failed = true;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else {
    console.log(`typecheck skipped: no Claude Code types (${mod})`);
  }
}
if (!ranAny && !failed) console.log('typecheck skipped: no Claude Code types or no sources');
process.exit(failed ? 1 : 0);
