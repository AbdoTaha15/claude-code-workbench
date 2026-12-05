import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runClaude, quoteForCmd, claudeSpawn, findOnPath } from '../lib/profile/claude.mjs';
import { recordCommand, recordStep, loadProfileLedger, removeEntry } from '../lib/profile/profile-ledger.mjs';
import { LedgerError, workbenchDir } from '../lib/ledger.mjs';

const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wbclaude-'));
const ledgerFile = (h) => path.join(workbenchDir(h), 'profile-ledger.json');

test('runClaude refuses a bare word before spawning', () => {
  const log = path.join(tmp(), 'log');
  assert.throws(() => runClaude(['hello'], { bin: FAKE, env: { ...process.env, FAKE_CLAUDE_LOG: log } }), /refused: not a claude subcommand/);
  assert.equal(fs.existsSync(log), false);
});

test('runClaude refuses empty or non-string args', () => {
  assert.throws(() => runClaude([], { bin: FAKE }), /refused/);
  assert.throws(() => runClaude('plugin', { bin: FAKE }), /refused/);
  assert.throws(() => runClaude(['plugin', 3], { bin: FAKE }), /refused/);
});

test('runClaude runs the fake and logs the args', () => {
  const log = path.join(tmp(), 'log');
  const r = runClaude(['plugin', 'list'], { bin: FAKE, env: { ...process.env, FAKE_CLAUDE_LOG: log } });
  assert.equal(r.ok, true);
  assert.equal(r.status, 0);
  assert.equal(fs.readFileSync(log, 'utf8'), '["plugin","list"]\n');
});

test('runClaude reports a failing status and stderr; markets are printed', () => {
  const env = {
    ...process.env,
    FAKE_CLAUDE_FAIL: JSON.stringify({ 'plugin install x@y': 3 }),
    FAKE_CLAUDE_MARKETS: '[{"name":"m"}]',
  };
  const bad = runClaude(['plugin', 'install', 'x@y'], { bin: FAKE, env });
  assert.deepEqual([bad.ok, bad.status], [false, 3]);
  assert.match(bad.stderr, /failing/);
  const m = runClaude(['plugin', 'marketplace', 'list', '--json'], { bin: FAKE, env });
  assert.equal(m.stdout.trim(), '[{"name":"m"}]');
});

test('runClaude honours WORKBENCH_CLAUDE_BIN and does not use a shell', () => {
  const log = path.join(tmp(), 'log');
  const env = { ...process.env, WORKBENCH_CLAUDE_BIN: FAKE, FAKE_CLAUDE_LOG: log };
  const r = runClaude(['mcp', 'remove', 'a;touch pwned', '-s', 'user'], { env });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(log, 'utf8')), ['mcp', 'remove', 'a;touch pwned', '-s', 'user']);
});

test('runClaude passes input on stdin: mcp add-json reads its JSON from "-"', () => {
  const dir = tmp();
  const log = path.join(dir, 'stdin');
  const json = JSON.stringify({ command: 'x', env: { K: 'v "q" %P%' } });
  const r = runClaude(['mcp', 'add-json', 's', '-', '-s', 'user'], { bin: FAKE, env: { ...process.env, FAKE_CLAUDE_STDIN_LOG: log }, input: json });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(log, 'utf8')), { args: ['mcp', 'add-json', 's', '-', '-s', 'user'], stdin: json });
});

test('Windows lookup goes in PATH order over .com, .exe, .bat, .cmd; only a .cmd or .bat runs through cmd.exe', () => {
  const pa = tmp();
  const pb = tmp();
  fs.writeFileSync(path.join(pa, 'claude.exe'), '');
  fs.writeFileSync(path.join(pb, 'claude.cmd'), '@echo off\n');
  const env = (...dirs) => ({ PATH: dirs.join(path.delimiter) });
  // a leftover npm shim later on PATH must not win over a native claude.exe earlier on PATH
  assert.equal(findOnPath('claude', env(pa, pb)), path.join(pa, 'claude.exe'));
  assert.equal(findOnPath('claude', env(pb, pa)), path.join(pb, 'claude.cmd'));
  assert.equal(findOnPath('claude', env(tmp())), null);
  fs.writeFileSync(path.join(pa, 'claude.com'), '');
  assert.equal(findOnPath('claude', env(pa)), path.join(pa, 'claude.com'));
  assert.equal(findOnPath('claude', { Path: pb }), path.join(pb, 'claude.cmd'));
  assert.equal(findOnPath(path.join(pb, 'claude'), {}), path.join(pb, 'claude.cmd'));
  assert.equal(findOnPath('C:\\x\\fake.mjs', {}), 'C:\\x\\fake.mjs');

  const exe = claudeSpawn(['mcp', 'list'], { bin: 'claude', env: env(pa, pb), platform: 'win32' });
  assert.deepEqual([exe.file, exe.args, exe.opts.windowsVerbatimArguments], [path.join(pa, 'claude.com'), ['mcp', 'list'], undefined]);
  const json = '{"env":{"K":"a \\"b\\" %c%"}}';
  const shim = claudeSpawn(['mcp', 'add-json', 's', '-', '-s', 'user'], { bin: 'claude', env: env(pb, pa), platform: 'win32', input: json });
  assert.equal(shim.file, 'cmd.exe');
  assert.deepEqual(shim.args, ['/d', '/s', '/c', `"${path.join(pb, 'claude.cmd')} mcp add-json s - -s user"`]);
  assert.equal(shim.opts.windowsVerbatimArguments, true);
  assert.equal(shim.opts.input, json);
  assert.equal(shim.opts.shell, false);
  const linux = claudeSpawn(['mcp', 'list'], { bin: 'claude', env: env(pb), platform: 'linux' });
  assert.deepEqual([linux.file, linux.args], ['claude', ['mcp', 'list']]);
  assert.throws(() => claudeSpawn(['hello'], { bin: 'claude', env: env(pb), platform: 'win32' }), /refused: not a claude subcommand/);
  assert.throws(() => claudeSpawn(['mcp', 'remove', '50%'], { bin: 'claude', env: env(pb), platform: 'win32' }), /refused: argument cannot be passed safely/);
});

test('under node --test the real claude is refused: no bin and no WORKBENCH_CLAUDE_BIN throws before spawning', async () => {
  // node's test runner sets NODE_TEST_CONTEXT in each test file's process, and spawned children inherit it
  assert.ok(process.env.NODE_TEST_CONTEXT, 'run this file with node --test');
  const env = { ...process.env };
  delete env.WORKBENCH_CLAUDE_BIN;
  assert.throws(() => runClaude(['update'], { env }), /refusing to run the real claude under node --test; pass the fake/);
  assert.throws(() => claudeSpawn(['--version'], { env }), /refusing to run the real claude/);
  // the same for applyPlan's update checks and every other claude op: the item or check fails, nothing runs
  const { applyPlan } = await import('../lib/profile/apply.mjs');
  const r = await applyPlan({ items: [], updateChecks: [{ args: ['update'] }] }, { home: tmp(), env });
  assert.deepEqual(r.checks.map((c) => [c.ok, /refusing to run the real claude/.test(c.error)]), [[false, true]]);
  // a fake, by either route, still runs
  assert.equal(runClaude(['plugin', 'list'], { bin: FAKE, env }).ok, true);
  assert.equal(runClaude(['plugin', 'list'], { env: { ...env, WORKBENCH_CLAUDE_BIN: FAKE } }).ok, true);
});

test('quoteForCmd quotes spaces and cmd metacharacters', () => {
  assert.equal(quoteForCmd(['plugin', 'list']), 'plugin list');
  assert.equal(quoteForCmd(['mcp', 'add-json', 'n', '{a: b c}']), 'mcp add-json n "{a: b c}"');
  assert.equal(quoteForCmd(['a&b', '']), '"a&b" ""');
});

test('quoteForCmd refuses arguments cmd.exe cannot carry safely', () => {
  for (const bad of ['100%', '%PATH%', 'a"b', 'a\nb', 'a\rb']) {
    assert.throws(() => quoteForCmd(['mcp', bad]), /refused: argument cannot be passed safely through cmd.exe/);
  }
});

test('profile ledger round-trips an entry with mode 0600', async () => {
  const h = tmp();
  assert.deepEqual(await loadProfileLedger(h), { version: 1, entries: [], workbenchSteps: [] });
  const e = { id: 'plugin:a@b', section: 'plugins', step: 'profile:plugins', command: ['plugin', 'install', 'a@b'], inverse: ['plugin', 'uninstall', 'a@b'] };
  await recordCommand(h, e);
  const l = await loadProfileLedger(h);
  assert.equal(l.entries.length, 1);
  assert.deepEqual({ ...l.entries[0], at: undefined }, { ...e, at: undefined });
  assert.ok(!Number.isNaN(Date.parse(l.entries[0].at)));
  if (process.platform !== 'win32') assert.equal(fs.statSync(ledgerFile(h)).mode & 0o777, 0o600);
});

test('recordCommand keeps a null inverse and omits an absent step', async () => {
  const h = tmp();
  await recordCommand(h, { id: 'u', section: 'update', command: ['update'], inverse: null });
  const [e] = (await loadProfileLedger(h)).entries;
  assert.equal(e.inverse, null);
  assert.equal('step' in e, false);
});

test('removeEntry removes one entry and keeps the rest', async () => {
  const h = tmp();
  await recordCommand(h, { id: 'a', section: 's', command: ['plugin', 'list'], inverse: null });
  await recordCommand(h, { id: 'b', section: 's', command: ['plugin', 'list'], inverse: null });
  const { entries } = await loadProfileLedger(h);
  await removeEntry(h, entries[0]);
  assert.deepEqual((await loadProfileLedger(h)).entries.map((x) => x.id), ['b']);
});

test('recordStep appends a step once', async () => {
  const h = tmp();
  await recordStep(h, 'statusline');
  await recordStep(h, 'statusline');
  await recordStep(h, 'deny-rules');
  assert.deepEqual((await loadProfileLedger(h)).workbenchSteps, ['statusline', 'deny-rules']);
  assert.equal(JSON.parse(fs.readFileSync(ledgerFile(h), 'utf8')).version, 1);
});

test('an old stepEntries key is read and ignored, and dropped on the next save', async () => {
  const h = tmp();
  fs.mkdirSync(workbenchDir(h), { recursive: true });
  fs.writeFileSync(ledgerFile(h), JSON.stringify({ version: 1, entries: [], workbenchSteps: ['deny-rules'], stepEntries: [{ kind: 'json' }] }));
  assert.deepEqual(await loadProfileLedger(h), { version: 1, entries: [], workbenchSteps: ['deny-rules'] });
  await recordStep(h, 'statusline');
  assert.equal('stepEntries' in JSON.parse(fs.readFileSync(ledgerFile(h), 'utf8')), false);
});

test('a corrupt profile ledger throws LedgerError', async () => {
  const h = tmp();
  fs.mkdirSync(workbenchDir(h), { recursive: true });
  fs.writeFileSync(ledgerFile(h), '{nope');
  await assert.rejects(loadProfileLedger(h), LedgerError);
  fs.writeFileSync(ledgerFile(h), JSON.stringify({ version: 1, entries: [{ id: 1 }] }));
  await assert.rejects(loadProfileLedger(h), LedgerError);
  await assert.rejects(recordCommand(h, { id: 'x', section: 's', command: ['plugin'], inverse: null }), LedgerError);
});
