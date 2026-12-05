// The only way the workbench runs `claude`. A bare word given to `claude` starts a real model session, so the
// first argument must be a known subcommand and no shell is ever involved.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED = ['plugin', 'mcp', 'auth', 'update', '--version'];

/** Quote args for `cmd.exe /d /s /c` (Windows .cmd shims only). Pure; unit-tested on any platform. */
export function quoteForCmd(args) {
  if (args.some((a) => /[%"\r\n]/.test(a))) throw new Error('refused: argument cannot be passed safely through cmd.exe');
  return args
    .map((a) => {
      if (a !== '' && !/[\s&|<>^()!]/.test(a)) return a;
      return `"${a}"`;
    })
    .join(' ');
}

export const MAX_BUFFER = 16 * 1024 * 1024;
export const WIN_EXTS = ['.com', '.exe', '.bat', '.cmd'];

/**
 * Windows: the file `bin` names, found in PATH order (in each folder trying .com, .exe, .bat, .cmd). A bin with a
 * folder is tried in place; a bin that already has an extension is returned as is. Null when nothing matches.
 */
export function findOnPath(bin, env) {
  if (path.extname(bin)) return bin;
  const dirs = bin.includes('\\') || bin.includes('/') ? [''] : (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    for (const ext of WIN_EXTS) {
      const p = path.join(d, `${bin}${ext}`);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

/**
 * How to run `bin args` without a shell: `{ file, args, opts }`. On Windows a .cmd or .bat found first (an npm shim,
 * for example) runs through `cmd.exe /d /s /c` with quoteForCmd, which throws on an argument it cannot carry.
 * `input` is written to the program's stdin.
 */
export function spawnPlan(bin, args, { platform = process.platform, env = process.env, input } = {}) {
  const opts = { encoding: 'utf8', shell: false, maxBuffer: MAX_BUFFER, ...(input === undefined ? {} : { input }) };
  const found = platform === 'win32' ? findOnPath(bin, env) : null;
  if (!found) return { file: bin, args, opts };
  if (!/\.(cmd|bat)$/i.test(found)) return { file: found, args, opts };
  return { file: 'cmd.exe', args: ['/d', '/s', '/c', `"${quoteForCmd([found, ...args])}"`], opts: { ...opts, windowsVerbatimArguments: true } };
}

/** How runClaude would spawn `args`; throws, before anything runs, when they are refused. */
export function claudeSpawn(args, { bin, env, input, platform } = {}) {
  if (!Array.isArray(args) || args.length === 0 || args.some((a) => typeof a !== 'string') || !ALLOWED.includes(args[0])) {
    throw new Error('refused: not a claude subcommand');
  }
  const runEnv = env ?? process.env;
  const chosen = bin || runEnv.WORKBENCH_CLAUDE_BIN;
  // Safety net for tests: node's test runner sets NODE_TEST_CONTEXT in each test file's process (and spawned children
  // inherit it). There, the real `claude` would change this machine (`claude update`), so a test must pass the fake.
  if (!chosen && (process.env.NODE_TEST_CONTEXT || runEnv.NODE_TEST_CONTEXT)) {
    throw new Error('refusing to run the real claude under node --test; pass the fake (bin or WORKBENCH_CLAUDE_BIN)');
  }
  const p = spawnPlan(chosen || 'claude', args, { platform, env: runEnv, input });
  return { ...p, opts: { ...p.opts, env: runEnv } };
}

/** Run `claude args`; `input` goes to its stdin (`mcp add-json <name> -` reads the JSON there, out of the argument list). */
export function runClaude(args, opts = {}) {
  const { file, args: argv, opts: spawnOpts } = claudeSpawn(args, opts);
  const r = spawnSync(file, argv, spawnOpts);
  const status = r.status ?? (r.error ? 127 : 1);
  return { ok: status === 0, status, stdout: r.stdout ?? '', stderr: r.stderr || (r.error ? String(r.error.message) : '') };
}
