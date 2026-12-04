import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SETUP = fileURLToPath(new URL('../bin/workbench-setup', import.meta.url));
const UNDO = fileURLToPath(new URL('../bin/workbench-undo', import.meta.url));

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const settingsOf = (home) => path.join(home, '.claude', 'settings.json');

/** A PATH folder holding stub executables with the given names. */
function fakePath(...names) {
  const dir = tmp('wbpath-');
  for (const n of names) fs.writeFileSync(path.join(dir, n), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return dir;
}
/** Run the CLI against a temp home and a fake PATH. */
function run(home, args, pathDir = fakePath()) {
  const r = spawnSync(process.execPath, [SETUP, ...args], {
    encoding: 'utf8',
    env: { ...process.env, WORKBENCH_HOME: home, PATH: pathDir },
  });
  assert.equal(r.status, 0, r.stderr);
  return { out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
}
function files(dir, ext, n) {
  for (let i = 0; i < n; i++) put(path.join(dir, `f${i}.${ext}`), 'x');
}

test('lsp suggests official plugins only for languages with binaries', () => {
  const home = tmp('wbhome-');
  const proj = tmp('wbproj-');
  files(path.join(proj, 'src'), 'ts', 6);
  files(path.join(proj, 'tools'), 'py', 6);
  const { out } = run(home, ['lsp', '--cwd', proj], fakePath('pyright-langserver'));
  assert.deepEqual(out.commands, ['claude plugin install pyright-lsp@claude-plugins-official']);
  assert.equal(out.notes.filter((n) => n.includes('typescript-language-server')).length, 1);
  assert.deepEqual(out.writes, []);
});

test('lsp ignores node_modules and small counts', () => {
  const home = tmp('wbhome-');
  const proj = tmp('wbproj-');
  files(path.join(proj, 'node_modules', 'dep'), 'js', 100);
  files(path.join(proj, 'pkg'), 'go', 2);
  const { out } = run(home, ['lsp', '--cwd', proj], fakePath('gopls', 'typescript-language-server'));
  assert.deepEqual(out.commands, []);
  assert.ok(!out.notes.some((n) => /typescript|gopls/i.test(n)));
});

test('lsp notes Dart uses intel', () => {
  const home = tmp('wbhome-');
  const proj = tmp('wbproj-');
  files(path.join(proj, 'lib'), 'dart', 6);
  const { out } = run(home, ['lsp', '--cwd', proj]);
  assert.deepEqual(out.commands, []);
  assert.ok(out.notes.some((n) => n.includes('CodeGraph') && n.includes('Graphify')));
});

function hqRoot() {
  const hq = tmp('wbhq-');
  put(path.join(hq, 'assets', 'statusline.sh'), '#!/bin/sh\necho fixture\n');
  return hq;
}

test('statusline without an hq-root asks to install workbench-hq', () => {
  const home = tmp('wbhome-');
  const { out } = run(home, ['statusline', '--apply']);
  assert.deepEqual(out.writes, []);
  assert.ok(out.notes.some((n) => n.includes('install workbench-hq first')));
  assert.ok(!fs.existsSync(path.join(home, '.claude')));
});

test('statusline plan shows an existing statusLine and applying replaces it via the ledger', () => {
  const home = tmp('wbhome-');
  const mine = { type: 'command', command: 'echo mine' };
  put(settingsOf(home), JSON.stringify({ model: 'x', statusLine: mine }, null, 2) + '\n');
  const hq = hqRoot();

  const planned = run(home, ['statusline', '--hq-root', hq]).out;
  assert.ok(planned.notes.some((n) => n.includes('echo mine')));
  assert.equal(planned.writes.length, 2);
  assert.deepEqual(readJson(settingsOf(home)).statusLine, mine, 'plan alone writes nothing');

  run(home, ['statusline', '--hq-root', hq, '--apply']);
  const sh = path.join(home, '.claude', 'workbench', 'statusline.sh');
  assert.equal(fs.readFileSync(sh, 'utf8'), '#!/bin/sh\necho fixture\n');
  assert.ok(fs.statSync(sh).mode & 0o100, 'script is executable');
  const after = readJson(settingsOf(home));
  assert.deepEqual(after.statusLine, { type: 'command', command: '~/.claude/workbench/statusline.sh', refreshInterval: 5 });
  assert.equal(after.model, 'x');

  const undo = spawnSync(process.execPath, [UNDO, '--apply'], { encoding: 'utf8', env: { ...process.env, WORKBENCH_HOME: home } });
  assert.equal(undo.status, 0);
  assert.deepEqual(readJson(settingsOf(home)), { model: 'x', statusLine: mine });
  assert.ok(!fs.existsSync(sh));
});

test('statusline twice, then undo: the workbench folder is gone', () => {
  const home = tmp('wbhome-');
  const hq = hqRoot();
  run(home, ['statusline', '--hq-root', hq, '--apply']);
  put(path.join(home, '.claude', 'workbench', 'hq-root'), hq + '\n'); // what workbench-hq writes at SessionStart
  run(home, ['statusline', '--hq-root', hq, '--apply']);
  const ledger = readJson(path.join(home, '.claude', 'workbench', 'ledger.json'));
  assert.equal(ledger.entries.length, 2, 'the second identical run records nothing');
  const undo = spawnSync(process.execPath, [UNDO, '--apply'], { encoding: 'utf8', env: { ...process.env, WORKBENCH_HOME: home } });
  assert.equal(undo.status, 0);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'workbench')), false);
  assert.equal(fs.existsSync(settingsOf(home)), false);
});

/** A fixture installed_plugins.json in the shape Claude Code writes (version 2, plugin@marketplace -> installs). */
function installed(home, entries) {
  put(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: entries }, null, 2));
}

test('statusline finds workbench-hq through installed_plugins.json and says the line starts next session', () => {
  const home = tmp('wbhome-');
  const hq = hqRoot();
  const projectCopy = tmp('wbhq-project-');
  installed(home, {
    'workbench@workbench': [{ scope: 'user', installPath: tmp('wbcore-'), version: '0.1.0' }],
    'workbench-hq@workbench': [
      { scope: 'project', projectPath: tmp('wbp-'), installPath: projectCopy, version: '0.1.0' },
      { scope: 'user', installPath: hq, version: '0.1.0' },
    ],
  });
  const { out } = run(home, ['statusline']);
  assert.equal(out.writes.length, 2);
  assert.ok(out.notes.some((n) => /next session/.test(n)), JSON.stringify(out.notes));
  run(home, ['statusline', '--apply']);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'workbench', 'statusline.sh'), 'utf8'), '#!/bin/sh\necho fixture\n');
});

test('statusline: --hq-root overrides installed_plugins.json', () => {
  const home = tmp('wbhome-');
  const other = tmp('wbhq-');
  put(path.join(other, 'assets', 'statusline.sh'), '#!/bin/sh\necho other\n');
  installed(home, { 'workbench-hq@workbench': [{ scope: 'user', installPath: hqRoot(), version: '0.1.0' }] });
  run(home, ['statusline', '--hq-root', other, '--apply']);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'workbench', 'statusline.sh'), 'utf8'), '#!/bin/sh\necho other\n');
});

test('statusline ignores an installed_plugins.json without workbench-hq, or with a missing install folder', () => {
  const home = tmp('wbhome-');
  installed(home, { 'workbench-hq@elsewhere': [{ scope: 'user', installPath: hqRoot() }], 'workbench-hq@workbench': [{ scope: 'user', installPath: path.join(home, 'gone') }] });
  const { out } = run(home, ['statusline']);
  assert.deepEqual(out.writes, []);
  assert.ok(out.notes.some((n) => n.includes('install workbench-hq first')));
});

test('deny-rules apply keeps existing rules and is idempotent', () => {
  const home = tmp('wbhome-');
  put(settingsOf(home), JSON.stringify({ permissions: { allow: ['Bash(ls)'], deny: ['Read(**/secret)'] } }, null, 2) + '\n');
  const first = run(home, ['deny-rules']).out;
  assert.ok(first.writes.length === 1 && first.writes[0].value.includes('Read(**/.env)'));
  run(home, ['deny-rules', '--apply']);
  const once = readJson(settingsOf(home));
  assert.equal(once.permissions.deny[0], 'Read(**/secret)');
  for (const r of ['Read(**/.env)', 'Read(**/*.pem)', 'Edit(**/.env)', 'Bash(git reset --hard *)', 'Bash(git clean -f*)', 'Bash(git checkout -- . *)', 'Bash(git push --force *)']) {
    assert.ok(once.permissions.deny.includes(r), r);
  }
  assert.deepEqual(once.permissions.allow, ['Bash(ls)']);

  const second = run(home, ['deny-rules', '--apply']).out;
  assert.deepEqual(second.writes, []);
  assert.deepEqual(readJson(settingsOf(home)), once);
  assert.equal(new Set(once.permissions.deny).size, once.permissions.deny.length);
  const ledger = readJson(path.join(home, '.claude', 'workbench', 'ledger.json'));
  assert.equal(ledger.entries.length, 1);
});

test('deny-rules also blocks force pushes with the flag after the remote, -f, and every git clean -f form', () => {
  const home = tmp('wbhome-');
  run(home, ['deny-rules', '--apply']);
  const deny = readJson(settingsOf(home)).permissions.deny;
  for (const r of ['Bash(git push -f *)', 'Bash(git push * --force*)', 'Bash(git push * -f*)', 'Bash(git clean -*f*)']) {
    assert.ok(deny.includes(r), r);
  }
});

test('intel skips CodeGraph already registered', () => {
  const home = tmp('wbhome-');
  put(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { codegraph: { command: 'codegraph', args: ['serve'] } } }));
  const { out } = run(home, ['intel'], fakePath('codegraph', 'graphify-mcp'));
  assert.ok(out.notes.includes("CodeGraph already registered by its own installer; Claude Code uses that entry and ignores the plugin's duplicate"), JSON.stringify(out.notes));
  assert.ok(!out.notes.some((n) => /claude mcp remove/.test(n)));
  assert.deepEqual(out.commands, ['claude plugin install workbench-intel@workbench']);
});

test('intel installs missing tools, preferring uv over pipx', () => {
  const home = tmp('wbhome-');
  assert.deepEqual(run(home, ['intel'], fakePath('uv')).out.commands, [
    'npm i -g @colbymchenry/codegraph',
    'uv tool install "graphifyy[mcp]"',
    'claude plugin install workbench-intel@workbench',
  ]);
  assert.equal(run(home, ['intel'], fakePath('pipx')).out.commands[1], 'pipx install "graphifyy[mcp]"');
});

const KARPATHY_ADD = 'claude plugin marketplace add https://github.com/forrestchang/andrej-karpathy-skills.git';
const KARPATHY_INSTALL = 'claude plugin install andrej-karpathy-skills@karpathy-skills';
const installedPlugins = (home, ids) =>
  put(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: Object.fromEntries(ids.map((id) => [id, [{ scope: 'user' }]])) }));
const knownMarkets = (home, names) =>
  put(path.join(home, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify(Object.fromEntries(names.map((n) => [n, { source: { source: 'github', repo: 'x/y' } }]))));

test('karpathy on a clean machine adds the author marketplace over https, then installs from it', () => {
  const home = tmp('wbhome-');
  const { out } = run(home, ['karpathy']);
  assert.deepEqual(out.writes, []);
  assert.deepEqual(out.commands, [KARPATHY_ADD, KARPATHY_INSTALL]);
});

test('karpathy skips adding the marketplace when it is already known', () => {
  const home = tmp('wbhome-');
  knownMarkets(home, ['claude-plugins-official', 'karpathy-skills']);
  assert.deepEqual(run(home, ['karpathy']).out.commands, [KARPATHY_INSTALL]);
});

test('karpathy does nothing when the skills are installed from any other marketplace', () => {
  for (const id of ['andrej-karpathy-skills@karpathy-skills', 'andrej-karpathy-skills@some-fork']) {
    const home = tmp('wbhome-');
    installedPlugins(home, ['workbench@workbench', id]);
    const { out } = run(home, ['karpathy']);
    assert.deepEqual(out.commands, [], id);
    assert.ok(out.notes.some((n) => n.includes(id) && /already installed/.test(n)), JSON.stringify(out.notes));
  }
});

test('karpathy moves an old @workbench copy to the author marketplace', () => {
  const home = tmp('wbhome-');
  installedPlugins(home, ['andrej-karpathy-skills@workbench']);
  const { out } = run(home, ['karpathy']);
  assert.deepEqual(out.commands, [KARPATHY_ADD, KARPATHY_INSTALL, 'claude plugin uninstall andrej-karpathy-skills@workbench']);
  assert.ok(out.notes.some((n) => /no longer lists/.test(n)), JSON.stringify(out.notes));
});

test('karpathy treats an unreadable installed_plugins.json as nothing installed', () => {
  const home = tmp('wbhome-');
  put(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), '{ not json');
  assert.deepEqual(run(home, ['karpathy']).out.commands, [KARPATHY_ADD, KARPATHY_INSTALL]);
});

test('memory-scaffold refuses outside a git repo', () => {
  const home = tmp('wbhome-');
  const dir = tmp('wbnogit-');
  const { out } = run(home, ['memory-scaffold', '--cwd', dir, '--areas', 'api', '--apply']);
  assert.deepEqual(out.writes, []);
  assert.ok(out.notes.some((n) => n.includes('not inside a git repository')));
  assert.ok(!fs.existsSync(path.join(dir, '.claude')));
});

test('memory-scaffold writes per-area files through the ledger and undo removes them', () => {
  const home = tmp('wbhome-');
  const repo = tmp('wbrepo-');
  fs.mkdirSync(path.join(repo, '.git'));
  fs.mkdirSync(path.join(repo, 'api'));
  run(home, ['memory-scaffold', '--cwd', path.join(repo, 'api'), '--areas', 'api,web', '--apply']);
  const rule = fs.readFileSync(path.join(repo, '.claude', 'rules', 'memory-api.md'), 'utf8');
  assert.match(rule, /^---\npaths:\n {2}- "api\/\*\*"\n---\n/);
  assert.match(fs.readFileSync(path.join(repo, '.claude', 'memory', 'web', 'MEMORY.md'), 'utf8'), /^# Memory: web/);
  spawnSync(process.execPath, [UNDO, '--apply'], { env: { ...process.env, WORKBENCH_HOME: home } });
  assert.ok(!fs.existsSync(path.join(repo, '.claude', 'memory', 'api', 'MEMORY.md')));
  assert.ok(!fs.existsSync(path.join(repo, '.claude', 'rules', 'memory-api.md')));
});

test('memory-scaffold never overwrites existing files and says so', () => {
  const home = tmp('wbhome-');
  const repo = tmp('wbrepo-');
  fs.mkdirSync(path.join(repo, '.git'));
  const memory = path.join(repo, '.claude', 'memory', 'api', 'MEMORY.md');
  const rule = path.join(repo, '.claude', 'rules', 'memory-api.md');
  put(memory, 'mine\n');
  put(rule, 'my rule\n');
  const { out } = run(home, ['memory-scaffold', '--cwd', repo, '--areas', 'api,../evil', '--apply']);
  assert.equal(fs.readFileSync(memory, 'utf8'), 'mine\n');
  assert.equal(fs.readFileSync(rule, 'utf8'), 'my rule\n');
  assert.deepEqual(out.writes, []);
  assert.equal(out.notes.filter((n) => n.includes('already exists')).length, 2);
  assert.ok(out.notes.some((n) => n.includes('../evil')));
  assert.ok(!fs.existsSync(path.join(repo, '.claude', 'memory', '..', 'evil')));
});

test('an unknown step exits 2 without touching the home', () => {
  const home = tmp('wbhome-');
  const r = spawnSync(process.execPath, [SETUP, 'nope'], { encoding: 'utf8', env: { ...process.env, WORKBENCH_HOME: home } });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.deepEqual(fs.readdirSync(home), []);
});
