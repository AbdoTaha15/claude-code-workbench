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

test('intel skips CodeGraph already registered', () => {
  const home = tmp('wbhome-');
  put(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { codegraph: { command: 'codegraph', args: ['serve'] } } }));
  const { out } = run(home, ['intel'], fakePath('codegraph', 'graphify-mcp'));
  assert.ok(out.notes.some((n) => n.includes('CodeGraph already registered by its own installer; skipping')));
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
