import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../lib/doctor.mjs';
import { docsCacheDir } from '../lib/docs-location.mjs';

const BIN = fileURLToPath(new URL('../bin/workbench-doctor', import.meta.url));
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const putJson = (file, v) => put(file, JSON.stringify(v, null, 2));

/** A PATH folder with stub executables. `claude` prints the given version line. */
function fakePath({ claude = '2.1.334 (Claude Code)', bins = ['typescript-language-server'] } = {}) {
  const dir = tmp('wbpath-');
  for (const n of bins) fs.writeFileSync(path.join(dir, n), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  if (claude !== null) fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\necho "${claude}"\n`, { mode: 0o755 });
  return dir;
}

/** A home and project that pass every check. Tests then break one thing. */
function healthy() {
  const home = tmp('wbhome-');
  const cwd = tmp('wbproj-');
  put(path.join(home, '.claude', 'CLAUDE.md'), 'short notes');
  putJson(path.join(home, '.claude', 'settings.json'), {
    enabledPlugins: { 'workbench@workbench': true, 'typescript-lsp@claude-plugins-official': true },
  });
  putJson(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: { 'workbench@workbench': [{ scope: 'user', version: '0.1.0' }] },
  });
  putJson(path.join(home, '.claude.json'), { mcpServers: { alpha: { command: 'alpha-mcp', args: ['--x'] } } });
  const docs = tmp('wbdocs-');
  put(path.join(docs, 'hooks.md'), '# hooks');
  putJson(path.join(docs, 'hooks.json'), { fetchedAt: NOW - 3600_000 });
  return { home, cwd, docs, pathEnv: fakePath() };
}

const opts = (f, extra = {}) => ({ pathEnv: f.pathEnv, env: {}, now: NOW, cacheDir: f.docs, ...extra });
const get = (r, id) => {
  const c = r.checks.find((x) => x.id === id);
  assert.ok(c, `check ${id} missing`);
  return c;
};
const IDS = [
  'always-on-context',
  'mcp-count',
  'mcp-duplicates',
  'plugin-duplicates',
  'lsp-binaries',
  'node',
  'engines',
  'docs-cache',
  'ledger',
];

function snapshot(root) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) {
        out[f + '/'] = 'dir';
        walk(f);
      } else {
        const st = fs.statSync(f);
        out[f] = `${st.mode}:${st.mtimeMs}:${fs.readFileSync(f, 'utf8')}`;
      }
    }
  };
  walk(root);
  return out;
}

test('a healthy fixture passes every check, with all nine ids', async () => {
  const f = healthy();
  const r = await runDoctor(f.home, f.cwd, opts(f));
  assert.deepEqual(r.checks.map((c) => c.id), IDS);
  for (const c of r.checks) {
    assert.equal(c.status, 'ok', `${c.id}: ${c.message}`);
    assert.equal(typeof c.message, 'string');
  }
});

test('docs cache location rule is shared: --cache-dir wins, else CLAUDE_PLUGIN_DATA/docs, else none', () => {
  assert.equal(docsCacheDir('/given', { CLAUDE_PLUGIN_DATA: '/data' }), '/given');
  assert.equal(docsCacheDir(null, { CLAUDE_PLUGIN_DATA: '/data' }), path.join('/data', 'docs'));
  assert.equal(docsCacheDir(null, {}), null);
  assert.equal(docsCacheDir(undefined, { CLAUDE_PLUGIN_DATA: '' }), null);
});

test('docs-cache reports info when no cache folder is given', async () => {
  const f = healthy();
  const c = get(await runDoctor(f.home, f.cwd, opts(f, { cacheDir: null })), 'docs-cache');
  assert.equal(c.status, 'info');
  assert.match(c.message, /--cache-dir/);
});

test('CLI reads the docs cache from --cache-dir', () => {
  const f = healthy();
  const env = { ...process.env, WORKBENCH_HOME: f.home, PATH: f.pathEnv };
  delete env.CLAUDE_PLUGIN_DATA;
  const run = (...a) => JSON.parse(spawnSync(process.execPath, [BIN, ...a], { cwd: f.cwd, encoding: 'utf8', env }).stdout);
  const status = (body) => body.checks.find((c) => c.id === 'docs-cache').status;
  assert.equal(status(run('--cache-dir', f.docs)), 'ok');
  assert.equal(status(run()), 'info');
});

test('always-on-context warns over 8,000 chars (global, project, unscoped rules) and ignores path-scoped rules', async () => {
  const f = healthy();
  put(path.join(f.home, '.claude', 'CLAUDE.md'), 'a'.repeat(3000));
  put(path.join(f.cwd, 'CLAUDE.md'), 'b'.repeat(3000));
  put(path.join(f.cwd, '.claude', 'rules', 'scoped.md'), '---\npaths:\n  - "src/**"\n---\n' + 'c'.repeat(9000));
  let c = get(await runDoctor(f.home, f.cwd, opts(f)), 'always-on-context');
  assert.equal(c.status, 'ok');
  put(path.join(f.cwd, '.claude', 'rules', 'always.md'), '# rule\n' + 'd'.repeat(2500));
  c = get(await runDoctor(f.home, f.cwd, opts(f)), 'always-on-context');
  assert.equal(c.status, 'warn');
  assert.match(c.message, /8,?\d{3}/);
  assert.ok(c.fix);
  assert.match(c.fix, /CLAUDE\.md|always\.md/);
});

test('always-on-context counts .claude/CLAUDE.md in the project', async () => {
  const f = healthy();
  put(path.join(f.cwd, '.claude', 'CLAUDE.md'), 'z'.repeat(8500));
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'always-on-context');
  assert.equal(c.status, 'warn');
  assert.ok(c.fix);
});

test('mcp-count warns over 4 enabled servers across ~/.claude.json and .mcp.json', async () => {
  const f = healthy();
  putJson(path.join(f.home, '.claude.json'), {
    mcpServers: { a: { command: 'a' }, b: { command: 'b' }, c: { command: 'c' } },
  });
  putJson(path.join(f.cwd, '.mcp.json'), { mcpServers: { d: { command: 'd' } } });
  assert.equal(get(await runDoctor(f.home, f.cwd, opts(f)), 'mcp-count').status, 'ok');
  putJson(path.join(f.cwd, '.mcp.json'), { mcpServers: { d: { command: 'd' }, e: { command: 'e' } } });
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'mcp-count');
  assert.equal(c.status, 'warn');
  assert.match(c.message, /5/);
  assert.ok(c.fix);
});

test('mcp-count does not count servers the project disabled', async () => {
  const f = healthy();
  putJson(path.join(f.home, '.claude.json'), {
    mcpServers: { a: { command: 'a' }, b: { command: 'b' }, c: { command: 'c' }, d: { command: 'd' } },
    projects: { [f.cwd]: { disabledMcpServers: ['d'], mcpServers: { e: { command: 'e' } } } },
  });
  assert.equal(get(await runDoctor(f.home, f.cwd, opts(f)), 'mcp-count').status, 'ok');
});

test('mcp-duplicates warns when the same command is registered twice', async () => {
  const f = healthy();
  putJson(path.join(f.home, '.claude.json'), {
    mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'] } },
  });
  putJson(path.join(f.cwd, '.mcp.json'), {
    mcpServers: { 'codegraph-2': { command: 'codegraph', args: ['serve', '--mcp'] } },
  });
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'mcp-duplicates');
  assert.equal(c.status, 'warn');
  assert.match(c.message, /codegraph/);
  assert.match(c.fix, /claude mcp remove/);
});

test('mcp-duplicates does not flag the same command with different arguments', async () => {
  const f = healthy();
  putJson(path.join(f.home, '.claude.json'), {
    mcpServers: { a: { command: 'npx', args: ['one'] }, b: { command: 'npx', args: ['two'] } },
  });
  assert.equal(get(await runDoctor(f.home, f.cwd, opts(f)), 'mcp-duplicates').status, 'ok');
});

test('plugin-duplicates warns for one plugin name from two marketplaces and names the uninstall', async () => {
  const f = healthy();
  putJson(path.join(f.home, '.claude', 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: {
      'workbench@workbench': [{ scope: 'user' }],
      'superpowers@claude-plugins-official': [{ scope: 'user' }],
      'superpowers@some-fork': [{ scope: 'user' }],
    },
  });
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'plugin-duplicates');
  assert.equal(c.status, 'warn');
  assert.match(c.message, /superpowers/);
  assert.equal(c.fix, 'claude plugin uninstall superpowers@some-fork');
});

test('lsp-binaries warns for an enabled *-lsp plugin whose binary is not on PATH', async () => {
  const f = healthy();
  putJson(path.join(f.home, '.claude', 'settings.json'), {
    enabledPlugins: {
      'typescript-lsp@claude-plugins-official': true,
      'gopls-lsp@claude-plugins-official': true,
      'pyright-lsp@claude-plugins-official': false,
    },
  });
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'lsp-binaries');
  assert.equal(c.status, 'warn');
  assert.match(c.message, /gopls/);
  assert.doesNotMatch(c.message, /pyright|typescript/);
  assert.ok(c.fix);
});

test('node warns below version 20 and passes on 20 and later', async () => {
  const f = healthy();
  let c = get(await runDoctor(f.home, f.cwd, opts(f, { nodeVersion: '18.19.0' })), 'node');
  assert.equal(c.status, 'warn');
  assert.ok(c.fix);
  c = get(await runDoctor(f.home, f.cwd, opts(f, { nodeVersion: '20.0.0' })), 'node');
  assert.equal(c.status, 'ok');
});

test('engines compares the installed claude version against >=2.1.334', async () => {
  const f = healthy();
  f.pathEnv = fakePath({ claude: '2.1.300 (Claude Code)' });
  let c = get(await runDoctor(f.home, f.cwd, opts(f)), 'engines');
  assert.equal(c.status, 'warn');
  assert.ok(c.fix);
  f.pathEnv = fakePath({ claude: '2.2.0 (Claude Code)' });
  assert.equal(get(await runDoctor(f.home, f.cwd, opts(f)), 'engines').status, 'ok');
  f.pathEnv = fakePath({ claude: 'banana' });
  assert.equal(get(await runDoctor(f.home, f.cwd, opts(f)), 'engines').status, 'info');
  f.pathEnv = fakePath({ claude: null });
  assert.equal(get(await runDoctor(f.home, f.cwd, opts(f)), 'engines').status, 'info');
});

test('docs-cache reports the age of the newest page: info when empty, ok when fresh, warn when old', async () => {
  const f = healthy();
  const docs = f.docs;
  let c = get(await runDoctor(f.home, f.cwd, opts(f)), 'docs-cache');
  assert.equal(c.status, 'ok');
  putJson(path.join(docs, 'hooks.json'), { fetchedAt: NOW - 20 * 24 * 3600_000 });
  put(path.join(docs, 'skills.md'), 'x');
  putJson(path.join(docs, 'skills.json'), { fetchedAt: NOW - 10 * 24 * 3600_000 });
  c = get(await runDoctor(f.home, f.cwd, opts(f)), 'docs-cache');
  assert.equal(c.status, 'warn');
  assert.match(c.message, /10 days/);
  assert.ok(c.fix);
  fs.rmSync(docs, { recursive: true });
  assert.equal(get(await runDoctor(f.home, f.cwd, opts(f)), 'docs-cache').status, 'info');
});

test('docs-cache honours CLAUDE_PLUGIN_DATA', async () => {
  const f = healthy();
  const data = tmp('wbdata-');
  const dir = path.join(data, 'docs');
  put(path.join(dir, 'hooks.md'), 'x');
  putJson(path.join(dir, 'hooks.json'), { fetchedAt: NOW - 2 * 24 * 3600_000 });
  const c = get(await runDoctor(f.home, f.cwd, opts(f, { cacheDir: null, env: { CLAUDE_PLUGIN_DATA: data } })), 'docs-cache');
  assert.equal(c.status, 'ok');
  assert.match(c.message, /2 days/);
});

function writeLedger(home, files) {
  putJson(path.join(home, '.claude', 'workbench', 'ledger.json'), {
    version: 1,
    entries: files.map((file) => ({ step: 'deny-rules', kind: 'file', file, existed: false, sha256: 'x' })),
  });
}

test('ledger warns when entries remain while core is disabled', async () => {
  const f = healthy();
  const target = path.join(f.home, 'kept.txt');
  put(target, 'x');
  writeLedger(f.home, [target]);
  assert.equal(get(await runDoctor(f.home, f.cwd, opts(f)), 'ledger').status, 'ok');
  putJson(path.join(f.home, '.claude', 'settings.json'), { enabledPlugins: { 'workbench@workbench': false } });
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'ledger');
  assert.equal(c.status, 'warn');
  assert.match(c.message, /disabled/);
  assert.ok(c.fix);
});

test('ledger warns when a recorded target file is gone', async () => {
  const f = healthy();
  writeLedger(f.home, [path.join(f.home, 'missing.txt')]);
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'ledger');
  assert.equal(c.status, 'warn');
  assert.match(c.message, /missing\.txt/);
  assert.ok(c.fix);
});

test('missing files give info, not a crash', async () => {
  const home = tmp('wbhome-');
  const cwd = tmp('wbproj-');
  const r = await runDoctor(home, cwd, { pathEnv: fakePath({ claude: null }), env: {}, now: NOW, cacheDir: tmp('wbdocs-') });
  assert.deepEqual(r.checks.map((c) => c.id), IDS);
  for (const id of ['always-on-context', 'mcp-count', 'plugin-duplicates', 'lsp-binaries', 'engines', 'docs-cache']) {
    assert.equal(get(r, id).status, 'info', id);
  }
  assert.equal(get(r, 'ledger').status, 'ok');
});

test('invalid JSON warns and names the file in the fix', async () => {
  const f = healthy();
  put(path.join(f.home, '.claude', 'plugins', 'installed_plugins.json'), '{ nope');
  put(path.join(f.home, '.claude.json'), '{ nope');
  put(path.join(f.home, '.claude', 'workbench', 'ledger.json'), '{ nope');
  const r = await runDoctor(f.home, f.cwd, opts(f));
  const p = get(r, 'plugin-duplicates');
  assert.equal(p.status, 'warn');
  assert.match(p.fix, /installed_plugins\.json/);
  const m = get(r, 'mcp-count');
  assert.equal(m.status, 'warn');
  assert.match(m.fix, /\.claude\.json/);
  const l = get(r, 'ledger');
  assert.equal(l.status, 'warn');
  assert.match(l.fix, /ledger\.json/);
});

test('doctor writes nothing', async () => {
  const f = healthy();
  put(path.join(f.cwd, 'CLAUDE.md'), 'x'.repeat(9000));
  putJson(path.join(f.cwd, '.mcp.json'), { mcpServers: { a: { command: 'a' } } });
  writeLedger(f.home, [path.join(f.home, 'gone.txt')]);
  const before = [snapshot(f.home), snapshot(f.cwd)];
  await runDoctor(f.home, f.cwd, opts(f));
  spawnSync(process.execPath, [BIN, '--text'], {
    cwd: f.cwd,
    encoding: 'utf8',
    env: { ...process.env, WORKBENCH_HOME: f.home, PATH: f.pathEnv },
  });
  assert.deepEqual([snapshot(f.home), snapshot(f.cwd)], before);
});

test('CLI prints JSON by default and a text table with --text, exit 0 either way', () => {
  const f = healthy();
  put(path.join(f.cwd, 'CLAUDE.md'), 'x'.repeat(9000));
  const env = { ...process.env, WORKBENCH_HOME: f.home, PATH: f.pathEnv };
  delete env.CLAUDE_PLUGIN_DATA;
  const j = spawnSync(process.execPath, [BIN], { cwd: f.cwd, encoding: 'utf8', env });
  assert.equal(j.status, 0, j.stderr);
  const body = JSON.parse(j.stdout);
  assert.deepEqual(body.checks.map((c) => c.id), IDS);
  assert.equal(body.checks.find((c) => c.id === 'always-on-context').status, 'warn');
  const t = spawnSync(process.execPath, [BIN, '--text'], { cwd: f.cwd, encoding: 'utf8', env });
  assert.equal(t.status, 0, t.stderr);
  assert.match(t.stdout, /warn\s+always-on-context/);
  assert.match(t.stdout, /fix:/);
  assert.match(t.stdout, /ok\s+node/);
});

test('always-on-context treats quoted and CRLF `paths` frontmatter as scoped', async () => {
  const f = healthy();
  const big = 'c'.repeat(9000);
  const rules = path.join(f.cwd, '.claude', 'rules');
  put(path.join(rules, 'dq.md'), `---\n"paths":\n  - "src/**"\n---\n${big}`);
  put(path.join(rules, 'sq.md'), `---\n'paths': "src/**"\n---\n${big}`);
  put(path.join(rules, 'crlf.md'), `---\r\npaths:\r\n  - "src/**"\r\n---\r\n${big}`);
  put(path.join(rules, 'inline.md'), `---\npaths: ["src/**", "lib/**"]\n---\n${big}`);
  put(path.join(rules, 'flush.md'), `---\npaths:\n- "src/**"\n---\n${big}`);
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'always-on-context');
  assert.equal(c.status, 'ok', c.message);
});

test('always-on-context treats an empty `paths:` value as always-on', async () => {
  for (const fm of ['paths:', 'paths: []', 'paths: ""', "paths: ''", 'paths:\ndescription: x', '"paths":']) {
    const f = healthy();
    put(path.join(f.cwd, '.claude', 'rules', 'r.md'), `---\n${fm}\n---\n${'c'.repeat(9000)}`);
    const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'always-on-context');
    assert.equal(c.status, 'warn', `frontmatter ${JSON.stringify(fm)}`);
  }
});

test('always-on-context counts each file once when cwd is the home folder', async () => {
  const f = healthy();
  put(path.join(f.home, '.claude', 'CLAUDE.md'), 'a'.repeat(5000));
  put(path.join(f.home, '.claude', 'rules', 'r.md'), 'b'.repeat(100));
  const c = get(await runDoctor(f.home, f.home, opts(f)), 'always-on-context');
  assert.equal(c.status, 'ok');
  assert.match(c.message, /5,100 characters/);
});

test('plugin-duplicates keeps the @workbench copy and suggests uninstalling the others', async () => {
  const f = healthy();
  putJson(path.join(f.home, '.claude', 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: {
      'workbench-memory@a-fork': [{ scope: 'user' }],
      'workbench-memory@workbench': [{ scope: 'user' }],
      'workbench-memory@another': [{ scope: 'user' }],
    },
  });
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'plugin-duplicates');
  assert.equal(c.status, 'warn');
  assert.equal(c.fix, 'claude plugin uninstall workbench-memory@a-fork ; claude plugin uninstall workbench-memory@another');
});

test('plugin-duplicates keeps the author copy of the Karpathy skills, not an old @workbench one', async () => {
  const f = healthy();
  putJson(path.join(f.home, '.claude', 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: {
      'andrej-karpathy-skills@workbench': [{ scope: 'user' }],
      'andrej-karpathy-skills@karpathy-skills': [{ scope: 'user' }],
    },
  });
  const c = get(await runDoctor(f.home, f.cwd, opts(f)), 'plugin-duplicates');
  assert.equal(c.status, 'warn');
  assert.equal(c.fix, 'claude plugin uninstall andrej-karpathy-skills@workbench');
});

test('mcp-count says plugin-provided servers and connectors are not counted', async () => {
  const f = healthy();
  assert.match(get(await runDoctor(f.home, f.cwd, opts(f)), 'mcp-count').message, /\(plugin-provided servers and connectors not counted\)/);
  putJson(path.join(f.home, '.claude.json'), { mcpServers: { a: { command: 'a' }, b: { command: 'b' }, c: { command: 'c' }, d: { command: 'd' }, e: { command: 'e' } } });
  assert.match(get(await runDoctor(f.home, f.cwd, opts(f)), 'mcp-count').message, /\(plugin-provided servers and connectors not counted\)/);
});
