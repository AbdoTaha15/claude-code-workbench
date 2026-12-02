#!/usr/bin/env node
// Typechecks each mod folder. Uses the engine-laid tsconfig when present, else
// a temporary one pointing at $CLAUDE_CODE_DTS, else skips.
import { existsSync, mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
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
    (e) => e.isFile() && /\.ts$/.test(e.name) && !/node_modules/.test(e.parentPath ?? e.path),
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
    writeFileSync(cfg, JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, noEmit: true, skipLibCheck: true, allowJs: false },
      files: [resolve(process.env.CLAUDE_CODE_DTS)],
      include: [join(mod, '**/*.ts')],
    }));
    ranAny = true;
    if (run(cfg) !== 0) failed = true;
  } else {
    console.log(`typecheck skipped: no Claude Code types (${mod})`);
  }
}
if (!ranAny && !failed) console.log('typecheck skipped: no Claude Code types or no sources');
process.exit(failed ? 1 : 0);
