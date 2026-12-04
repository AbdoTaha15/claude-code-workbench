// Doctor: read-only checks of the user's Claude Code environment. It never writes, creates or deletes anything.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { hasBinary } from './steps/util.mjs';
import { LANGS } from './steps/lsp.mjs';
import { workbenchDir } from './ledger.mjs';
import { docsCacheDir } from './docs-location.mjs';

const CONTEXT_LIMIT = 8000;
const MCP_LIMIT = 4;
const MIN_NODE = 20;
const MIN_CLAUDE = [2, 1, 334];
const DOCS_WARN_DAYS = 7;
const DAY = 24 * 3600 * 1000;
const CORE = 'workbench@workbench';
const OURS = 'workbench'; // this marketplace's name

const ok = (id, message) => ({ id, status: 'ok', message });
const info = (id, message) => ({ id, status: 'info', message });
const warn = (id, message, fix) => ({ id, status: 'warn', message, fix });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const fmt = (n) => n.toLocaleString('en-US');

/** Read a JSON file. state: ok | missing | unreadable | invalid. */
function readJson(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { state: e?.code === 'ENOENT' ? 'missing' : 'unreadable', file };
  }
  try {
    return { state: 'ok', file, data: JSON.parse(raw) };
  } catch {
    return { state: 'invalid', file };
  }
}
const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const invalidFix = (file) => `${file} is not valid JSON. Fix or restore it by hand; doctor changes nothing.`;

/** Markdown files under `dir`, recursively. */
function mdFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...mdFiles(f));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(f);
  }
  return out;
}

const EMPTY_VALUE = /^(\[\s*\]|""|''|\{\s*\}|~|null)?$/;

/**
 * True when the rule file's frontmatter has a `paths` key with at least one pattern (it then loads only for
 * matching files). The key may be quoted; an empty value (nothing, `[]`, `""`) names no pattern, so it is not scoped.
 */
function isPathScoped(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return false;
  const lines = m[1].split(/\r?\n/);
  const i = lines.findIndex((l) => /^["']?paths["']?\s*:/.test(l));
  if (i < 0) return false;
  const value = lines[i].replace(/^["']?paths["']?\s*:/, '').replace(/\s+#.*$/, '').trim();
  if (!EMPTY_VALUE.test(value)) return true;
  if (value !== '') return false; // an explicitly empty inline value
  for (const l of lines.slice(i + 1)) {
    if (/^\s*(#.*)?$/.test(l)) continue;
    const item = /^\s*-\s*(.*)$/.exec(l);
    if (!item) return false;
    const v = item[1].replace(/\s+#.*$/, '').trim();
    if (v !== '' && !EMPTY_VALUE.test(v)) return true;
  }
  return false;
}

function checkContext(home, cwd) {
  const id = 'always-on-context';
  const candidates = [
    path.join(home, '.claude', 'CLAUDE.md'),
    path.join(cwd, 'CLAUDE.md'),
    path.join(cwd, '.claude', 'CLAUDE.md'),
    ...mdFiles(path.join(home, '.claude', 'rules')),
    ...mdFiles(path.join(cwd, '.claude', 'rules')),
  ];
  const found = [];
  const seen = new Set();
  for (const file of candidates) {
    const text = readText(file);
    if (text === null) continue;
    let real;
    try {
      real = fs.realpathSync(file);
    } catch {
      real = path.resolve(file);
    }
    if (seen.has(real)) continue; // cwd inside or equal to home reaches the same file twice
    seen.add(real);
    if (file.includes(`${path.sep}rules${path.sep}`) && isPathScoped(text)) continue;
    found.push({ file, chars: text.length });
  }
  if (found.length === 0) return info(id, 'No CLAUDE.md or unscoped rule files found.');
  const total = found.reduce((s, f) => s + f.chars, 0);
  if (total <= CONTEXT_LIMIT) return ok(id, `${fmt(total)} characters always loaded (limit ${fmt(CONTEXT_LIMIT)}).`);
  const biggest = found.reduce((a, b) => (b.chars > a.chars ? b : a));
  return warn(
    id,
    `${fmt(total)} characters are loaded in every session (limit ${fmt(CONTEXT_LIMIT)}) from ${plural(found.length, 'file')}.`,
    `Trim ${biggest.file} (${fmt(biggest.chars)} characters), or give rule files a \`paths:\` frontmatter so they load only for matching files.`,
  );
}

/** Collect MCP servers from ~/.claude.json (user and this project) and the project .mcp.json. */
function collectMcp(home, cwd) {
  const problems = [];
  const servers = [];
  let seenFile = false;
  const userFile = readJson(path.join(home, '.claude.json'));
  const mcpFile = readJson(path.join(cwd, '.mcp.json'));
  for (const r of [userFile, mcpFile]) {
    if (r.state === 'invalid') problems.push(r.file);
    if (r.state === 'ok') seenFile = true;
  }
  const add = (map, scope, source, disabled) => {
    if (!isObj(map)) return;
    for (const [name, def] of Object.entries(map)) {
      if (!isObj(def) || def.disabled === true || disabled.includes(name)) continue;
      const key = def.url ? `url:${def.url}` : def.command ? `cmd:${def.command} ${JSON.stringify(def.args ?? [])}` : null;
      servers.push({ name, scope, source, key });
    }
  };
  if (userFile.state === 'ok' && isObj(userFile.data)) {
    const proj = isObj(userFile.data.projects?.[cwd]) ? userFile.data.projects[cwd] : {};
    const off = Array.isArray(proj.disabledMcpServers) ? proj.disabledMcpServers : [];
    add(userFile.data.mcpServers, 'user', userFile.file, off);
    add(proj.mcpServers, 'local', userFile.file, off);
  }
  if (mcpFile.state === 'ok' && isObj(mcpFile.data)) {
    const proj = userFile.state === 'ok' && isObj(userFile.data?.projects?.[cwd]) ? userFile.data.projects[cwd] : {};
    const off = Array.isArray(proj.disabledMcpjsonServers) ? proj.disabledMcpjsonServers : [];
    add(mcpFile.data.mcpServers, 'project', mcpFile.file, off);
  }
  return { servers, problems, seenFile };
}

function checkMcpCount({ servers, problems, seenFile }) {
  const id = 'mcp-count';
  if (problems.length) return warn(id, `Cannot read MCP servers from ${problems.join(', ')}.`, invalidFix(problems[0]));
  if (!seenFile) return info(id, 'No ~/.claude.json or .mcp.json found.');
  const names = [...new Set(servers.map((s) => s.name))];
  const scope = '(plugin-provided servers and connectors not counted)';
  if (names.length <= MCP_LIMIT) return ok(id, `${plural(names.length, 'enabled MCP server')} (limit ${MCP_LIMIT}) ${scope}.`);
  return warn(
    id,
    `${names.length} enabled MCP servers (${names.join(', ')}) ${scope}; more than ${MCP_LIMIT} adds tool definitions to every session.`,
    'Remove or disable the ones you do not use: `claude mcp remove <name>`, or turn them off in /mcp.',
  );
}

function checkMcpDuplicates({ servers, problems }) {
  const id = 'mcp-duplicates';
  if (problems.length) return info(id, 'Skipped: an MCP config file is not valid JSON (see mcp-count).');
  const groups = new Map();
  for (const s of servers) {
    if (!s.key) continue;
    if (!groups.has(s.key)) groups.set(s.key, []);
    groups.get(s.key).push(s);
  }
  const dups = [...groups.values()].filter((g) => g.length > 1);
  if (dups.length === 0) return ok(id, 'No MCP command is registered twice.');
  const describe = (g) => g.map((s) => `${s.name} (${s.scope})`).join(' and ');
  const extra = dups[0].slice(1)[0];
  return warn(
    id,
    `Same server registered more than once: ${dups.map(describe).join('; ')}.`,
    `claude mcp remove ${extra.name} -s ${extra.scope}`,
  );
}

function checkPluginDuplicates(home) {
  const id = 'plugin-duplicates';
  const r = readJson(path.join(home, '.claude', 'plugins', 'installed_plugins.json'));
  if (r.state === 'invalid') return warn(id, `Cannot read ${r.file}.`, invalidFix(r.file));
  if (r.state !== 'ok') return info(id, 'No installed_plugins.json found.');
  const plugins = isObj(r.data?.plugins) ? r.data.plugins : {};
  const byName = new Map();
  for (const key of Object.keys(plugins)) {
    const at = key.lastIndexOf('@');
    if (at <= 0) continue;
    const name = key.slice(0, at);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(key.slice(at + 1));
  }
  const dups = [...byName].filter(([, m]) => m.length > 1);
  if (dups.length === 0) return ok(id, 'No plugin is installed from two marketplaces.');
  // Keep this marketplace's copy of its own plugins. For anything else (such as the Karpathy skills
  // that workbench 0.1.0 re-listed), drop this marketplace's copy first, then any copy after the first.
  const extras = (name, markets) => {
    if (markets.includes(OURS)) {
      if (name.startsWith('workbench')) return markets.filter((m) => m !== OURS);
      return [OURS, ...markets.filter((m) => m !== OURS).slice(1)];
    }
    return markets.slice(1);
  };
  const fixes = dups.flatMap(([name, markets]) => extras(name, markets).map((m) => `claude plugin uninstall ${name}@${m}`));
  return warn(
    id,
    `Installed from more than one marketplace: ${dups.map(([n, m]) => `${n} (${m.join(', ')})`).join('; ')}.`,
    fixes.join(' ; '),
  );
}

function checkLsp(home, pathEnv) {
  const id = 'lsp-binaries';
  const r = readJson(path.join(home, '.claude', 'settings.json'));
  if (r.state === 'invalid') return warn(id, `Cannot read ${r.file}.`, invalidFix(r.file));
  if (r.state !== 'ok') return info(id, 'No ~/.claude/settings.json found.');
  const enabled = isObj(r.data?.enabledPlugins) ? r.data.enabledPlugins : {};
  const wanted = LANGS.filter((l) => enabled[`${l.plugin}@claude-plugins-official`] === true);
  if (wanted.length === 0) return info(id, 'No official language-server plugin is enabled.');
  const missing = wanted.filter((l) => !hasBinary(l.binary, pathEnv));
  if (missing.length === 0) return ok(id, `${plural(wanted.length, 'language-server plugin')} enabled, all binaries on PATH.`);
  return warn(
    id,
    `Enabled but binary not on PATH: ${missing.map((l) => `${l.plugin} needs \`${l.binary}\``).join('; ')}.`,
    `Install ${missing.map((l) => `\`${l.binary}\``).join(', ')}, or disable the plugin: claude plugin disable ${missing[0].plugin}@claude-plugins-official`,
  );
}

const parseVersion = (s) => {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(s));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const atLeast = (v, min) => {
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] > min[i];
  return true;
};

function checkNode(nodeVersion) {
  const id = 'node';
  const v = parseVersion(nodeVersion);
  if (!v) return info(id, `Cannot read the Node version "${nodeVersion}".`);
  if (v[0] >= MIN_NODE) return ok(id, `Node ${nodeVersion} (needs ${MIN_NODE} or later).`);
  return warn(id, `Node ${nodeVersion} is older than ${MIN_NODE}; workbench scripts need ${MIN_NODE} or later.`, `Install Node ${MIN_NODE} or later and put it first on PATH.`);
}

function checkEngines(pathEnv) {
  const id = 'engines';
  const need = MIN_CLAUDE.join('.');
  if (!hasBinary('claude', pathEnv)) return info(id, '`claude` is not on PATH; cannot check its version.');
  const r = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 10_000, env: { ...process.env, PATH: pathEnv } });
  const v = r.status === 0 ? parseVersion(r.stdout) : null;
  if (!v) return info(id, 'Could not read the output of `claude --version`.');
  if (atLeast(v, MIN_CLAUDE)) return ok(id, `Claude Code ${v.join('.')} (needs >=${need}).`);
  return warn(id, `Claude Code ${v.join('.')} is older than the required >=${need}.`, 'claude update');
}

function checkDocsCache(cacheDir, env, now) {
  const id = 'docs-cache';
  const dir = docsCacheDir(cacheDir, env);
  if (!dir) return info(id, 'No docs cache folder given (run with --cache-dir); nothing to check.');
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return info(id, `No docs cache yet (${dir}); it fills the first time a skill reads a docs page.`);
  }
  let newest = null;
  for (const n of names) {
    const r = readJson(path.join(dir, n));
    const t = r.state === 'ok' ? r.data?.fetchedAt : null;
    if (typeof t === 'number' && (newest === null || t > newest.t)) newest = { t, page: n.slice(0, -5) };
  }
  if (!newest) return info(id, `No docs cache yet (${dir}); it fills the first time a skill reads a docs page.`);
  const days = Math.max(0, Math.floor((now - newest.t) / DAY));
  if (days <= DOCS_WARN_DAYS) return ok(id, `Newest cached page is ${plural(days, 'day')} old.`);
  return warn(
    id,
    `Newest cached page is ${plural(days, 'day')} old; refreshing normally happens every 24 hours, so fetching may be failing.`,
    `Check your network, then run: workbench-docs --cache-dir "${dir}" ${newest.page}`,
  );
}

function checkLedger(home) {
  const id = 'ledger';
  const file = path.join(workbenchDir(home), 'ledger.json');
  const r = readJson(file);
  if (r.state === 'invalid') return warn(id, `Cannot read ${file}.`, invalidFix(file));
  if (r.state !== 'ok') return ok(id, 'No setup changes recorded.');
  const entries = Array.isArray(r.data?.entries) ? r.data.entries : [];
  if (entries.length === 0) return ok(id, 'No setup changes recorded.');
  const settings = readJson(path.join(home, '.claude', 'settings.json'));
  const coreDisabled = settings.state !== 'invalid' && settings.data?.enabledPlugins?.[CORE] !== true;
  const gone = entries.filter((e) => typeof e?.file === 'string' && !fs.existsSync(e.file)).map((e) => e.file);
  const problems = [];
  if (coreDisabled) problems.push(`${plural(entries.length, 'setup change')} still recorded while ${CORE} is disabled`);
  if (gone.length) problems.push(`${plural(gone.length, 'recorded file')} no longer exist${gone.length === 1 ? 's' : ''} (${gone.join(', ')})`);
  if (problems.length === 0) return ok(id, `${plural(entries.length, 'setup change')} recorded and still in place.`);
  return warn(
    id,
    problems.join('; ') + '.',
    coreDisabled
      ? `Enable the core plugin (claude plugin enable ${CORE}), then run /workbench:undo to revert or clear the entries.`
      : 'Run /workbench:undo to clear the stale entries.',
  );
}

/**
 * Run every check. Read-only. `opts.cacheDir` is the docs cache folder (--cache-dir); the others exist for tests:
 * pathEnv, env, nodeVersion, now.
 * Returns { checks: [{ id, status: 'ok'|'warn'|'info', message, fix? }] }.
 */
export async function runDoctor(home, cwd, opts = {}) {
  const pathEnv = opts.pathEnv ?? process.env.PATH ?? '';
  const env = opts.env ?? process.env;
  const nodeVersion = opts.nodeVersion ?? process.versions.node;
  const now = opts.now ?? Date.now();
  const mcp = collectMcp(home, cwd);
  const checks = [
    checkContext(home, cwd),
    checkMcpCount(mcp),
    checkMcpDuplicates(mcp),
    checkPluginDuplicates(home),
    checkLsp(home, pathEnv),
    checkNode(nodeVersion),
    checkEngines(pathEnv),
    checkDocsCache(opts.cacheDir, env, now),
    checkLedger(home),
  ];
  return { checks };
}
