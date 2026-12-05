// Plans a profile against the machine's state: returns items and their ops; performs nothing and runs nothing.
// The profile is already validated and merged for this OS. Resolved secrets appear only in an op's `input` (stdin).
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { marketplaceKey } from './state.mjs';
import { getAt, parsePointer } from '../settings-json.mjs';
import { readJsonOrNull, settingsFile } from '../steps/util.mjs';
import * as karpathy from '../steps/karpathy.mjs';
import * as statusline from '../steps/statusline.mjs';
import * as denyRules from '../steps/deny-rules.mjs';
import * as intel from '../steps/intel.mjs';

// Spec 5.7, ruling R9: Claude Code expands ${NAME} in a user-scope MCP server entry of ~/.claude.json when it starts
// (public MCP docs), so the placeholder is stored and the secret stays off disk. The variable is still checked here:
// a server whose variable is not set is skipped. Set to true to store the resolved value instead.
export const STORE_RESOLVED_SECRETS = false;

export const STEPS = { karpathy, statusline, 'deny-rules': denyRules, intel };
const CONNECTOR_REASON = 'add this connector in claude.ai Settings → Connectors, then sign in with /mcp';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const item = (section, name, action, ops = [], extra = {}) => ({ section, id: `${section}:${name}`, action, ...extra, ops });
const bytes = (buf) => `(${buf.length} bytes)`;

// ---- node ----

function planNode(profile, ctx) {
  const v = profile.node?.version;
  if (v === undefined) return [];
  const want = String(v);
  const def = ctx.nodeDefaultMajor;
  const matches = want === 'lts' ? Number.isInteger(def) && def >= 20 : Number(want) === def;
  if (matches) return [item('node', want, 'present')];
  if (ctx.nodeManagerChecked === false) {
    return [item('node', want, 'skip', [], { reason: 'not checked here: the bootstrap passes the Node manager and default version (--node-manager-found, --node-default)' })];
  }
  const m = ctx.nodeManager;
  if (m === 'fnm') {
    const ver = want === 'lts' ? 'lts-latest' : want;
    return [item('node', want, 'add', [{ kind: 'node', command: ['fnm', 'install', ver] }, { kind: 'node', command: ['fnm', 'default', ver] }])];
  }
  if (m === 'nvm' && (ctx.platform ?? process.platform) === 'win32') {
    // nvm-windows is a real nvm.exe
    return [item('node', want, 'add', [{ kind: 'node', command: ['nvm', 'install', want] }, { kind: 'node', command: ['nvm', 'use', want] }])];
  }
  if (m === 'nvm') {
    // nvm is a shell function on macOS and Linux: load it in bash first. `want` is "lts" or digits (validated).
    const [inst, alias] = want === 'lts' ? ['--lts', "'lts/*'"] : [want, want];
    const script = `. "\${NVM_DIR:-$HOME/.nvm}/nvm.sh" && nvm install ${inst} && nvm alias default ${alias}`;
    return [item('node', want, 'add', [{ kind: 'node', command: ['bash', '-c', script] }])];
  }
  return [item('node', want, 'skip', [], { reason: 'no Node version manager found' })];
}

// ---- marketplaces and plugins ----

function planMarketplaces(profile, state) {
  return (profile.marketplaces ?? []).map((url) => {
    const found = state.marketplaces.find((m) => m.key === marketplaceKey(url));
    if (found) return { ...item('marketplaces', url, 'present'), name: found.name };
    return item('marketplaces', url, 'add', [{ kind: 'claude', args: ['plugin', 'marketplace', 'add', url, '--scope', 'user'], inverse: null, needsName: true }]);
  });
}

/** The marketplace item added in this run that most likely provides marketplace `name`; undefined when none or unclear. */
function addingMarketplace(name, added) {
  const base = (it) => (it.id.slice('marketplaces:'.length).replace(/\/+$/, '').replace(/\.git$/i, '').split('/').pop() ?? '').toLowerCase();
  const n = name.toLowerCase();
  const exact = added.filter((it) => base(it) === n);
  if (exact.length === 1) return exact[0].id;
  const partial = added.filter((it) => base(it).split(/[-_.]/).includes(n));
  if (partial.length === 1) return partial[0].id;
  return added.length === 1 ? added[0].id : undefined;
}

function planPlugins(profile, state, marketItems) {
  const added = marketItems.filter((it) => it.action === 'add');
  const known = new Set(state.marketplaces.map((m) => m.name));
  return (profile.plugins ?? []).map((id) => {
    if (state.plugins.includes(id)) return item('plugins', id, 'present');
    const name = id.slice(0, id.lastIndexOf('@'));
    const other = state.plugins.find((p) => p.slice(0, p.lastIndexOf('@')) === name);
    if (other) return item('plugins', id, 'skip', [], { reason: `${name} is already installed from ${other.slice(other.lastIndexOf('@') + 1)}` });
    const ops = [{ kind: 'claude', args: ['plugin', 'install', id, '-s', 'user', '-y'], inverse: ['plugin', 'uninstall', id, '-s', 'user'] }];
    const market = id.slice(id.lastIndexOf('@') + 1);
    const dependsOn = known.has(market) ? undefined : addingMarketplace(market, added);
    return item('plugins', id, 'add', ops, dependsOn ? { dependsOn } : {});
  });
}

// ---- MCP servers and connectors ----

/** The server config with ${NAME} resolved in env/headers values, plus the names that are not set. */
function resolveServer(config, env) {
  const missing = [];
  const out = structuredClone(config);
  for (const key of ['env', 'headers']) {
    if (!isObj(out[key])) continue;
    for (const [k, v] of Object.entries(out[key])) {
      if (typeof v !== 'string') continue;
      out[key][k] = v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
        const val = env?.[name];
        if (val === undefined || val === null || val === '') {
          if (!missing.includes(name)) missing.push(name);
          return '';
        }
        return String(val);
      });
    }
  }
  return { resolved: out, missing };
}

// What `claude mcp add-json` fills in by itself; such a key in the state does not count as a difference.
const isDefault = (key, v) => (key === 'type' && v === 'stdio') || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0);

function planMcpServers(profile, state, ctx) {
  return Object.entries(profile.mcpServers ?? {}).map(([name, config]) => {
    const { resolved, missing } = resolveServer(config, ctx.env);
    if (missing.length) return item('mcpServers', name, 'skip', [], { reason: missing.map((n) => `${n} is not set`).join('; ') });
    const stored = STORE_RESOLVED_SECRETS ? resolved : config;
    // the JSON goes on stdin: out of the process argument list, and no cmd.exe quoting on Windows
    const addJson = ['mcp', 'add-json', name, '-', '-s', 'user'];
    const input = JSON.stringify(stored);
    const remove = ['mcp', 'remove', name, '-s', 'user'];
    const have = Object.hasOwn(state.mcpServers, name) ? state.mcpServers[name] : undefined;
    if (have === undefined) return item('mcpServers', name, 'add', [{ kind: 'claude', args: addJson, input, inverse: remove }]);
    const haveObj = isObj(have) ? have : {};
    const keys = [...new Set([...Object.keys(stored), ...Object.keys(haveObj)])];
    const differ = keys.filter((k) => (k in stored ? !isDeepStrictEqual(haveObj[k], stored[k]) : !isDefault(k, haveObj[k])));
    if (!differ.length) return item('mcpServers', name, 'present');
    const ops = [{ kind: 'claude', args: remove, inverse: null }, { kind: 'claude', args: addJson, input, inverse: null }];
    return item('mcpServers', name, 'update', ops, { replaces: differ.map((k) => ({ path: k })) });
  });
}

const planConnectors = (profile) => (profile.connectors ?? []).map((name) => item('connectors', name, 'skip', [], { reason: CONNECTOR_REASON }));

// ---- skills ----

/** Paths (relative, '/'-separated) of every regular file under `dir`, sorted. */
function listFiles(dir, rel = '') {
  const out = [];
  for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...listFiles(dir, r));
    else if (d.isFile()) out.push(r);
  }
  return out.sort();
}

function readOrNull(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

/** Utf8 text when lossless, else the raw bytes. */
const asContent = (buf) => (Buffer.from(buf.toString('utf8'), 'utf8').equals(buf) ? buf.toString('utf8') : buf);
const isExec = (file) => process.platform !== 'win32' && (fs.statSync(file).mode & 0o111) !== 0;

function planSkills(profile, ctx) {
  const seen = new Set();
  return (profile.skills ?? []).map((rel) => {
    const name = path.basename(rel.replace(/[\\/]+$/, ''));
    if (seen.has(name)) return item('skills', name, 'skip', [], { reason: `another skill in this profile already uses the folder name "${name}"` });
    seen.add(name);
    const src = path.join(ctx.profileRoot, rel);
    let files;
    try {
      files = listFiles(src);
    } catch {
      return item('skills', name, 'skip', [], { reason: `${rel} not found in the profile folder` });
    }
    const target = path.join(ctx.home, '.claude', 'skills', name);
    const targetExists = fs.existsSync(target);
    const ops = [];
    const replaces = [];
    for (const f of files) {
      const from = path.join(src, ...f.split('/'));
      const to = path.join(target, ...f.split('/'));
      const want = fs.readFileSync(from);
      const executable = isExec(from);
      const have = readOrNull(to);
      if (have !== null && have.equals(want) && (!executable || isExec(to))) continue;
      ops.push({ kind: 'file', file: to, content: asContent(want), executable, step: 'profile:skills' });
      replaces.push({ path: to, from: have === null ? null : bytes(have), to: bytes(want) });
    }
    if (!targetExists) return item('skills', name, 'add', ops);
    if (!ops.length) return item('skills', name, 'present');
    return item('skills', name, 'update', ops, { replaces });
  });
}

// ---- settings ----

const escapeSeg = (s) => s.replace(/~/g, '~0').replace(/\//g, '~1');

/** [pointer, value] for each leaf; arrays are leaves. */
function leaves(obj, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(obj)) {
    const p = `${prefix}/${escapeSeg(k)}`;
    if (isObj(v)) out.push(...leaves(v, p));
    else out.push([p, v]);
  }
  return out;
}

function planSettings(profile, state, ctx) {
  const file = settingsFile(ctx.home);
  return leaves(profile.settings ?? {}).map(([pointer, value]) => {
    let segs;
    try {
      segs = parsePointer(pointer);
    } catch (e) {
      return item('settings', pointer, 'skip', [], { reason: e.message });
    }
    for (let i = 1; i < segs.length; i++) {
      const up = getAt(state.settings, segs.slice(0, i));
      if (up.found && !isObj(up.value)) return item('settings', pointer, 'skip', [], { reason: `${pointer}: the settings hold a value that is not an object on the way` });
    }
    const cur = getAt(state.settings, segs);
    if (Array.isArray(value)) {
      if (cur.found && !Array.isArray(cur.value)) return item('settings', pointer, 'skip', [], { reason: `${pointer}: the settings hold a value that is not an array` });
      const have = cur.found ? cur.value : [];
      const missing = value.filter((v, i) => !have.some((h) => isDeepStrictEqual(h, v)) && value.findIndex((w) => isDeepStrictEqual(w, v)) === i);
      if (!missing.length) return item('settings', pointer, 'present');
      const ops = [{ kind: 'json', file, pointer, value: missing, mode: 'append-unique', step: 'profile:settings' }];
      return item('settings', pointer, cur.found ? 'update' : 'add', ops, { appends: missing });
    }
    if (cur.found && isDeepStrictEqual(cur.value, value)) return item('settings', pointer, 'present');
    const ops = [{ kind: 'json', file, pointer, value, mode: 'set', step: 'profile:settings' }];
    if (!cur.found) return item('settings', pointer, 'add', ops);
    return item('settings', pointer, 'update', ops, { replaces: [{ path: pointer, from: cur.value, to: value }] });
  });
}

// ---- workbench steps ----

/** Split a command line into words, honouring '…' and "…" quotes; no shell is involved. */
export function splitCommand(line) {
  const words = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(line))) words.push(m[1] ?? m[2] ?? m[3]);
  return words;
}

/** The op for a step's command line, or null when the state already has what it adds (a recorded inverse would undo it). */
export function commandOp(line, state) {
  const words = splitCommand(line);
  if (words[0] !== 'claude') return { kind: 'node', command: words };
  const args = words.slice(1);
  if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
    if (state.marketplaces.some((m) => m.key === marketplaceKey(args[3]))) return null;
    return { kind: 'claude', args, inverse: null, needsName: true };
  }
  if (args[0] === 'plugin' && args[1] === 'install') {
    if (state.plugins.includes(args[2])) return null;
    return { kind: 'claude', args, inverse: ['plugin', 'uninstall', args[2], '-s', 'user'] };
  }
  return { kind: 'claude', args, inverse: null };
}

/** The op for a write, or null when the write would change nothing; adds to `replaces` when it replaces a value. */
function writeOp(w, step, replaces) {
  if (w.kind === 'file') {
    const want = Buffer.from(w.value);
    const have = readOrNull(w.file);
    if (have !== null && have.equals(want) && (!w.executable || isExec(w.file))) return null;
    if (have !== null && !have.equals(want)) replaces.push({ path: w.file, from: bytes(have), to: bytes(want) });
    return { kind: 'file', file: w.file, content: w.value, executable: !!w.executable, step };
  }
  const cur = getAt(readJsonOrNull(w.file) ?? {}, parsePointer(w.pointer));
  if (w.mode === 'append-unique') {
    const have = cur.found && Array.isArray(cur.value) ? cur.value : [];
    if (cur.found && (Array.isArray(w.value) ? w.value : [w.value]).every((v) => have.some((h) => isDeepStrictEqual(h, v)))) return null;
  } else if (cur.found) {
    if (isDeepStrictEqual(cur.value, w.value)) return null;
    replaces.push({ path: w.pointer, from: cur.value, to: w.value });
  }
  return { kind: 'json', file: w.file, pointer: w.pointer, value: w.value, mode: w.mode, step };
}

function planWorkbench(profile, state, ctx, pluginItems) {
  const pluginsAdded = pluginItems.some((it) => it.action === 'add');
  return (profile.workbench ?? []).map((name) => {
    const p = STEPS[name].plan({ home: ctx.home, cwd: ctx.home, pathEnv: ctx.pathEnv, areas: [] });
    const replaces = [];
    const ops = [...p.writes.map((w) => writeOp(w, name, replaces)).filter(Boolean), ...p.commands.map((c) => commandOp(c, state))].filter(Boolean);
    if (!ops.length) {
      // statusline needs workbench-hq's script; when this run installs plugins, the step is planned again after them.
      if (name === 'statusline' && statusline.findHqRoot(ctx.home) === null) {
        if (pluginsAdded) return item('workbench', name, 'add', [{ kind: 'step', step: name }], { reason: 'planned again after this run installs workbench-hq' });
        return item('workbench', name, 'skip', [], { reason: p.notes[0] ?? 'workbench-hq is not installed' });
      }
      return item('workbench', name, 'present');
    }
    ops.push({ kind: 'step', step: name });
    return item('workbench', name, replaces.length ? 'update' : 'add', ops, replaces.length ? { replaces } : {});
  });
}

// ---- the plan ----

/** Compare `profile` with `state`: `{ items, updateChecks }`. Never runs `claude` or any other program. */
export function planProfile(profile, state, ctx) {
  const marketItems = planMarketplaces(profile, state);
  const pluginItems = planPlugins(profile, state, marketItems);
  const updateChecks = [
    { args: ['update'] },
    ...marketItems.filter((it) => it.action === 'present').map((it) => ({ args: ['plugin', 'marketplace', 'update', it.name] })),
    ...pluginItems.filter((it) => it.action === 'present').map((it) => ({ args: ['plugin', 'update', it.id.slice('plugins:'.length), '-s', 'user', '-y'] })),
  ];
  const items = [
    ...planNode(profile, ctx),
    ...marketItems.map(({ name, ...it }) => it),
    ...pluginItems,
    ...planMcpServers(profile, state, ctx),
    ...planConnectors(profile),
    ...planSkills(profile, ctx),
    ...planSettings(profile, state, ctx),
    ...planWorkbench(profile, state, ctx, pluginItems),
  ];
  return { items, updateChecks };
}
