import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runClaude, quoteForCmd } from '../lib/profile/claude.mjs';
import { recordCommand, recordStep, recordStepEntry, removeStepEntries, loadProfileLedger, removeEntry } from '../lib/profile/profile-ledger.mjs';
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
  assert.deepEqual(await loadProfileLedger(h), { version: 1, entries: [], workbenchSteps: [], stepEntries: [] });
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

test('recordStepEntry is unique by kind, step, file and pointer; file entries store a null pointer', async () => {
  const h = tmp();
  const a = { kind: 'json', step: 'deny-rules', file: '/f/settings.json', pointer: '/permissions/deny' };
  await recordStepEntry(h, a);
  await recordStepEntry(h, a);
  await recordStepEntry(h, { ...a, pointer: '/permissions/ask' });
  await recordStepEntry(h, { kind: 'file', step: 'statusline', file: '/f/statusline.sh', pointer: undefined });
  assert.deepEqual((await loadProfileLedger(h)).stepEntries, [a, { ...a, pointer: '/permissions/ask' }, { kind: 'file', step: 'statusline', file: '/f/statusline.sh', pointer: null }]);
});

test('removeStepEntries forgets identities and the step names nothing uses any more', async () => {
  const h = tmp();
  const a = { kind: 'json', step: 'deny-rules', file: '/f/s.json', pointer: '/p' };
  const b = { kind: 'file', step: 'statusline', file: '/f/sl.sh', pointer: null };
  await recordStep(h, 'deny-rules');
  await recordStep(h, 'statusline');
  await recordStepEntry(h, a);
  await recordStepEntry(h, b);
  await removeStepEntries(h, [a]);
  const l = await loadProfileLedger(h);
  assert.deepEqual(l.stepEntries, [b]);
  assert.deepEqual(l.workbenchSteps, ['statusline']);
});

test('a ledger with a bad stepEntries is corrupt', async () => {
  const h = tmp();
  fs.mkdirSync(workbenchDir(h), { recursive: true });
  fs.writeFileSync(ledgerFile(h), JSON.stringify({ version: 1, entries: [], stepEntries: [{ kind: 'json' }] }));
  await assert.rejects(loadProfileLedger(h), LedgerError);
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
