import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planProfile } from '../lib/profile/plan.mjs';
import { readState } from '../lib/profile/state.mjs';
import { DENY_RULES } from '../lib/steps/deny-rules.mjs';
import { STATUS_LINE } from '../lib/steps/statusline.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};
const emptyState = { marketplaces: [], plugins: [], mcpServers: {}, settings: {}, skills: [] };
const newCtx = () => ({ home: tmp('wbplan-home-'), profileRoot: tmp('wbplan-prof-'), env: {}, nodeManager: null, nodeDefaultMajor: 22, pathEnv: '' });
const ctx = newCtx();
const actions = (items) => items.map((i) => [i.id, i.action]);

// ---- marketplaces and plugins ----

test('a present marketplace in github form is present', () => {
  const state = { ...emptyState, marketplaces: [{ name: 'm', key: 'github:o/r' }] };
  const { items } = planProfile({ version: 1, marketplaces: ['https://github.com/o/r.git'] }, state, ctx);
  assert.deepEqual(actions(items), [['marketplaces:https://github.com/o/r.git', 'present']]);
  assert.deepEqual(items[0].ops, []);
});

test('a missing marketplace is added user-wide; its inverse is filled in at apply time', () => {
  const url = 'https://example.com/m.git';
  const { items } = planProfile({ version: 1, marketplaces: [url] }, emptyState, ctx);
  assert.equal(items[0].action, 'add');
  assert.deepEqual(items[0].ops, [{ kind: 'claude', args: ['plugin', 'marketplace', 'add', url, '--scope', 'user'], inverse: null, needsName: true }]);
});

test('plugins depend on a marketplace added in the same run', () => {
  const profile = {
    version: 1,
    marketplaces: ['https://github.com/o/claude-code-workbench.git', 'https://github.com/o/other.git'],
    plugins: ['suite@workbench', 'x@other', 'y@known', 'z@known'],
  };
  const state = { ...emptyState, marketplaces: [{ name: 'known', key: 'github:o/known' }], plugins: ['z@known'] };
  const { items } = planProfile(profile, state, ctx);
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(byId['plugins:suite@workbench'].dependsOn, 'marketplaces:https://github.com/o/claude-code-workbench.git');
  assert.equal(byId['plugins:x@other'].dependsOn, 'marketplaces:https://github.com/o/other.git');
  assert.equal(byId['plugins:y@known'].dependsOn, undefined);
  assert.equal(byId['plugins:z@known'].action, 'present');
  assert.deepEqual(byId['plugins:y@known'].ops, [
    { kind: 'claude', args: ['plugin', 'install', 'y@known', '-s', 'user', '-y'], inverse: ['plugin', 'uninstall', 'y@known', '-s', 'user'] },
  ]);
});

test('a plugin depends on the only marketplace added when no name matches', () => {
  const profile = { version: 1, marketplaces: ['https://example.com/a.git'], plugins: ['p@named-elsewhere'] };
  const { items } = planProfile(profile, emptyState, ctx);
  assert.equal(items.find((i) => i.id === 'plugins:p@named-elsewhere').dependsOn, 'marketplaces:https://example.com/a.git');
});

test('update checks list present marketplaces and plugins', () => {
  const profile = { version: 1, marketplaces: ['https://github.com/o/r.git', 'https://example.com/new.git'], plugins: ['a@m', 'b@m'] };
  const state = { ...emptyState, marketplaces: [{ name: 'm', key: 'github:o/r' }], plugins: ['a@m'] };
  const { updateChecks } = planProfile(profile, state, ctx);
  assert.deepEqual(updateChecks, [
    { args: ['update'] },
    { args: ['plugin', 'marketplace', 'update', 'm'] },
    { args: ['plugin', 'update', 'a@m', '-s', 'user', '-y'] },
  ]);
});

// ---- MCP servers and connectors ----

test('an unset secret skips the server and names the variable', () => {
  const { items } = planProfile({ version: 1, mcpServers: { s: { command: 'x', env: { K: '${TOKEN}' } } } }, emptyState, { ...ctx, env: {} });
  assert.equal(items[0].action, 'skip');
  assert.match(items[0].reason, /TOKEN is not set/);
  assert.deepEqual(items[0].ops, []);
});

test('a set secret is checked but its ${NAME} placeholder is what gets stored (R9); it is absent from replaces', () => {
  const secret = 's3cret-value';
  const env = { TOKEN: secret };
  const profile = { version: 1, mcpServers: { s: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } } } };
  const added = planProfile(profile, emptyState, { ...ctx, env }).items[0];
  assert.equal(added.action, 'add');
  const [op] = added.ops;
  // the JSON goes on stdin (`-`), never into the argument list
  assert.deepEqual(op.args, ['mcp', 'add-json', 's', '-', '-s', 'user']);
  // Claude Code expands ${NAME} in user-scope MCP config when it starts, so the secret stays off disk
  assert.equal(JSON.parse(op.input).headers.Authorization, 'Bearer ${TOKEN}');
  assert.ok(!JSON.stringify(added).includes(secret));
  assert.deepEqual(op.inverse, ['mcp', 'remove', 's', '-s', 'user']);

  const state = { ...emptyState, mcpServers: { s: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer old-value' } } } };
  const updated = planProfile(profile, state, { ...ctx, env }).items[0];
  assert.equal(updated.action, 'update');
  assert.deepEqual(updated.replaces, [{ path: 'headers' }]);
  assert.deepEqual(updated.ops.map((o) => [o.args.slice(0, 2), o.inverse]), [
    [['mcp', 'remove'], null],
    [['mcp', 'add-json'], null],
  ]);
  assert.ok(!JSON.stringify(updated).includes(secret));
  const { ops, ...rest } = updated;
  assert.ok(!JSON.stringify(rest).includes('old-value'));
});

test('an MCP server already stored the same way is present', () => {
  const profile = { version: 1, mcpServers: { s: { command: 'x', env: { K: '${TOKEN}' } } } };
  // claude mcp add-json stores stdio servers with a type and empty defaults
  const state = { ...emptyState, mcpServers: { s: { type: 'stdio', command: 'x', args: [], env: { K: '${TOKEN}' } } } };
  const { items } = planProfile(profile, state, { ...ctx, env: { TOKEN: 'v' } });
  assert.deepEqual(actions(items), [['mcpServers:s', 'present']]);
  // a server stored with the resolved value (an older run) differs from the placeholder: it is updated
  const resolved = { ...emptyState, mcpServers: { s: { type: 'stdio', command: 'x', args: [], env: { K: 'v' } } } };
  assert.deepEqual(actions(planProfile(profile, resolved, { ...ctx, env: { TOKEN: 'v' } }).items), [['mcpServers:s', 'update']]);
});

test('connectors are skipped with directions', () => {
  const { items } = planProfile({ version: 1, connectors: ['Some Connector'] }, emptyState, ctx);
  assert.deepEqual(actions(items), [['connectors:Some Connector', 'skip']]);
  assert.equal(items[0].reason, 'add this connector in claude.ai Settings → Connectors, then sign in with /mcp');
});

// ---- skills ----

test('skills: missing folder is add, equal is present, changed is update listing changed and new files', () => {
  const c = newCtx();
  put(path.join(c.profileRoot, 'skills', 'sk', 'SKILL.md'), 'hello');
  put(path.join(c.profileRoot, 'skills', 'sk', 'ref', 'notes.md'), 'notes');
  const profile = { version: 1, skills: ['skills/sk'] };
  const target = path.join(c.home, '.claude', 'skills', 'sk');

  let item = planProfile(profile, emptyState, c).items[0];
  assert.equal(item.id, 'skills:sk');
  assert.equal(item.action, 'add');
  assert.deepEqual(
    item.ops.map((o) => [o.kind, o.file, o.content, o.executable, o.step]),
    [
      ['file', path.join(target, 'SKILL.md'), 'hello', false, 'profile:skills'],
      ['file', path.join(target, 'ref', 'notes.md'), 'notes', false, 'profile:skills'],
    ],
  );

  put(path.join(target, 'SKILL.md'), 'hello');
  put(path.join(target, 'ref', 'notes.md'), 'notes');
  put(path.join(target, 'mine.md'), 'kept');
  item = planProfile(profile, emptyState, c).items[0];
  assert.equal(item.action, 'present');
  assert.deepEqual(item.ops, []);

  put(path.join(target, 'SKILL.md'), 'edited by hand');
  fs.rmSync(path.join(target, 'ref'), { recursive: true });
  item = planProfile(profile, emptyState, c).items[0];
  assert.equal(item.action, 'update');
  assert.deepEqual(item.replaces.map((r) => r.path), [path.join(target, 'SKILL.md'), path.join(target, 'ref', 'notes.md')]);
  assert.deepEqual(item.ops.map((o) => o.file), [path.join(target, 'SKILL.md'), path.join(target, 'ref', 'notes.md')]);
  assert.ok(!JSON.stringify(item.ops).includes('mine.md'));
});

test('a skill folder missing from the profile is skipped', () => {
  const { items } = planProfile({ version: 1, skills: ['skills/none'] }, emptyState, ctx);
  assert.equal(items[0].action, 'skip');
  assert.match(items[0].reason, /not found/);
});

// ---- settings ----

test('a changed setting is an update listing old and new', () => {
  const { items } = planProfile({ version: 1, settings: { model: 'opus' } }, { ...emptyState, settings: { model: 'sonnet', other: 1 } }, ctx);
  assert.deepEqual(items.map((i) => [i.id, i.action]), [['settings:/model', 'update']]);
  assert.deepEqual(items[0].replaces, [{ path: '/model', from: 'sonnet', to: 'opus' }]);
  assert.deepEqual(items[0].ops, [
    { kind: 'json', file: path.join(ctx.home, '.claude', 'settings.json'), pointer: '/model', value: 'opus', mode: 'set', step: 'profile:settings' },
  ]);
});

test('settings: nested objects recurse, equal leaves are present, missing ones are add', () => {
  const profile = { version: 1, settings: { a: { b: 1, c: { d: true } }, 'x/y': 'z' } };
  const state = { ...emptyState, settings: { a: { b: 1 } } };
  const { items } = planProfile(profile, state, ctx);
  assert.deepEqual(actions(items), [
    ['settings:/a/b', 'present'],
    ['settings:/a/c/d', 'add'],
    ['settings:/x~1y', 'add'],
  ]);
  assert.equal(items[1].ops[0].mode, 'set');
});

test('arrays append, not replace', () => {
  const profile = { version: 1, settings: { permissions: { deny: ['A', 'B'] } } };
  let { items } = planProfile(profile, { ...emptyState, settings: { permissions: { deny: ['mine', 'A'] } } }, ctx);
  assert.deepEqual(actions(items), [['settings:/permissions/deny', 'update']]);
  assert.equal(items[0].replaces, undefined);
  assert.deepEqual(items[0].ops.map((o) => [o.pointer, o.value, o.mode]), [['/permissions/deny', ['B'], 'append-unique']]);

  ({ items } = planProfile(profile, { ...emptyState, settings: { permissions: { deny: ['B', 'mine', 'A'] } } }, ctx));
  assert.equal(items[0].action, 'present');
  ({ items } = planProfile(profile, emptyState, ctx));
  assert.equal(items[0].action, 'add');
  ({ items } = planProfile(profile, { ...emptyState, settings: { permissions: { deny: 'oops' } } }, ctx));
  assert.equal(items[0].action, 'skip');
});

// ---- node ----

test('node: lts with a default of 22 is present; 22 with a default of 20 is add via fnm', () => {
  let { items } = planProfile({ version: 1, node: { version: 'lts' } }, emptyState, { ...ctx, nodeManager: 'fnm', nodeDefaultMajor: 22 });
  assert.deepEqual(actions(items), [['node:lts', 'present']]);
  ({ items } = planProfile({ version: 1, node: { version: 22 } }, emptyState, { ...ctx, nodeManager: 'fnm', nodeDefaultMajor: 20 }));
  assert.deepEqual(actions(items), [['node:22', 'add']]);
  assert.deepEqual(items[0].ops, [
    { kind: 'node', command: ['fnm', 'install', '22'] },
    { kind: 'node', command: ['fnm', 'default', '22'] },
  ]);
});

test('node: nvm on macOS and Linux runs through bash, since nvm is a shell function', () => {
  let { items } = planProfile({ version: 1, node: { version: '24' } }, emptyState, { ...ctx, platform: 'linux', nodeManager: 'nvm', nodeDefaultMajor: 22 });
  assert.deepEqual(items[0].ops, [
    { kind: 'node', command: ['bash', '-c', '. "${NVM_DIR:-$HOME/.nvm}/nvm.sh" && nvm install 24 && nvm alias default 24'] },
  ]);
  ({ items } = planProfile({ version: 1, node: { version: 'lts' } }, emptyState, { ...ctx, platform: 'darwin', nodeManager: 'nvm', nodeDefaultMajor: 18 }));
  assert.deepEqual(items[0].ops, [
    { kind: 'node', command: ['bash', '-c', `. "\${NVM_DIR:-$HOME/.nvm}/nvm.sh" && nvm install --lts && nvm alias default 'lts/*'`] },
  ]);
});

test('node: nvm-windows runs nvm.exe directly', () => {
  let { items } = planProfile({ version: 1, node: { version: 24 } }, emptyState, { ...ctx, platform: 'win32', nodeManager: 'nvm', nodeDefaultMajor: 22 });
  assert.deepEqual(items[0].ops, [
    { kind: 'node', command: ['nvm', 'install', '24'] },
    { kind: 'node', command: ['nvm', 'use', '24'] },
  ]);
  ({ items } = planProfile({ version: 1, node: { version: 'lts' } }, emptyState, { ...ctx, platform: 'win32', nodeManager: 'nvm', nodeDefaultMajor: null }));
  assert.deepEqual(items[0].ops, [
    { kind: 'node', command: ['nvm', 'install', 'lts'] },
    { kind: 'node', command: ['nvm', 'use', 'lts'] },
  ]);
});

test('node: no manager is a skip', () => {
  const { items } = planProfile({ version: 1, node: { version: 'lts' } }, emptyState, { ...ctx, nodeManager: null, nodeDefaultMajor: 18 });
  assert.equal(items[0].action, 'skip');
  assert.equal(items[0].reason, 'no Node version manager found');
});

// ---- workbench steps ----

test('a step with nothing to do is present', () => {
  const c = newCtx();
  put(path.join(c.home, '.claude', 'settings.json'), { permissions: { deny: DENY_RULES } });
  const { items } = planProfile({ version: 1, workbench: ['deny-rules'] }, readState(c.home), c);
  assert.deepEqual(actions(items), [['workbench:deny-rules', 'present']]);
  assert.deepEqual(items[0].ops, []);
});

test('a step with writes previews them under its own name and ends with a step op', () => {
  const c = newCtx();
  const { items } = planProfile({ version: 1, workbench: ['deny-rules'] }, emptyState, c);
  assert.equal(items[0].action, 'add');
  assert.deepEqual(items[0].ops.map((o) => [o.kind, o.step, o.mode]), [
    ['json', 'deny-rules', 'append-unique'],
    ['step', 'deny-rules', undefined],
  ]);
});

test('statusline: replacing an existing statusLine is listed in replaces', () => {
  const c = newCtx();
  const hq = tmp('wbplan-hq-');
  put(path.join(hq, 'assets', 'statusline.sh'), '#!/bin/sh\necho hi\n');
  put(path.join(c.home, '.claude', 'plugins', 'installed_plugins.json'), { plugins: { 'workbench-hq@workbench': [{ scope: 'user', installPath: hq }] } });
  put(path.join(c.home, '.claude', 'settings.json'), { statusLine: { type: 'command', command: 'mine.sh' } });
  const { items } = planProfile({ version: 1, workbench: ['statusline'] }, readState(c.home), c);
  assert.equal(items[0].action, 'update');
  assert.deepEqual(items[0].replaces, [{ path: '/statusLine', from: { type: 'command', command: 'mine.sh' }, to: STATUS_LINE }]);
  const file = items[0].ops.find((o) => o.kind === 'file');
  assert.equal(file.content, '#!/bin/sh\necho hi\n');
  assert.equal(file.executable, true);
  assert.equal(file.step, 'statusline');
  assert.deepEqual(items[0].ops.at(-1), { kind: 'step', step: 'statusline' });
});

test('statusline before workbench-hq is installed waits for this run\'s plugins', () => {
  const c = newCtx();
  const profile = { version: 1, plugins: ['workbench-hq@workbench'], workbench: ['statusline'] };
  let item = planProfile(profile, emptyState, c).items.find((i) => i.section === 'workbench');
  assert.equal(item.action, 'add');
  assert.deepEqual(item.ops, [{ kind: 'step', step: 'statusline' }]);
  item = planProfile({ version: 1, workbench: ['statusline'] }, emptyState, c).items[0];
  assert.equal(item.action, 'skip');
  assert.match(item.reason, /workbench-hq/);
});

test('step commands become claude ops with inverses, and other programs become node ops', () => {
  const c = newCtx();
  const { items } = planProfile({ version: 1, workbench: ['karpathy', 'intel'] }, emptyState, c);
  const [karpathy, intel] = items;
  assert.deepEqual(karpathy.ops, [
    { kind: 'claude', args: ['plugin', 'marketplace', 'add', 'https://github.com/forrestchang/andrej-karpathy-skills.git'], inverse: null, needsName: true },
    {
      kind: 'claude',
      args: ['plugin', 'install', 'andrej-karpathy-skills@karpathy-skills'],
      inverse: ['plugin', 'uninstall', 'andrej-karpathy-skills@karpathy-skills', '-s', 'user'],
    },
    { kind: 'step', step: 'karpathy' },
  ]);
  assert.deepEqual(intel.ops, [
    { kind: 'node', command: ['npm', 'i', '-g', '@colbymchenry/codegraph'] },
    { kind: 'node', command: ['uv', 'tool', 'install', 'graphifyy[mcp]'] },
    { kind: 'claude', args: ['plugin', 'install', 'workbench-intel@workbench'], inverse: ['plugin', 'uninstall', 'workbench-intel@workbench', '-s', 'user'] },
    { kind: 'step', step: 'intel' },
  ]);
});

test('re-run: intel with its tools on PATH and its plugin installed is present', () => {
  const c = newCtx();
  const bin = tmp('wbplan-bin-');
  for (const n of ['codegraph', 'graphify-mcp', 'uv']) put(path.join(bin, n), '#!/bin/sh\n'), fs.chmodSync(path.join(bin, n), 0o755);
  const { items } = planProfile({ version: 1, workbench: ['intel'] }, { ...emptyState, plugins: ['workbench-intel@workbench'] }, { ...c, pathEnv: bin });
  assert.deepEqual(actions(items), [['workbench:intel', 'present']]);
  assert.deepEqual(items[0].ops, []);
});

test('re-run: karpathy commands already satisfied by the state are dropped', () => {
  const c = newCtx();
  const market = { name: 'karpathy-skills', key: 'github:forrestchang/andrej-karpathy-skills' };
  let { items } = planProfile({ version: 1, workbench: ['karpathy'] }, { ...emptyState, marketplaces: [market], plugins: ['andrej-karpathy-skills@karpathy-skills'] }, c);
  assert.deepEqual(actions(items), [['workbench:karpathy', 'present']]);
  assert.deepEqual(items[0].ops, []);

  // the marketplace is known under another name in github form: only the install is left
  put(path.join(c.home, '.claude', 'plugins', 'known_marketplaces.json'), { mirror: { source: { source: 'github', repo: 'forrestchang/andrej-karpathy-skills' } } });
  ({ items } = planProfile({ version: 1, workbench: ['karpathy'] }, readState(c.home), c));
  assert.equal(items[0].action, 'add');
  assert.deepEqual(items[0].ops.map((o) => o.args?.slice(0, 2) ?? o.kind), [['plugin', 'install'], 'step']);
});

// ---- order ----

test('items come out in section order', () => {
  const profile = {
    version: 1,
    workbench: ['deny-rules'],
    settings: { model: 'opus' },
    skills: ['skills/none'],
    connectors: ['c'],
    mcpServers: { s: { command: 'x' } },
    plugins: ['p@m'],
    marketplaces: ['https://example.com/m.git'],
    node: { version: 24 },
  };
  const { items } = planProfile(profile, emptyState, { ...ctx, nodeManager: 'fnm' });
  assert.deepEqual(
    items.map((i) => i.section),
    ['node', 'marketplaces', 'plugins', 'mcpServers', 'connectors', 'skills', 'settings', 'workbench'],
  );
  for (const i of items) assert.equal(i.id.split(':')[0], i.section);
});

test('a settings array append carries the values it adds (M3)', () => {
  const state = { ...emptyState, settings: { permissions: { deny: ['A'] } } };
  const { items } = planProfile({ version: 1, settings: { permissions: { deny: ['A', 'B', 'C'] } } }, state, ctx);
  assert.deepEqual(items[0].appends, ['B', 'C']);
});

test('a plugin already installed from another marketplace is skipped, not added (spec 5.5, M11)', () => {
  const state = { ...emptyState, plugins: ['tool@other-market'] };
  const { items } = planProfile({ version: 1, plugins: ['tool@m', 'new@m'] }, state, ctx);
  assert.deepEqual(actions(items), [['plugins:tool@m', 'skip'], ['plugins:new@m', 'add']]);
  assert.match(items[0].reason, /already installed from other-market/);
  assert.deepEqual(items[0].ops, []);
});

test('node: without manager flags (plan run directly) the item says it was not checked here (M16)', () => {
  const { items } = planProfile({ version: 1, node: { version: 'lts' } }, emptyState, { ...ctx, nodeManager: null, nodeDefaultMajor: null, nodeManagerChecked: false });
  assert.deepEqual(actions(items), [['node:lts', 'skip']]);
  assert.match(items[0].reason, /not checked here/);
  // a manager reported as none is still "no Node version manager found"
  const none = planProfile({ version: 1, node: { version: 'lts' } }, emptyState, { ...ctx, nodeManager: null, nodeDefaultMajor: null }).items[0];
  assert.equal(none.reason, 'no Node version manager found');
});
