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

/**
 * Windows: the first `<bin><ext>` found on PATH, trying `exts` in order in each folder (default: `.cmd` only).
 * A bin already ending in .cmd/.bat is returned as is; any other extension gives null.
 */
export function findCmdShim(bin, env, exts = ['.cmd']) {
  if (/\.(cmd|bat)$/i.test(bin)) return bin;
  if (path.extname(bin)) return null;
  const dirs = bin.includes('\\') || bin.includes('/') ? [''] : (env.PATH ?? env.Path ?? '').split(path.delimiter);
  for (const d of dirs) {
    for (const ext of exts) {
      const p = path.join(d, `${bin}${ext}`);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

export function runClaude(args, { bin, env } = {}) {
  if (!Array.isArray(args) || args.length === 0 || args.some((a) => typeof a !== 'string') || !ALLOWED.includes(args[0])) {
    throw new Error('refused: not a claude subcommand');
  }
  const runEnv = env ?? process.env;
  bin ||= runEnv.WORKBENCH_CLAUDE_BIN || 'claude';
  let file = bin;
  let argv = args;
  const opts = { shell: false, env: runEnv, encoding: 'utf8', maxBuffer: MAX_BUFFER };
  const shim = process.platform === 'win32' ? findCmdShim(bin, runEnv) : null;
  if (shim) {
    file = 'cmd.exe';
    argv = ['/d', '/s', '/c', `"${quoteForCmd([shim, ...args])}"`];
    opts.windowsVerbatimArguments = true;
  }
  const r = spawnSync(file, argv, opts);
  const status = r.status ?? (r.error ? 127 : 1);
  return { ok: status === 0, status, stdout: r.stdout ?? '', stderr: r.stderr || (r.error ? String(r.error.message) : '') };
}
