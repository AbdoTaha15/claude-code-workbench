import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPlan, nodeSpawn } from '../lib/profile/apply.mjs';
import { planProfile } from '../lib/profile/plan.mjs';
import { readState } from '../lib/profile/state.mjs';
import { loadProfileLedger } from '../lib/profile/profile-ledger.mjs';
import { LedgerError, undoAll, workbenchDir } from '../lib/ledger.mjs';

const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};
const readLog = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const setupLedger = (home) => path.join(workbenchDir(home), 'ledger.json');
const profileLedger = (home) => path.join(workbenchDir(home), 'profile-ledger.json');
const okNode = () => ({ status: 0, stdout: '', stderr: '' });

const URL_ = 'https://github.com/o/r.git';
const MARKETS = JSON.stringify([{ name: 'r', source: 'github', repo: 'o/r', installLocation: 'x' }]);
const ADD = ['plugin', 'marketplace', 'add', URL_, '--scope', 'user'];

/** A temp home, a profile folder with one skill, and a profile covering marketplace, plugin, MCP server, setting, skill. */
function setup() {
  const home = tmp('wbapply-home-');
  const profileRoot = tmp('wbapply-prof-');
  put(path.join(profileRoot, 'skills', 'demo', 'SKILL.md'), '# demo\n');
  const profile = {
    version: 1,
    marketplaces: [URL_],
    plugins: ['p@r'],
    mcpServers: { s: { command: 'x', env: { K: '${TOKEN}' } } },
    skills: ['skills/demo'],
    settings: { model: 'opus' },
  };
  const ctx = { home, profileRoot, env: { TOKEN: 's3cret' }, nodeManager: null, nodeDefaultMajor: 22, pathEnv: '' };
  const log = path.join(tmp('wbapply-log-'), 'log');
  const env = (extra = {}) => ({ ...process.env, WORKBENCH_CLAUDE_BIN: FAKE, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MARKETS: MARKETS, ...extra });
  return { home, profile, ctx, log, env };
}

test('happy path: every section applies in order and both ledgers record it', async () => {
  const { home, profile, ctx, log, env } = setup();
  const plan = planProfile(profile, readState(home), ctx);
  const r = await applyPlan(plan, { home, env: env(), runNode: okNode });

  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.applied.map((i) => i.id), ['marketplaces:' + URL_, 'plugins:p@r', 'mcpServers:s', 'skills:demo', 'settings:/model']);
  assert.deepEqual(readLog(log).map((a) => a.slice(0, 3)), [
    ['plugin', 'marketplace', 'add'],
    ['plugin', 'marketplace', 'list'],
    ['plugin', 'install', 'p@r'],
    ['mcp', 'add-json', 's'],
    ['update'],
  ]);
  assert.deepEqual(r.checks, [{ args: ['update'], ok: true }]);

  const pl = await loadProfileLedger(home);
  assert.deepEqual(
    pl.entries.map((e) => [e.id, e.section, e.command, e.inverse]),
    [
      ['marketplaces:' + URL_, 'marketplaces', ADD, ['plugin', 'marketplace', 'remove', 'r', '--scope', 'user']],
      ['plugins:p@r', 'plugins', ['plugin', 'install', 'p@r', '-s', 'user', '-y'], ['plugin', 'uninstall', 'p@r', '-s', 'user']],
      ['mcpServers:s', 'mcpServers', ['mcp', 'add-json', 's', '-', '-s', 'user'], ['mcp', 'remove', 's', '-s', 'user']],
    ],
  );

  const sl = JSON.parse(fs.readFileSync(setupLedger(home), 'utf8'));
  assert.deepEqual(sl.entries.map((e) => [e.kind, e.step]), [['file', 'profile:skills'], ['json', 'profile:settings']]);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'demo', 'SKILL.md'), 'utf8'), '# demo\n');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).model, 'opus');
});

test('Review Focus 5: a failed marketplace skips its plugin; later items still apply; ledgers stay valid', async () => {
  const { home, profile, ctx, log, env } = setup();
  const plan = planProfile(profile, readState(home), ctx);
  const r = await applyPlan(plan, { home, env: env({ FAKE_CLAUDE_FAIL: JSON.stringify({ [ADD.join(' ')]: 1 }) }), runNode: okNode });

  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].item.id, 'marketplaces:' + URL_);
  assert.equal(r.failed[0].error, 'fake claude: failing');
  assert.deepEqual(r.skipped.map((i) => [i.id, i.reason]), [['plugins:p@r', 'its marketplace failed to add']]);
  assert.deepEqual(r.applied.map((i) => i.id), ['mcpServers:s', 'skills:demo', 'settings:/model']);
  assert.ok(!readLog(log).some((a) => a[1] === 'install'));

  const pl = await loadProfileLedger(home);
  assert.deepEqual(pl.entries.map((e) => e.id), ['mcpServers:s']);
  const undo = await undoAll(home, { apply: false });
  assert.equal(undo.plan.length, 2);
});

test('Review Focus 4: a run straight after a successful run plans no changes, only update checks', async () => {
  const { home, profile, ctx, log, env } = setup();
  await applyPlan(planProfile(profile, readState(home), ctx), { home, env: env(), runNode: okNode });

  // what the real claude would have written
  put(path.join(home, '.claude', 'plugins', 'known_marketplaces.json'), { r: { source: { source: 'github', repo: 'o/r' } } });
  put(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), { plugins: { 'p@r': [{ scope: 'user', installPath: 'x' }] } });
  // the ${NAME} placeholder is stored, not the value (R9)
  put(path.join(home, '.claude.json'), { mcpServers: { s: { type: 'stdio', command: 'x', args: [], env: { K: '${TOKEN}' } } } });

  const again = planProfile(profile, readState(home), ctx);
  assert.deepEqual(again.items.filter((i) => i.action !== 'present'), []);
  assert.deepEqual(again.updateChecks.map((c) => c.args), [['update'], ['plugin', 'marketplace', 'update', 'r'], ['plugin', 'update', 'p@r', '-s', 'user', '-y']]);

  fs.rmSync(log);
  const r = await applyPlan(again, { home, env: env(), runNode: okNode });
  assert.deepEqual([r.applied, r.skipped, r.failed], [[], [], []]);
  assert.deepEqual(readLog(log), again.updateChecks.map((c) => c.args));
  assert.ok(r.checks.every((c) => c.ok));
});

test('Review Focus 3: a set secret appears in neither ledger nor the result, even when the add fails', async () => {
  const { home, profile, ctx, env } = setup();
  const plan = planProfile(profile, readState(home), ctx);
  // the placeholder is stored, so not even the op carries the value; it is only checked to be set
  assert.ok(!JSON.stringify(plan).includes('s3cret'));
  const r = await applyPlan(plan, { home, env: env(), runNode: okNode });
  assert.ok(!fs.readFileSync(setupLedger(home), 'utf8').includes('s3cret'));
  assert.ok(!fs.readFileSync(profileLedger(home), 'utf8').includes('s3cret'));
  assert.ok(!JSON.stringify(r).includes('s3cret'));

  const { home: h2, profile: p2, ctx: c2, env: e2 } = setup();
  const plan2 = planProfile(p2, readState(h2), c2);
  const addOp = plan2.items.find((i) => i.id === 'mcpServers:s').ops[0];
  // the fake matches with the stdin text in place of "-"
  const key = [...addOp.args.slice(0, 3), addOp.input, ...addOp.args.slice(4)].join(' ');
  const r2 = await applyPlan(plan2, { home: h2, env: e2({ FAKE_CLAUDE_FAIL: JSON.stringify({ [key]: 2 }) }), runNode: okNode });
  assert.deepEqual(r2.failed.map((f) => f.item.id), ['mcpServers:s']);
  assert.ok(!JSON.stringify(r2).includes('s3cret'));
  assert.ok(!fs.readFileSync(profileLedger(h2), 'utf8').includes('s3cret'));
});

test('a workbench step is planned again at apply time: preview ops ignored, writes under its name, satisfied commands dropped', async () => {
  const { home, log, env } = setup();
  put(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), { plugins: { 'have@m': [{ scope: 'user', installPath: 'x' }] } });
  const settings = path.join(home, '.claude', 'settings.json');
  const script = path.join(workbenchDir(home), 'fake.sh');
  const seen = [];
  const steps = {
    fake: {
      plan: (c) => {
        seen.push(c);
        return {
          step: 'fake',
          writes: [
            { kind: 'json', file: settings, pointer: '/x', value: 1, mode: 'set' },
            { kind: 'file', file: script, value: '#!/bin/sh\n', executable: true },
          ],
          commands: ['claude plugin install have@m', 'claude plugin install q@m', 'tool --flag'],
          notes: [],
        };
      },
    },
  };
  const item = {
    section: 'workbench',
    id: 'workbench:fake',
    action: 'add',
    ops: [{ kind: 'json', file: settings, pointer: '/x', value: 99, mode: 'set', step: 'fake' }, { kind: 'step', step: 'fake' }],
  };
  const ran = [];
  const runNode = (cmd) => (ran.push(cmd), okNode());
  const r = await applyPlan({ items: [item], updateChecks: [] }, { home, env: env(), runNode, steps, pathEnv: 'P' });

  assert.deepEqual(r.failed, []);
  assert.deepEqual(seen, [{ home, cwd: home, pathEnv: 'P', areas: [] }]);
  assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).x, 1);
  assert.ok(fs.statSync(script).mode & 0o100);
  const sl = JSON.parse(fs.readFileSync(setupLedger(home), 'utf8'));
  // the profile's mark sits on the setup-ledger entry itself, written in the same atomic write
  assert.deepEqual(sl.entries.map((e) => [e.kind, e.step, e.origin]), [['json', 'fake', 'profile'], ['file', 'fake', 'profile']]);
  const pl = await loadProfileLedger(home);
  assert.deepEqual(pl.workbenchSteps, ['fake']);
  assert.equal('stepEntries' in pl, false);
  assert.deepEqual(pl.entries.map((e) => [e.id, e.section, e.step, e.command, e.inverse]), [
    ['workbench:fake', 'workbench', 'fake', ['plugin', 'install', 'q@m'], ['plugin', 'uninstall', 'q@m', '-s', 'user']],
  ]);
  assert.deepEqual(readLog(log), [['plugin', 'install', 'q@m']]);
  assert.deepEqual(ran, [['tool', '--flag']]);
  assert.deepEqual(r.applied[0].actual.map((o) => o.kind), ['json', 'file', 'claude', 'node']);
});

test('a workbench step whose writes are all no-ops records neither the step nor its entries', async () => {
  const { home, env } = setup();
  const settings = path.join(home, '.claude', 'settings.json');
  put(settings, { x: 1 });
  const steps = { noop: { plan: () => ({ step: 'noop', writes: [{ kind: 'json', file: settings, pointer: '/x', value: 1, mode: 'set' }], commands: [], notes: ['already set'] }) } };
  const item = { section: 'workbench', id: 'workbench:noop', action: 'add', ops: [{ kind: 'step', step: 'noop' }] };
  const r = await applyPlan({ items: [item], updateChecks: [] }, { home, env: env(), runNode: okNode, steps });
  assert.deepEqual(r.failed, []);
  assert.deepEqual((await loadProfileLedger(home)).workbenchSteps, []);
  assert.equal(fs.existsSync(setupLedger(home)), false);
});

test('only the writes that changed something are recorded, each marked origin profile', async () => {
  const { home, env } = setup();
  const settings = path.join(home, '.claude', 'settings.json');
  put(settings, { x: 1 });
  const steps = {
    mixed: {
      plan: () => ({
        step: 'mixed',
        writes: [
          { kind: 'json', file: settings, pointer: '/x', value: 1, mode: 'set' },
          { kind: 'json', file: settings, pointer: '/y', value: 2, mode: 'set' },
        ],
        commands: [],
        notes: [],
      }),
    },
  };
  const item = { section: 'workbench', id: 'workbench:mixed', action: 'add', ops: [{ kind: 'step', step: 'mixed' }] };
  await applyPlan({ items: [item], updateChecks: [] }, { home, env: env(), runNode: okNode, steps });
  const sl = JSON.parse(fs.readFileSync(setupLedger(home), 'utf8'));
  assert.deepEqual(sl.entries.map((e) => [e.step, e.pointer, e.origin]), [['mixed', '/y', 'profile']]);
  assert.deepEqual((await loadProfileLedger(home)).workbenchSteps, ['mixed']);
});

test('a workbench step with nothing left to run at apply time is skipped with its first note', async () => {
  const { home, env } = setup();
  const steps = { idle: { plan: () => ({ step: 'idle', writes: [], commands: [], notes: ['install the helper plugin first'] }) } };
  const item = { section: 'workbench', id: 'workbench:idle', action: 'add', ops: [{ kind: 'step', step: 'idle' }] };
  const r = await applyPlan({ items: [item], updateChecks: [] }, { home, env: env(), runNode: okNode, steps });
  assert.deepEqual([r.applied, r.failed], [[], []]);
  assert.deepEqual(r.skipped.map((i) => [i.id, i.reason]), [['workbench:idle', 'install the helper plugin first']]);
  assert.deepEqual((await loadProfileLedger(home)).workbenchSteps, []);
});

test('a failing node op fails its item with a one-line error; ENOENT counts as failure', async () => {
  const { home, env } = setup();
  const items = [
    { section: 'node', id: 'node:22', action: 'add', ops: [{ kind: 'node', command: ['fnm', 'install', '22'] }, { kind: 'node', command: ['fnm', 'default', '22'] }] },
    { section: 'node', id: 'node:20', action: 'add', ops: [{ kind: 'node', command: ['nope'] }] },
  ];
  const ran = [];
  const runNode = (cmd) => {
    ran.push(cmd);
    if (cmd[0] === 'nope') return { status: null, error: Object.assign(new Error('spawnSync nope ENOENT'), { code: 'ENOENT' }), stderr: '' };
    return { status: 4, stdout: '', stderr: 'bad version\nmore detail\n' };
  };
  const r = await applyPlan({ items, updateChecks: [] }, { home, env: env(), runNode });
  assert.deepEqual(r.failed.map((f) => [f.item.id, f.error]), [['node:22', 'bad version'], ['node:20', 'spawnSync nope ENOENT']]);
  assert.deepEqual(ran, [['fnm', 'install', '22'], ['nope']]);
});

test('present and skip items do not run; a marketplace whose name is not listed gets a note and no ledger entry', async () => {
  const { home, log, env } = setup();
  const items = [
    { section: 'plugins', id: 'plugins:a@b', action: 'present', ops: [] },
    { section: 'connectors', id: 'connectors:c', action: 'skip', reason: 'do it by hand', ops: [] },
    { section: 'marketplaces', id: 'marketplaces:' + URL_, action: 'add', ops: [{ kind: 'claude', args: ADD, inverse: null, needsName: true }] },
  ];
  const r = await applyPlan({ items, updateChecks: [{ args: ['plugin', 'marketplace', 'update', 'zz'] }] }, {
    home,
    env: env({ FAKE_CLAUDE_MARKETS: '[]', FAKE_CLAUDE_FAIL: JSON.stringify({ 'plugin marketplace update zz': 1 }) }),
    runNode: okNode,
  });
  assert.deepEqual(r.skipped.map((i) => i.id), ['connectors:c']);
  assert.deepEqual(r.applied.map((i) => i.id), ['marketplaces:' + URL_]);
  assert.match(r.applied[0].notes[0], /could not find/);
  assert.deepEqual((await loadProfileLedger(home)).entries, []);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.checks, [{ args: ['plugin', 'marketplace', 'update', 'zz'], ok: false, error: 'fake claude: failing' }]);
  assert.deepEqual(readLog(log).map((a) => a.join(' ')), [ADD.join(' '), 'plugin marketplace list --json', 'plugin marketplace update zz']);
});

test('a corrupt ledger throws before anything runs', async () => {
  const { home, profile, ctx, log, env } = setup();
  put(profileLedger(home), '{not json');
  await assert.rejects(applyPlan(planProfile(profile, readState(home), ctx), { home, env: env(), runNode: okNode }), LedgerError);
  const h2 = setup();
  put(setupLedger(h2.home), { version: 2 });
  await assert.rejects(applyPlan(planProfile(h2.profile, readState(h2.home), h2.ctx), { home: h2.home, env: h2.env(), runNode: okNode }), LedgerError);
  assert.deepEqual([...readLog(log), ...readLog(h2.log)], []);
});

test('a failed MCP update re-adds the old server config; no secret anywhere', async () => {
  const { home, profile, ctx, log, env } = setup();
  const old = { command: 'old', env: { K: '0ldsecret' } };
  put(path.join(home, '.claude.json'), { mcpServers: { s: old } });
  const plan = planProfile({ version: 1, mcpServers: profile.mcpServers }, readState(home), ctx);
  const item = plan.items[0];
  assert.equal(item.action, 'update');
  const ADD_JSON = ['mcp', 'add-json', 's', '-', '-s', 'user'];
  assert.deepEqual(item.ops[1].args, ADD_JSON);
  const newJson = item.ops[1].input;
  const oldJson = JSON.stringify(old);
  // the fake matches FAKE_CLAUDE_FAIL with the stdin text in place of "-"
  const key = (json) => `mcp add-json s ${json} -s user`;
  const stdinLog = path.join(tmp('wbapply-stdin-'), 'log');

  const r = await applyPlan(plan, { home, env: env({ FAKE_CLAUDE_FAIL: JSON.stringify({ [key(newJson)]: 1 }), FAKE_CLAUDE_STDIN_LOG: stdinLog }), runNode: okNode });
  assert.deepEqual(readLog(log), [['mcp', 'remove', 's', '-s', 'user'], ADD_JSON, ADD_JSON, ['update']]);
  assert.deepEqual(readLog(stdinLog).map((l) => l.stdin), [newJson, oldJson]);
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].restored, true);
  assert.equal(r.failed[0].error, 'fake claude: failing');
  const text = [JSON.stringify(r), fs.existsSync(profileLedger(home)) ? fs.readFileSync(profileLedger(home), 'utf8') : ''].join('');
  for (const secret of ['s3cret', '0ldsecret']) assert.ok(!text.includes(secret), secret);
  assert.deepEqual((await loadProfileLedger(home)).entries, []);

  // the restore itself fails: reported, still no secret
  const h2 = setup();
  put(path.join(h2.home, '.claude.json'), { mcpServers: { s: old } });
  const plan2 = planProfile({ version: 1, mcpServers: profile.mcpServers }, readState(h2.home), h2.ctx);
  const fail = { [key(plan2.items[0].ops[1].input)]: 1, [key(oldJson)]: 1 };
  const r2 = await applyPlan(plan2, { home: h2.home, env: h2.env({ FAKE_CLAUDE_FAIL: JSON.stringify(fail) }), runNode: okNode });
  assert.equal(r2.failed[0].restored, false);
  assert.ok(!JSON.stringify(r2).includes('0ldsecret'));

  // the remove itself fails: nothing was removed, so nothing is re-added
  const h3 = setup();
  put(path.join(h3.home, '.claude.json'), { mcpServers: { s: old } });
  const plan3 = planProfile({ version: 1, mcpServers: profile.mcpServers }, readState(h3.home), h3.ctx);
  const r3 = await applyPlan(plan3, { home: h3.home, env: h3.env({ FAKE_CLAUDE_FAIL: JSON.stringify({ 'mcp remove s -s user': 1 }) }), runNode: okNode });
  assert.equal(r3.failed[0].restored, undefined);
  assert.deepEqual(readLog(h3.log), [['mcp', 'remove', 's', '-s', 'user'], ['update']]);
});

test('runNode on Windows runs a .cmd shim through cmd.exe, safely quoted; a real .exe or another OS runs directly', () => {
  const dir = tmp('wbapply-path-');
  put(path.join(dir, 'npm.cmd'), '@echo off\n');
  put(path.join(dir, 'uv.bat'), '@echo off\n');
  const env = { PATH: dir };
  const shim = nodeSpawn(['npm', 'i', '-g', 'a b'], { platform: 'win32', env });
  assert.equal(shim.file, 'cmd.exe');
  assert.deepEqual(shim.args, ['/d', '/s', '/c', `"${path.join(dir, 'npm.cmd')} i -g "a b""`]);
  assert.equal(shim.opts.windowsVerbatimArguments, true);
  assert.equal(shim.opts.shell, false);
  assert.equal(shim.opts.maxBuffer, 16 * 1024 * 1024);
  assert.equal(nodeSpawn(['uv', 'tool', 'install', 'x'], { platform: 'win32', env }).file, 'cmd.exe');
  assert.throws(() => nodeSpawn(['npm', 'i', '%PATH%'], { platform: 'win32', env }), /refused/);

  put(path.join(dir, 'npm.exe'), '');
  assert.deepEqual(nodeSpawn(['npm', 'i'], { platform: 'win32', env }).file, path.join(dir, 'npm.exe'));
  const plain = nodeSpawn(['uv', 'tool'], { platform: 'linux', env });
  assert.deepEqual([plain.file, plain.args, plain.opts.windowsVerbatimArguments, plain.opts.maxBuffer], ['uv', ['tool'], undefined, 16 * 1024 * 1024]);
  assert.equal(nodeSpawn(['fnm', 'install'], { platform: 'win32', env }).file, 'fnm');
});

test('an MCP update whose add could not be spawned fails before the remove runs: the old server stays', async () => {
  const { home, ctx, log, env } = setup();
  const name = 'odd%name';
  put(path.join(home, '.claude.json'), { mcpServers: { [name]: { command: 'old' } } });
  const plan = planProfile({ version: 1, mcpServers: { [name]: { command: 'new' } } }, readState(home), ctx);
  assert.equal(plan.items[0].action, 'update');
  // a claude found only as a .cmd shim: cmd.exe cannot carry the "%", so the item is refused before anything runs
  const shim = path.join(tmp('wbapply-shim-'), 'claude.cmd');
  put(shim, '@echo off\n');
  const r = await applyPlan(plan, { home, env: env(), bin: shim, platform: 'win32', runNode: okNode });
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].error, /refused: argument cannot be passed safely through cmd.exe/);
  assert.equal(r.failed[0].restored, undefined);
  assert.deepEqual(readLog(log), []);
});
