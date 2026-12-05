import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateProfile } from '../lib/profile/schema.mjs';
import { applyPlan } from '../lib/profile/apply.mjs';
import { recordAndWriteFile, recordAndWriteJson, undoAll } from '../lib/ledger.mjs';
import { loadProfileLedger } from '../lib/profile/profile-ledger.mjs';
import { planProfile } from '../lib/profile/plan.mjs';
import { readState } from '../lib/profile/state.mjs';
import * as denyRules from '../lib/steps/deny-rules.mjs';
import * as statusline from '../lib/steps/statusline.mjs';

const CLI = fileURLToPath(new URL('../bin/workbench-profile', import.meta.url));
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const DEFAULT = fileURLToPath(new URL('../profiles/default.json', import.meta.url));

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};
const readLog = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A temp home, a fake-claude log, and a runner that spawns the CLI against them. */
function setup() {
  const home = tmp('wbprof-home-');
  const log = path.join(tmp('wbprof-log-'), 'log');
  const run = (args, extra = {}) =>
    spawnSync(process.execPath, [CLI, ...args], {
      encoding: 'utf8',
      env: { ...process.env, WORKBENCH_HOME: home, WORKBENCH_CLAUDE_BIN: FAKE, FAKE_CLAUDE_LOG: log, WORKBENCH_TTY: '/nonexistent/tty', ...extra },
    });
  return { home, log, run };
}
const profileFile = (obj) => {
  const f = path.join(tmp('wbprof-p-'), 'profile.json');
  put(f, obj);
  return f;
};
const MARKET = 'https://github.com/o/r.git';
const SMALL = { version: 1, marketplaces: [MARKET], plugins: ['p@r'] };
const settingsOf = (home) => path.join(home, '.claude', 'settings.json');

test('default.json is a valid profile and matches the spec', () => {
  const p = JSON.parse(fs.readFileSync(DEFAULT, 'utf8'));
  assert.deepEqual(validateProfile(p), []);
  assert.deepEqual(p, {
    version: 1,
    node: { version: 'lts' },
    marketplaces: ['https://github.com/AbdoTaha15/claude-code-workbench.git', 'https://github.com/anthropics/claude-plugins-official.git'],
    plugins: ['workbench-suite@workbench'],
    workbench: ['karpathy', 'statusline', 'deny-rules'],
  });
});

test('plan with no profile lists the default profile items and the update checks', () => {
  const { run, log } = setup();
  const r = run(['plan', '--node-default', '22']);
  assert.equal(r.status, 0, r.stderr);
  for (const s of ['marketplaces:https://github.com/AbdoTaha15/claude-code-workbench.git', 'marketplaces:https://github.com/anthropics/claude-plugins-official.git', 'plugins:workbench-suite@workbench', 'workbench:karpathy', 'workbench:deny-rules']) {
    assert.ok(r.stdout.includes(s), `missing ${s} in:\n${r.stdout}`);
  }
  assert.match(r.stdout, /Update checks: \d+/);
  assert.deepEqual(readLog(log), []);
});

test('plan --json prints items and updateChecks', () => {
  const { run } = setup();
  const r = run(['plan', '--profile', profileFile(SMALL), '--json']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.items.map((i) => [i.id, i.action]), [['marketplaces:' + MARKET, 'add'], ['plugins:p@r', 'add']]);
  assert.deepEqual(out.updateChecks[0], { args: ['update'] });
});

test('plan shows what replaces the owner values and the changed MCP keys', () => {
  const { home, run } = setup();
  put(settingsOf(home), { model: 'sonnet' });
  put(path.join(home, '.claude.json'), { mcpServers: { s: { command: 'old' } } });
  const f = profileFile({ version: 1, settings: { model: 'opus' }, mcpServers: { s: { command: 'new' } } });
  const r = run(['plan', '--profile', f]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\/model: "sonnet" → "opus"/);
  assert.match(r.stdout, /replaces your value/);
  assert.match(r.stdout, /changed: command/);
  assert.match(r.stdout, /1 update/);
});

test('plan shows skip reasons', () => {
  const { run } = setup();
  const f = profileFile({ version: 1, mcpServers: { s: { command: 'x', env: { K: '${WB_UNSET_VAR}' } } } });
  const r = run(['plan', '--profile', f], { WB_UNSET_VAR: '' });
  assert.match(r.stdout, /WB_UNSET_VAR is not set/);
});

test('a bad profile exits 2 with the key path on stderr and nothing else', () => {
  const { run, log } = setup();
  const f = profileFile({ version: 1, marketplaces: ['http://insecure.example/x.git'] });
  for (const cmd of ['plan', 'apply']) {
    const r = run([cmd, '--profile', f, '--yes']);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /marketplaces/);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  }
  assert.deepEqual(readLog(log), []);
});

test('a missing profile file exits 2', () => {
  const { run } = setup();
  const r = run(['plan', '--profile', '/nonexistent/p.json']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot read/);
});

test('usage errors exit 2', () => {
  const { run } = setup();
  assert.equal(run([]).status, 2);
  assert.equal(run(['bogus']).status, 2);
  assert.equal(run(['plan', '--wat']).status, 2);
  assert.equal(run(['plan', '--profile']).status, 2);
  assert.equal(run(['plan', '--node-manager-found', 'zsh']).status, 2);
  assert.equal(run(['plan', '--node-default', 'abc']).status, 2);
});

test('export without --out is a usage error (exit 2)', () => {
  const { run } = setup();
  const r = run(['export']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--out/);
});

test('--node-manager-found and --node-default drive the node item', () => {
  const { run } = setup();
  const f = profileFile({ version: 1, node: { version: 'lts' } });
  const a = JSON.parse(run(['plan', '--profile', f, '--json', '--node-manager-found', 'fnm', '--node-default', '18']).stdout);
  assert.equal(a.items[0].action, 'add');
  assert.deepEqual(a.items[0].ops[0].command, ['fnm', 'install', 'lts-latest']);
  const b = JSON.parse(run(['plan', '--profile', f, '--json', '--node-manager-found', 'none', '--node-default', '18']).stdout);
  assert.equal(b.items[0].action, 'skip');
  const c = JSON.parse(run(['plan', '--profile', f, '--json', '--node-default', '22']).stdout);
  assert.equal(c.items[0].action, 'present');
});

test('apply --dry-run prints the plan and runs no claude command', () => {
  const { run, log, home } = setup();
  const r = run(['apply', '--dry-run', '--profile', profileFile(SMALL), '--yes']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /plugins:p@r/);
  assert.deepEqual(readLog(log), []);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'workbench')), false);
});

test('apply without --yes and without a terminal exits 3 and changes nothing', () => {
  const { run, log, home } = setup();
  const r = run(['apply', '--profile', profileFile({ ...SMALL, settings: { model: 'opus' } })]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /--yes/);
  assert.deepEqual(readLog(log), []);
  assert.equal(fs.existsSync(settingsOf(home)), false);
});

test('apply asks "Apply N changes?" and answering y applies', () => {
  const { run, log, home } = setup();
  const tty = path.join(tmp('wbprof-tty-'), 'tty');
  put(tty, 'y\n');
  const r = run(['apply', '--profile', profileFile({ version: 1, settings: { model: 'opus' } })], { WORKBENCH_TTY: tty });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).model, 'opus');
  assert.match(r.stdout, /Applied: 1/);
  assert.deepEqual(readLog(log).map((a) => a[0]), ['update']);
});

test('answering n cancels and changes nothing', () => {
  const { run, log, home } = setup();
  const tty = path.join(tmp('wbprof-tty-'), 'tty');
  put(tty, 'n\n');
  const r = run(['apply', '--profile', profileFile({ version: 1, settings: { model: 'opus' } })], { WORKBENCH_TTY: tty });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Nothing was changed/);
  assert.deepEqual(readLog(log), []);
  assert.equal(fs.existsSync(settingsOf(home)), false);
});

test('apply --yes applies, prints counts and the update checks', () => {
  const { run, log } = setup();
  const r = run(['apply', '--yes', '--profile', profileFile(SMALL)], { FAKE_CLAUDE_MARKETS: JSON.stringify([{ name: 'r', source: 'github', repo: 'o/r' }]) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Applied: 2, skipped: 0, failed: 0/);
  assert.match(r.stdout, /Update checks: 1 ok, 0 failed/);
  assert.ok(readLog(log).some((a) => a.join(' ') === `plugin marketplace add ${MARKET} --scope user`));
});

test('apply with nothing to change does not prompt, still runs update checks; dry-run does not', () => {
  const { run, log } = setup();
  const f = profileFile({ version: 1, node: { version: 'lts' } });
  const r = run(['apply', '--profile', f, '--node-default', '22']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Update checks: 1 ok, 0 failed/);
  assert.deepEqual(readLog(log), [['update']]);
  fs.rmSync(log);
  const d = run(['apply', '--dry-run', '--profile', f, '--node-default', '22']);
  assert.equal(d.status, 0, d.stderr);
  assert.deepEqual(readLog(log), []);
});

test('a failing item gives exit 1 and a one-line error; an MCP update says it restored the old server', () => {
  const { run, home } = setup();
  put(path.join(home, '.claude.json'), { mcpServers: { s: { command: 'old' } } });
  const f = profileFile({ version: 1, mcpServers: { s: { command: 'new' } }, plugins: [] });
  const r = run(['apply', '--yes', '--profile', f], { FAKE_CLAUDE_FAIL: JSON.stringify({ [`mcp add-json s ${JSON.stringify({ command: 'new' })} -s user`]: 1 }) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /failed: 1/);
  assert.match(r.stdout, /mcpServers:s/);
  assert.match(r.stdout, /\(restored the previous server\)/);
});

test('--json: the secret value never appears; it is shown as <redacted> (plan and apply)', () => {
  const { run, home } = setup();
  const f = profileFile({ version: 1, mcpServers: { s: { command: 'x', env: { K: '${WB_TEST_TOKEN}' } } } });
  const env = { WB_TEST_TOKEN: 'sekrit-value-123' };
  const plan = run(['plan', '--json', '--profile', f], env);
  assert.equal(plan.status, 0, plan.stderr);
  assert.ok(!plan.stdout.includes('sekrit-value-123'));
  assert.ok(plan.stdout.includes('<redacted>'));
  const human = run(['plan', '--profile', f], env);
  assert.ok(!human.stdout.includes('sekrit-value-123'));
  const ap = run(['apply', '--yes', '--json', '--profile', f], env);
  assert.equal(ap.status, 0, ap.stderr);
  assert.ok(!ap.stdout.includes('sekrit-value-123') && !ap.stderr.includes('sekrit-value-123'));
  assert.equal(JSON.parse(ap.stdout).applied.length, 1);
  const ledgers = fs.readdirSync(path.join(home, '.claude', 'workbench')).map((n) => fs.readFileSync(path.join(home, '.claude', 'workbench', n), 'utf8')).join('');
  assert.ok(!ledgers.includes('sekrit-value-123'));
});

test('settings under /env and apiKeyHelper are redacted in the plan, with from and to', () => {
  const { home, run } = setup();
  put(settingsOf(home), { env: { TOK: 'old-env-secret' }, apiKeyHelper: 'old-helper-cmd' });
  const f = profileFile({ version: 1, settings: { env: { TOK: 'new-env-secret', NEWV: 'brand-new-secret' }, apiKeyHelper: 'new-helper-cmd', model: 'opus' } });
  for (const args of [['plan', '--profile', f], ['plan', '--json', '--profile', f], ['apply', '--dry-run', '--profile', f]]) {
    const r = run(args);
    assert.equal(r.status, 0, r.stderr);
    for (const s of ['old-env-secret', 'new-env-secret', 'brand-new-secret', 'old-helper-cmd', 'new-helper-cmd']) assert.ok(!r.stdout.includes(s), `${args.join(' ')} leaked ${s}`);
    assert.ok(r.stdout.includes('<redacted>'));
  }
  // an ordinary setting is still shown
  assert.ok(run(['plan', '--profile', f]).stdout.includes('/model'));
});

test('apply --yes with /env settings does not echo the values in its report', () => {
  const { home, run } = setup();
  put(settingsOf(home), { env: { TOK: 'old-env-secret' } });
  const f = profileFile({ version: 1, settings: { env: { TOK: 'new-env-secret' } } });
  for (const json of [[], ['--json']]) {
    put(settingsOf(home), { env: { TOK: 'old-env-secret' } });
    const r = run(['apply', '--yes', ...json, '--profile', f]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes('old-env-secret') && !r.stdout.includes('new-env-secret'));
  }
});

// ---- undo ----

const wbDir = (home) => path.join(home, '.claude', 'workbench');
const setupLedgerOf = (home) => path.join(wbDir(home), 'ledger.json');
const profileLedgerOf = (home) => path.join(wbDir(home), 'profile-ledger.json');
const MARKETS = JSON.stringify([{ name: 'r', source: 'github', repo: 'o/r' }]);
const NOT_UNDONE =
  'Not undone: Claude Code and plugin version updates, Node installs, PATH entries, shell lines, global tools, plugins installed as dependencies of a profile plugin, an MCP server the profile replaced (the old config is not kept).';

test('undo --yes restores the replaced setting, keeps other keys, uninstalls the plugin and empties both ledgers', async () => {
  const { home, run, log } = setup();
  put(settingsOf(home), { model: 'sonnet', keep: { me: true } });
  const f = profileFile({ ...SMALL, settings: { model: 'opus' } });
  const ap = run(['apply', '--yes', '--profile', f], { FAKE_CLAUDE_MARKETS: MARKETS });
  assert.equal(ap.status, 0, ap.stderr);
  assert.equal(JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).model, 'opus');
  fs.rmSync(log);

  const r = run(['undo', '--yes']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')), { model: 'sonnet', keep: { me: true } });
  const calls = readLog(log).map((a) => a.join(' '));
  assert.deepEqual(calls, ['plugin uninstall p@r -s user', 'plugin marketplace remove r --scope user']);
  assert.deepEqual((await loadProfileLedger(home)).entries, []);
  assert.equal(fs.existsSync(setupLedgerOf(home)), false);
  assert.ok(r.stdout.includes('plugin uninstall p@r -s user'));
  assert.ok(r.stdout.includes('/model'));
  assert.ok(r.stdout.includes(NOT_UNDONE));
  // a second undo has nothing to do
  const again = run(['undo']);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /Nothing to undo\./);
});

test('undo with nothing recorded prints "Nothing to undo." without asking, exit 0', () => {
  const { run, log } = setup();
  const r = run(['undo']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Nothing to undo\./);
  assert.deepEqual(readLog(log), []);
});

test('undo --dry-run shows the plan and the Not undone line and changes nothing', () => {
  const { home, run, log } = setup();
  put(settingsOf(home), { model: 'sonnet' });
  const f = profileFile({ ...SMALL, settings: { model: 'opus' } });
  run(['apply', '--yes', '--profile', f], { FAKE_CLAUDE_MARKETS: MARKETS });
  fs.rmSync(log);
  const before = fs.readFileSync(profileLedgerOf(home), 'utf8');
  const r = run(['undo', '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('plugin uninstall p@r -s user'));
  assert.ok(r.stdout.includes('/model'));
  assert.ok(r.stdout.includes(NOT_UNDONE));
  assert.deepEqual(readLog(log), []);
  assert.equal(JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).model, 'opus');
  assert.equal(fs.readFileSync(profileLedgerOf(home), 'utf8'), before);
});

test('undo without --yes and without a terminal exits 3 and changes nothing; answering n cancels', () => {
  const { home, run, log } = setup();
  run(['apply', '--yes', '--profile', profileFile({ ...SMALL, settings: { model: 'opus' } })], { FAKE_CLAUDE_MARKETS: MARKETS });
  fs.rmSync(log);
  const r = run(['undo']);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /--yes/);
  const tty = path.join(tmp('wbprof-tty-'), 'tty');
  put(tty, 'n\n');
  const n = run(['undo'], { WORKBENCH_TTY: tty });
  assert.equal(n.status, 0, n.stderr);
  assert.match(n.stdout, /Nothing was changed/);
  assert.deepEqual(readLog(log), []);
  assert.equal(JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).model, 'opus');
});

test('undo leaves an entry /workbench:setup recorded for a step name the profile also used (R4)', async () => {
  const { home, run } = setup();
  const settings = settingsOf(home);
  // recorded by /workbench:setup: no profile record
  await recordAndWriteJson(home, { step: 'deny-rules', file: settings, pointer: '/permissions/deny', value: ['Bash(rm -rf *)'], mode: 'append-unique' });
  // the profile then applies a workbench step with the same name that also touches an already-set value (a no-op) and a new pointer
  const steps = {
    'deny-rules': {
      plan: () => ({
        step: 'deny-rules',
        writes: [
          { kind: 'json', file: settings, pointer: '/permissions/deny', value: ['Bash(rm -rf *)'], mode: 'append-unique' },
          { kind: 'json', file: settings, pointer: '/permissions/ask', value: ['Bash(git push *)'], mode: 'append-unique' },
        ],
        commands: [],
        notes: [],
      }),
    },
  };
  const item = { section: 'workbench', id: 'workbench:deny-rules', action: 'add', ops: [{ kind: 'step', step: 'deny-rules' }] };
  const res = await applyPlan({ items: [item], updateChecks: [] }, { home, env: { ...process.env, WORKBENCH_CLAUDE_BIN: FAKE }, steps, runNode: () => ({ status: 0 }) });
  assert.deepEqual(res.failed, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')).permissions, { deny: ['Bash(rm -rf *)'], ask: ['Bash(git push *)'] });

  const r = run(['undo', '--yes']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')).permissions, { deny: ['Bash(rm -rf *)'] });
  const sl = JSON.parse(fs.readFileSync(setupLedgerOf(home), 'utf8'));
  assert.deepEqual(sl.entries.map((e) => [e.step, e.pointer]), [['deny-rules', '/permissions/deny']]);
  assert.deepEqual((await loadProfileLedger(home)).workbenchSteps, []);
});

// ---- undo and /workbench:setup on the same machine (the setup ledger is shared) ----

const SETUP_ENV = { ...process.env, WORKBENCH_CLAUDE_BIN: FAKE };
const planCtx = (home) => ({ home, profileRoot: home, env: {}, nodeManager: null, nodeDefaultMajor: null, pathEnv: '' });
/** What /workbench:setup does for a step: each write through the setup ledger under the step's name, no origin. */
async function setupStep(home, mod) {
  for (const w of mod.plan({ home }).writes) {
    if (w.kind === 'file') await recordAndWriteFile(home, { step: mod.plan({ home }).step, file: w.file, content: w.value, executable: !!w.executable });
    else await recordAndWriteJson(home, { step: mod.plan({ home }).step, file: w.file, pointer: w.pointer, value: w.value, mode: w.mode });
  }
}
const applyProfile = async (home, profile) => {
  const res = await applyPlan(planProfile(profile, readState(home), planCtx(home)), { home, env: SETUP_ENV, runNode: () => ({ status: 0 }) });
  assert.deepEqual(res.failed, []);
  return res;
};
const denyOf = (home) => JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).permissions?.deny;

test('I1 A: setup added the deny rules, the owner removed two, the profile put them back: undo removes only those two', async () => {
  const { home, run } = setup();
  put(settingsOf(home), { permissions: { deny: ['Mine(x)'] } });
  await setupStep(home, denyRules);
  const all = denyOf(home);
  const removed = all.filter((r) => r !== 'Mine(x)').slice(0, 2);
  put(settingsOf(home), { permissions: { deny: all.filter((r) => !removed.includes(r)) } });
  await applyProfile(home, { version: 1, workbench: ['deny-rules'] });
  assert.deepEqual(denyOf(home).slice().sort(), all.slice().sort());

  const dry = run(['undo', '--dry-run', '--json']);
  assert.equal(JSON.parse(dry.stdout).changes.length, 1);
  const r = run(['undo', '--yes']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(denyOf(home), all.filter((x) => !removed.includes(x)));
  const sl = JSON.parse(fs.readFileSync(setupLedgerOf(home), 'utf8'));
  assert.deepEqual(sl.entries.map((e) => [e.step, e.origin]), [['deny-rules', undefined]]);
  assert.deepEqual((await loadProfileLedger(home)).workbenchSteps, []);
});

test('I1 B: profile applied deny-rules, plain /workbench:undo, then setup added them again: profile undo leaves them', async () => {
  const { home, run } = setup();
  put(settingsOf(home), { model: 'x' });
  await applyProfile(home, { version: 1, workbench: ['deny-rules'] });
  await undoAll(home, { apply: true }); // plain /workbench:undo
  await setupStep(home, denyRules); // /workbench:setup
  const rules = denyOf(home);
  assert.ok(rules.length > 0);
  const r = run(['undo', '--yes']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Nothing to undo\./);
  assert.deepEqual(denyOf(home), rules);
  assert.equal(JSON.parse(fs.readFileSync(setupLedgerOf(home), 'utf8')).entries.length, 1);
});

test('I1 C: setup installed the status line, the script changed, the profile rewrote it: undo puts back the old script only', async () => {
  const { home, run } = setup();
  const hq = tmp('wbprof-hq-');
  put(path.join(hq, 'assets', 'statusline.sh'), '#!/bin/sh\necho v1\n');
  put(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), { plugins: { 'workbench-hq@workbench': [{ scope: 'user', installPath: hq }] } });
  await setupStep(home, statusline);
  const script = path.join(wbDir(home), 'statusline.sh');
  const statusLine = JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).statusLine;
  fs.writeFileSync(path.join(hq, 'assets', 'statusline.sh'), '#!/bin/sh\necho v2\n'); // a workbench-hq update
  await applyProfile(home, { version: 1, workbench: ['statusline'] });
  assert.equal(fs.readFileSync(script, 'utf8'), '#!/bin/sh\necho v2\n');

  const r = run(['undo', '--yes']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(script, 'utf8'), '#!/bin/sh\necho v1\n');
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).statusLine, statusLine);
  const sl = JSON.parse(fs.readFileSync(setupLedgerOf(home), 'utf8'));
  assert.deepEqual(sl.entries.map((e) => [e.kind, e.step, e.origin]), [['file', 'statusline', undefined], ['json', 'statusline', undefined]]);
});

test('after undo a step name stays in workbenchSteps only while a marked entry or a command entry uses it', async () => {
  const { home, run } = setup();
  put(settingsOf(home), { model: 'x' });
  await applyProfile(home, { version: 1, workbench: ['deny-rules'] });
  assert.deepEqual((await loadProfileLedger(home)).workbenchSteps, ['deny-rules']);
  // the owner edits the file so the entry cannot be reverted: the name stays with it
  const s = JSON.parse(fs.readFileSync(settingsOf(home), 'utf8'));
  fs.writeFileSync(settingsOf(home), '{ not json');
  assert.equal(run(['undo', '--yes']).status, 1);
  assert.deepEqual((await loadProfileLedger(home)).workbenchSteps, ['deny-rules']);
  fs.writeFileSync(settingsOf(home), JSON.stringify(s));
  assert.equal(run(['undo', '--yes']).status, 0);
  assert.deepEqual((await loadProfileLedger(home)).workbenchSteps, []);
});

test('a failing inverse is reported and kept, the rest still undoes, exit 1', async () => {
  const { home, run, log } = setup();
  put(settingsOf(home), { model: 'sonnet' });
  run(['apply', '--yes', '--profile', profileFile({ ...SMALL, settings: { model: 'opus' } })], { FAKE_CLAUDE_MARKETS: MARKETS });
  fs.rmSync(log);
  const r = run(['undo', '--yes'], { FAKE_CLAUDE_FAIL: JSON.stringify({ 'plugin uninstall p@r -s user': 1 }) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /failed .*plugin uninstall p@r -s user: fake claude: failing/);
  assert.ok(r.stdout.includes(NOT_UNDONE));
  assert.deepEqual(readLog(log).map((a) => a.join(' ')), ['plugin uninstall p@r -s user', 'plugin marketplace remove r --scope user']);
  assert.equal(JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).model, 'sonnet');
  const left = (await loadProfileLedger(home)).entries;
  assert.deepEqual(left.map((e) => e.inverse), [['plugin', 'uninstall', 'p@r', '-s', 'user']]);
  // fixing the cause and running again finishes the job
  const again = run(['undo', '--yes']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual((await loadProfileLedger(home)).entries, []);
});

test('undo keeps a setup entry it cannot revert and exits 1', async () => {
  const { home, run } = setup();
  put(settingsOf(home), { model: 'sonnet' });
  run(['apply', '--yes', '--profile', profileFile({ version: 1, settings: { model: 'opus' } })]);
  fs.writeFileSync(settingsOf(home), '{ not json');
  const r = run(['undo', '--yes']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /skipped /);
  assert.equal(JSON.parse(fs.readFileSync(setupLedgerOf(home), 'utf8')).entries.length, 1);
});

test('undo output never shows a secret', async () => {
  const { run, home } = setup();
  const f = profileFile({ version: 1, mcpServers: { s: { command: 'x', env: { K: '${WB_TEST_TOKEN}' } } } });
  const env = { WB_TEST_TOKEN: 'sekrit-value-123' };
  run(['apply', '--yes', '--profile', f], env);
  const d = run(['undo', '--dry-run'], env);
  const r = run(['undo', '--yes'], env);
  for (const x of [d, r]) {
    assert.equal(x.status, 0, x.stderr);
    assert.ok(!x.stdout.includes('sekrit-value-123') && !x.stderr.includes('sekrit-value-123'));
  }
  assert.ok(d.stdout.includes('mcp remove s'));
  assert.deepEqual((await loadProfileLedger(home)).entries, []);
});

test('a corrupt profile ledger makes undo exit 1 with one line', () => {
  const { home, run } = setup();
  put(profileLedgerOf(home), '{nope');
  const r = run(['undo', '--yes']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /corrupt/);
  assert.equal(r.stderr.trim().split('\n').length, 1);
});

test('apply --json without --yes is a usage error: the plan would not be shown before the question (M4)', () => {
  const { run, log } = setup();
  const f = profileFile({ version: 1, settings: { model: 'opus' } });
  const r = run(['apply', '--json', '--profile', f]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--json needs --yes/);
  assert.equal(r.stdout, '');
  assert.equal(run(['apply', '--json', '--dry-run', '--profile', f]).status, 0);
  assert.deepEqual(readLog(log), []);
});

test('the apply report ends with what undo will not reverse (M6)', () => {
  const { run } = setup();
  const r = run(['apply', '--yes', '--profile', profileFile({ version: 1, settings: { model: 'opus' } })]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(NOT_UNDONE));
  const j = run(['apply', '--yes', '--json', '--profile', profileFile({ version: 1, settings: { model: 'haiku' } })]);
  assert.equal(JSON.parse(j.stdout).notUndone, NOT_UNDONE);
});

test('undo removes the skill folders it created, not the skills folder or a folder that was there (M2)', () => {
  const { home, run } = setup();
  const root = tmp('wbprof-skill-');
  put(path.join(root, 'skills', 'my-skill', 'SKILL.md'), '---\nname: my-skill\n---\n');
  put(path.join(root, 'skills', 'my-skill', 'refs', 'a.md'), 'a');
  put(path.join(root, 'skills', 'old', 'SKILL.md'), 'new');
  put(path.join(root, 'profile.json'), { version: 1, skills: ['skills/my-skill', 'skills/old'] });
  const skills = path.join(home, '.claude', 'skills');
  put(path.join(skills, 'old', 'keep.md'), 'mine');
  put(path.join(skills, 'other', 'SKILL.md'), 'other');
  assert.equal(run(['apply', '--yes', '--profile', root]).status, 0);
  const r = run(['undo', '--yes']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(path.join(skills, 'my-skill')), false);
  assert.deepEqual(fs.readdirSync(path.join(skills, 'old')), ['keep.md']);
  assert.deepEqual(fs.readdirSync(skills).sort(), ['old', 'other']);
  assert.match(run(['plan', '--profile', root]).stdout, /add {6}skills:my-skill/);
});
