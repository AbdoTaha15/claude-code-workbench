// Applies a plan from planProfile: each item's ops run in order, `claude` through runClaude, files and settings
// through the setup ledger, other programs through runNode. CLI changes with an undo go into the profile ledger.
// An item failure never throws; a corrupt ledger throws (LedgerError) before anything runs.
// Secret-bearing `mcp add-json` JSON never reaches a ledger or the returned report.
import { spawnSync } from 'node:child_process';
import { MAX_BUFFER, findCmdShim, quoteForCmd, runClaude } from './claude.mjs';
import { loadProfileLedger, recordCommand, recordStep, recordStepEntry } from './profile-ledger.mjs';
import { loadLedger, recordAndWriteFile, recordAndWriteJson, undoAll } from '../ledger.mjs';
import { marketplaceKey, readState } from './state.mjs';
import { STEPS, commandOp } from './plan.mjs';

const REDACTED = '<redacted>';
const DEPENDENCY_FAILED = 'its marketplace failed to add';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const firstLine = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean);

const isAddJson = (args) => Array.isArray(args) && args[0] === 'mcp' && args[1] === 'add-json' && args.length > 3;
const redactArgs = (args) => (isAddJson(args) ? [...args.slice(0, 3), REDACTED, ...args.slice(4)] : args);
const redactOp = (op) => (op.kind === 'claude' ? { ...op, args: redactArgs(op.args) } : op);
const redactItem = (it) => ({ ...it, ops: (it.ops ?? []).map(redactOp), ...(it.actual ? { actual: it.actual.map(redactOp) } : {}) });

/** `msg` with the add-json JSON and its env/headers values replaced, in case `claude` echoes them back. */
function scrub(msg, args) {
  if (!isAddJson(args)) return msg;
  const secrets = [args[3]];
  try {
    const c = JSON.parse(args[3]);
    for (const k of ['env', 'headers']) if (isObj(c?.[k])) secrets.push(...Object.values(c[k]).filter((v) => typeof v === 'string'));
  } catch {}
  return secrets
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce((m, s) => m.split(s).join(REDACTED), msg);
}

/**
 * How to spawn `command` without a shell. On Windows a program found on PATH only as a .cmd/.bat shim (npm, for
 * example) runs through `cmd.exe /d /s /c` with claude.mjs's quoting, which refuses %, " and newlines.
 */
export function nodeSpawn(command, { platform = process.platform, env = process.env } = {}) {
  const [bin, ...args] = command;
  const opts = { encoding: 'utf8', shell: false, maxBuffer: MAX_BUFFER };
  const found = platform === 'win32' ? findCmdShim(bin, env, ['.com', '.exe', '.bat', '.cmd']) : null;
  if (!found || !/\.(cmd|bat)$/i.test(found)) return { file: bin, args, opts };
  return { file: 'cmd.exe', args: ['/d', '/s', '/c', `"${quoteForCmd([found, ...args])}"`], opts: { ...opts, windowsVerbatimArguments: true } };
}

export function defaultRunNode(command) {
  const { file, args, opts } = nodeSpawn(command);
  return spawnSync(file, args, opts);
}

/** The name `claude plugin marketplace list --json` gives the marketplace added from `url`, or null. */
function marketplaceName(ctx, url) {
  const r = ctx.claude(['plugin', 'marketplace', 'list', '--json']);
  if (!r.ok) return null;
  let list;
  try {
    list = JSON.parse(r.stdout);
  } catch {
    return null;
  }
  const want = marketplaceKey(url);
  const hit = Array.isArray(list) ? list.find((m) => isObj(m) && typeof m.name === 'string' && m.name && marketplaceKey(m) === want) : undefined;
  return hit?.name ?? null;
}

async function runClaudeOp(op, ctx, rec, notes) {
  const r = ctx.claude(op.args);
  if (!r.ok) throw new Error(scrub(firstLine(r.stderr) ?? `claude ${op.args.slice(0, 2).join(' ')} exited with status ${r.status}`, op.args));
  let inverse = op.inverse ?? null;
  if (op.needsName) {
    const url = op.args[3];
    const name = marketplaceName(ctx, url);
    if (name) inverse = ['plugin', 'marketplace', 'remove', name, '--scope', 'user'];
    else notes.push(`could not find the name of ${url} in \`claude plugin marketplace list\`; undo will not remove it`);
  }
  if (inverse) await recordCommand(ctx.home, { ...rec, command: redactArgs(op.args), inverse });
}

function runNodeOp(command, ctx) {
  let r;
  try {
    r = ctx.runNode(command);
  } catch (e) {
    throw new Error(firstLine(e?.message) ?? `${command[0]} could not be started`);
  }
  if (r?.error || r?.status !== 0) {
    throw new Error(firstLine(r?.stderr) ?? firstLine(r?.error?.message) ?? `${command[0]} exited with status ${r?.status}`);
  }
}

async function runOp(op, ctx, rec, notes) {
  if (op.kind === 'claude') return runClaudeOp(op, ctx, rec, notes);
  if (op.kind === 'node') return runNodeOp(op.command, ctx);
  if (op.kind === 'json') return recordAndWriteJson(ctx.home, { step: op.step, file: op.file, pointer: op.pointer, value: op.value, mode: op.mode });
  if (op.kind === 'file') return recordAndWriteFile(ctx.home, { step: op.step, file: op.file, content: op.content, executable: op.executable });
  throw new Error(`unknown op kind "${op.kind}"`);
}

/**
 * A workbench step, planned again now (plugins this run installed are visible): its writes go through the setup
 * ledger under the step's own name, and its commands not already satisfied by the state run. `actual` collects
 * each op as it runs. Returns the step's notes.
 */
async function runStep(name, ctx, rec, notes, actual) {
  const mod = ctx.steps[name];
  if (!mod) throw new Error(`unknown workbench step "${name}"`);
  const p = mod.plan({ home: ctx.home, cwd: ctx.home, pathEnv: ctx.pathEnv, areas: [] });
  let changed = false;
  try {
    for (const w of p.writes) {
      const op =
        w.kind === 'file'
          ? { kind: 'file', file: w.file, content: w.value, executable: !!w.executable, step: name }
          : { kind: 'json', file: w.file, pointer: w.pointer, value: w.value, mode: w.mode, step: name };
      // A write that is already in place adds no setup-ledger entry: the profile did not make it, so undo must not touch it.
      const before = (await loadLedger(ctx.home)).entries.length;
      await runOp(op, ctx, rec, notes);
      const entries = (await loadLedger(ctx.home)).entries;
      if (entries.length > before) {
        const e = entries[entries.length - 1];
        await recordStepEntry(ctx.home, { kind: e.kind, step: e.step, file: e.file, pointer: e.pointer });
        changed = true;
      }
      actual.push(op);
    }
    const state = readState(ctx.home);
    for (const op of p.commands.map((c) => commandOp(c, state)).filter(Boolean)) {
      await runOp(op, ctx, { ...rec, step: name }, notes);
      changed = true;
      actual.push(op);
    }
  } finally {
    if (changed) await recordStep(ctx.home, name);
  }
  return p.notes ?? [];
}

/** The user-scope config an MCP `update` item is about to replace, or undefined. */
function serverBeforeUpdate(it, home) {
  if (it.section !== 'mcpServers' || it.action !== 'update') return undefined;
  const servers = readState(home).mcpServers;
  const name = it.id.slice('mcpServers:'.length);
  return Object.hasOwn(servers, name) ? { name, config: servers[name] } : undefined;
}

/** Best effort: add the old config back after the update removed it and then failed. Never recorded. */
function restoreServer(ctx, { name, config }) {
  const args = ['mcp', 'add-json', name, JSON.stringify(config), '-s', 'user'];
  let ok = false;
  try {
    ok = ctx.claude(args).ok;
  } catch {}
  return { ok, args };
}

/**
 * Apply `{ items, updateChecks }` to `home`. Returns `{ applied, skipped, failed: [{ item, error }], checks }`.
 * `env` and `bin` go to runClaude (WORKBENCH_CLAUDE_BIN in `env` picks the binary); `steps` and `pathEnv` are for
 * re-planning workbench steps.
 */
export async function applyPlan({ items, updateChecks = [] }, { home, runNode = defaultRunNode, env = process.env, bin, steps = STEPS, pathEnv = env.PATH ?? env.Path ?? '' } = {}) {
  // Both ledgers must be readable before anything changes; undoAll without apply only loads and validates.
  await loadProfileLedger(home);
  await undoAll(home, { apply: false });

  const ctx = { home, runNode, steps, pathEnv, claude: (args) => runClaude(args, { bin, env }) };
  const out = { applied: [], skipped: [], failed: [], checks: [] };
  const failedIds = new Set();

  for (const it of items) {
    if (it.action === 'present') continue;
    if (it.action === 'skip') {
      out.skipped.push(redactItem(it));
      continue;
    }
    if (it.dependsOn && failedIds.has(it.dependsOn)) {
      out.skipped.push(redactItem({ ...it, action: 'skip', reason: DEPENDENCY_FAILED }));
      continue;
    }
    const notes = [];
    const actual = [];
    const stepOp = it.ops.find((o) => o.kind === 'step');
    const rec = { id: it.id, section: it.section };
    let error = null;
    let stepNotes = [];
    let restored;
    const oldServer = serverBeforeUpdate(it, home);
    const ran = [];
    try {
      // a workbench item's other ops are a preview from planning time: only the step op runs
      if (stepOp) stepNotes = await runStep(stepOp.step, ctx, rec, notes, actual);
      else
        for (const op of it.ops) {
          await runOp(op, ctx, rec, notes);
          ran.push(op);
        }
    } catch (e) {
      error = firstLine(e?.message) ?? 'failed';
    }
    if (error !== null && oldServer && ran.some((op) => op.kind === 'claude' && op.args[0] === 'mcp' && op.args[1] === 'remove')) {
      const r = restoreServer(ctx, oldServer);
      restored = r.ok;
      error = scrub(error, r.args);
    }
    if (stepOp && error === null && actual.length === 0) {
      // e.g. statusline when workbench-hq did not install: say why instead of reporting it applied
      out.skipped.push(redactItem({ ...it, action: 'skip', reason: stepNotes[0] ?? 'nothing left to do' }));
      continue;
    }
    const done = redactItem({ ...it, ...(notes.length ? { notes } : {}), ...(stepOp ? { actual } : {}) });
    if (error === null) out.applied.push(done);
    else {
      failedIds.add(it.id);
      out.failed.push({ item: done, error, ...(restored === undefined ? {} : { restored }) });
    }
  }

  for (const { args } of updateChecks) {
    let r;
    try {
      r = ctx.claude(args);
    } catch (e) {
      r = { ok: false, stderr: e?.message };
    }
    out.checks.push(r.ok ? { args, ok: true } : { args, ok: false, error: firstLine(r.stderr) ?? `exited with status ${r.status}` });
  }
  return out;
}
