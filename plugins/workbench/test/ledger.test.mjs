import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { workbenchDir, recordAndWriteJson, recordAndWriteFile, undoAll, loadLedger, LedgerError } from '../lib/ledger.mjs';

const BIN = fileURLToPath(new URL('../bin/workbench-undo', import.meta.url));
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wbledger-'));
const settingsPath = (h) => path.join(h, '.claude', 'settings.json');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
function seed(h, obj, text) {
  const f = settingsPath(h);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text ?? JSON.stringify(obj, null, 2) + '\n');
  return f;
}
const STATUS = { type: 'command', command: 'echo mine' };
const RULES = ['Read(**/.env)', 'Read(**/secrets/**)'];
const original = () => ({
  model: 'x',
  statusLine: STATUS,
  permissions: { allow: ['Bash(ls)'], deny: ['Read(**/secret)'] },
  env: { A: '1' },
});

test('set writes a key and keeps the rest', async () => {
  const h = home();
  const f = seed(h, original());
  const newStatus = { type: 'command', command: 'wb' };
  await recordAndWriteJson(h, { step: 'statusline', file: f, pointer: '/statusLine', value: newStatus, mode: 'set' });
  const after = readJson(f);
  assert.deepEqual(after.statusLine, newStatus);
  const { statusLine: _a, ...restAfter } = after;
  const { statusLine: _b, ...restBefore } = original();
  assert.deepEqual(restAfter, restBefore);
});

test('append-unique adds deny rules once', async () => {
  const h = home();
  const f = seed(h, original());
  for (let i = 0; i < 2; i++) {
    await recordAndWriteJson(h, { step: 'deny', file: f, pointer: '/permissions/deny', value: RULES, mode: 'append-unique' });
  }
  assert.deepEqual(readJson(f).permissions.deny, ['Read(**/secret)', ...RULES]);
  assert.deepEqual(readJson(f).permissions.allow, ['Bash(ls)']);
});

test('undo restores the original file (existing statusLine and deny list)', async () => {
  const h = home();
  const f = seed(h, original());
  const before = fs.readFileSync(f, 'utf8');
  await recordAndWriteJson(h, { step: 's', file: f, pointer: '/statusLine', value: { type: 'command', command: 'wb' }, mode: 'set' });
  await recordAndWriteJson(h, { step: 'd', file: f, pointer: '/permissions/deny', value: RULES, mode: 'append-unique' });
  await recordAndWriteJson(h, { step: 'n', file: f, pointer: '/a/b/c', value: 1, mode: 'set' });
  assert.ok(fs.existsSync(workbenchDir(h)));
  const r = await undoAll(h, { apply: true });
  assert.equal(r.reverted.length, 3);
  assert.deepEqual(readJson(f), original());
  assert.equal(fs.readFileSync(f, 'utf8'), before);
  assert.equal(fs.existsSync(workbenchDir(h)), false);
});

test('undo of a file that did not exist deletes it', async () => {
  const h = home();
  const f = settingsPath(h);
  await recordAndWriteJson(h, { step: 's', file: f, pointer: '/statusLine', value: STATUS, mode: 'set' });
  await recordAndWriteJson(h, { step: 'd', file: f, pointer: '/permissions/deny', value: RULES, mode: 'append-unique' });
  assert.ok(fs.existsSync(f));
  const g = path.join(h, 'created.txt');
  await recordAndWriteFile(h, { step: 'f', file: g, content: 'hi\n' });
  await undoAll(h, { apply: true });
  assert.equal(fs.existsSync(f), false);
  assert.equal(fs.existsSync(g), false);
  assert.equal(fs.existsSync(workbenchDir(h)), false);
});

test('undo without --apply changes nothing and prints the plan as JSON', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 'd', file: f, pointer: '/permissions/deny', value: RULES, mode: 'append-unique' });
  const g = path.join(h, 'x.sh');
  await recordAndWriteFile(h, { step: 'f', file: g, content: '#!/bin/sh\n', executable: true });
  const snap = [fs.readFileSync(f, 'utf8'), fs.readFileSync(g, 'utf8'), fs.readFileSync(path.join(workbenchDir(h), 'ledger.json'), 'utf8')];
  const run = spawnSync(process.execPath, [BIN], { env: { ...process.env, WORKBENCH_HOME: h }, encoding: 'utf8' });
  assert.equal(run.status, 0);
  const plan = JSON.parse(run.stdout);
  assert.equal(plan.apply, false);
  assert.equal(plan.plan.length, 2);
  assert.equal(plan.plan[0].step, 'f'); // reverse order
  assert.deepEqual(snap, [fs.readFileSync(f, 'utf8'), fs.readFileSync(g, 'utf8'), fs.readFileSync(path.join(workbenchDir(h), 'ledger.json'), 'utf8')]);
  const r = await undoAll(h, { apply: false });
  assert.deepEqual(r.reverted, []);
  assert.equal(r.plan.length, 2);

  const run2 = spawnSync(process.execPath, [BIN, '--apply'], { env: { ...process.env, WORKBENCH_HOME: h }, encoding: 'utf8' });
  assert.equal(run2.status, 0);
  assert.equal(JSON.parse(run2.stdout).reverted.length, 2);
  assert.deepEqual(readJson(f), original());
  assert.equal(fs.existsSync(g), false);
});

test('refuses a target that is not valid JSON and leaves the ledger untouched', async () => {
  const h = home();
  const f = seed(h, null, '{ "model": // comment\n}');
  await assert.rejects(recordAndWriteJson(h, { step: 's', file: f, pointer: '/a', value: 1, mode: 'set' }));
  assert.equal(fs.readFileSync(f, 'utf8'), '{ "model": // comment\n}');
  assert.equal(fs.existsSync(workbenchDir(h)), false);
  // a pre-existing ledger is not touched either
  const h2 = home();
  await recordAndWriteJson(h2, { step: 'ok', file: settingsPath(h2), pointer: '/a', value: 1, mode: 'set' });
  const ledgerFile = path.join(workbenchDir(h2), 'ledger.json');
  const lbefore = fs.readFileSync(ledgerFile, 'utf8');
  fs.writeFileSync(settingsPath(h2), 'nope');
  await assert.rejects(recordAndWriteJson(h2, { step: 'bad', file: settingsPath(h2), pointer: '/a', value: 2, mode: 'set' }));
  assert.equal(fs.readFileSync(ledgerFile, 'utf8'), lbefore);
});

test('undo keeps later unrelated user edits and removes only the values it added', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 's', file: f, pointer: '/statusLine', value: { type: 'command', command: 'wb' }, mode: 'set' });
  await recordAndWriteJson(h, { step: 'd', file: f, pointer: '/permissions/deny', value: RULES, mode: 'append-unique' });
  const cur = readJson(f);
  cur.model = 'changed-by-user';
  cur.permissions.deny.push('Read(**/mine)');
  cur.newKey = true;
  fs.writeFileSync(f, JSON.stringify(cur, null, 2));
  await undoAll(h, { apply: true });
  const after = readJson(f);
  assert.deepEqual(after.statusLine, STATUS);
  assert.equal(after.model, 'changed-by-user');
  assert.equal(after.newKey, true);
  assert.deepEqual(after.permissions.deny, ['Read(**/secret)', 'Read(**/mine)']);
});

test('append-unique creating the array: undo removes it, but not when the user kept other entries', async () => {
  const h = home();
  const f = seed(h, { model: 'x' });
  await recordAndWriteJson(h, { step: 'd', file: f, pointer: '/permissions/deny', value: RULES, mode: 'append-unique' });
  await undoAll(h, { apply: true });
  assert.deepEqual(readJson(f), { model: 'x' });

  const h2 = home();
  const f2 = seed(h2, { model: 'x' });
  await recordAndWriteJson(h2, { step: 'd', file: f2, pointer: '/permissions/deny', value: RULES, mode: 'append-unique' });
  const cur = readJson(f2);
  cur.permissions.deny.push('Read(**/mine)');
  fs.writeFileSync(f2, JSON.stringify(cur));
  await undoAll(h2, { apply: true });
  assert.deepEqual(readJson(f2), { model: 'x', permissions: { deny: ['Read(**/mine)'] } });
});

test('keeps 4-space indentation, tabs and a missing trailing newline', async () => {
  const h = home();
  const f = seed(h, null, JSON.stringify({ model: 'x' }, null, 4));
  await recordAndWriteJson(h, { step: 's', file: f, pointer: '/a', value: { b: 1 }, mode: 'set' });
  assert.equal(fs.readFileSync(f, 'utf8'), '{\n    "model": "x",\n    "a": {\n        "b": 1\n    }\n}');
  const h2 = home();
  const f2 = seed(h2, null, '{\n\t"model": "x"\n}\n');
  await recordAndWriteJson(h2, { step: 's', file: f2, pointer: '/a', value: 1, mode: 'set' });
  assert.equal(fs.readFileSync(f2, 'utf8'), '{\n\t"model": "x",\n\t"a": 1\n}\n');
});

test('pointer escapes (~0, ~1) and a repeated set of one key undoes in reverse order', async () => {
  const h = home();
  const f = seed(h, { env: { 'a/b': 1 }, 'x~y': 1 });
  await recordAndWriteJson(h, { step: '1', file: f, pointer: '/env/a~1b', value: 2, mode: 'set' });
  await recordAndWriteJson(h, { step: '2', file: f, pointer: '/env/a~1b', value: 3, mode: 'set' });
  await recordAndWriteJson(h, { step: '3', file: f, pointer: '/x~0y', value: 9, mode: 'set' });
  assert.deepEqual(readJson(f), { env: { 'a/b': 3 }, 'x~y': 9 });
  await undoAll(h, { apply: true });
  assert.deepEqual(readJson(f), { env: { 'a/b': 1 }, 'x~y': 1 });
});

test('recordAndWriteFile restores previous content and mode, and creates parent folders', async () => {
  const h = home();
  const g = path.join(h, 'bin', 'tool.sh');
  fs.mkdirSync(path.dirname(g), { recursive: true });
  fs.writeFileSync(g, 'old\n', { mode: 0o600 });
  const n = path.join(h, 'deep', 'er', 'new.sh');
  await recordAndWriteFile(h, { step: 'a', file: g, content: 'new\n', executable: true });
  await recordAndWriteFile(h, { step: 'b', file: n, content: 'x', executable: true });
  assert.equal(fs.readFileSync(g, 'utf8'), 'new\n');
  assert.ok(fs.statSync(g).mode & 0o100);
  assert.ok(fs.statSync(n).mode & 0o100);
  await undoAll(h, { apply: true });
  assert.equal(fs.readFileSync(g, 'utf8'), 'old\n');
  assert.equal(fs.statSync(g).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(n), false);
});

test('a failed target write after the entry was recorded is still undoable', { skip: process.getuid?.() === 0 }, async () => {
  const h = home();
  const dir = path.join(h, 'ro');
  fs.mkdirSync(dir);
  const f = path.join(dir, 'settings.json');
  fs.chmodSync(dir, 0o555);
  try {
    await assert.rejects(recordAndWriteJson(h, { step: 's', file: f, pointer: '/a', value: 1, mode: 'set' }));
  } finally {
    fs.chmodSync(dir, 0o755);
  }
  const ledger = readJson(path.join(workbenchDir(h), 'ledger.json'));
  assert.equal(ledger.entries.length, 1);
  assert.equal(fs.readdirSync(dir).length, 0); // no temp file left behind
  const r = await undoAll(h, { apply: true });
  assert.equal(r.reverted.length, 1);
  assert.equal(fs.existsSync(f), false);
  assert.equal(fs.existsSync(workbenchDir(h)), false);
});

test('a corrupt ledger reverts nothing; the CLI exits 0 with a stderr message', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 's', file: f, pointer: '/statusLine', value: { type: 'command', command: 'wb' }, mode: 'set' });
  const afterSetup = fs.readFileSync(f, 'utf8');
  const lf = path.join(workbenchDir(h), 'ledger.json');
  fs.writeFileSync(lf, '{"version":1,"entries":[{"kind":"json"');
  await assert.rejects(undoAll(h, { apply: true }));
  const run = spawnSync(process.execPath, [BIN, '--apply'], { env: { ...process.env, WORKBENCH_HOME: h }, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.match(run.stderr, /ledger/i);
  assert.equal(run.stdout, '');
  assert.equal(fs.readFileSync(f, 'utf8'), afterSetup);
  assert.ok(fs.existsSync(lf));
  // structurally invalid entry: also nothing reverted
  fs.writeFileSync(lf, JSON.stringify({ version: 1, entries: [{ kind: 'json', step: 's', file: f, pointer: '/statusLine', mode: 'set', existed: true, previous: STATUS }, { kind: 'bogus' }] }));
  await assert.rejects(undoAll(h, { apply: true }));
  assert.equal(fs.readFileSync(f, 'utf8'), afterSetup);
});

test('undo with no ledger is a quiet no-op', async () => {
  const h = home();
  const r = await undoAll(h, { apply: true });
  assert.deepEqual(r.reverted, []);
  const run = spawnSync(process.execPath, [BIN], { env: { ...process.env, WORKBENCH_HOME: h }, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.deepEqual(JSON.parse(run.stdout).plan, []);
});

test('a target that became invalid JSON is skipped, reported and kept in the ledger', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 's', file: f, pointer: '/statusLine', value: { type: 'command', command: 'wb' }, mode: 'set' });
  const g = path.join(h, 'plain.txt');
  await recordAndWriteFile(h, { step: 'f', file: g, content: 'x' });
  fs.writeFileSync(f, '{ broken');
  const r = await undoAll(h, { apply: true });
  assert.equal(r.reverted.length, 1);
  assert.equal(r.skipped.length, 1);
  assert.equal(fs.readFileSync(f, 'utf8'), '{ broken');
  assert.equal(readJson(path.join(workbenchDir(h), 'ledger.json')).entries.length, 1);
});

test('undo leaves a file the user edited after setup alone and reports it skipped', async () => {
  const h = home();
  const created = path.join(h, 'notes', 'index.md');
  const replaced = path.join(h, 'cfg.txt');
  const untouched = path.join(h, 'plain.txt');
  const gone = path.join(h, 'gone.txt');
  fs.writeFileSync(replaced, 'orig\n');
  await recordAndWriteFile(h, { step: 'scaffold', file: created, content: '# Index\n' });
  await recordAndWriteFile(h, { step: 'replace', file: replaced, content: 'setup\n' });
  await recordAndWriteFile(h, { step: 'plain', file: untouched, content: 'p\n' });
  await recordAndWriteFile(h, { step: 'gone', file: gone, content: 'g\n' });
  fs.appendFileSync(created, 'my notes\n');
  fs.writeFileSync(replaced, 'user edit\n');
  fs.rmSync(gone);
  const r = await undoAll(h, { apply: true });
  assert.equal(fs.readFileSync(created, 'utf8'), '# Index\nmy notes\n');
  assert.equal(fs.readFileSync(replaced, 'utf8'), 'user edit\n');
  assert.equal(fs.existsSync(untouched), false);
  assert.deepEqual(r.reverted.map((e) => e.step).sort(), ['gone', 'plain']);
  assert.deepEqual(r.skipped.map((s) => s.entry.step).sort(), ['replace', 'scaffold']);
  for (const s of r.skipped) assert.match(s.reason, /modified since setup/);
  const ledger = readJson(path.join(workbenchDir(h), 'ledger.json'));
  assert.deepEqual(ledger.entries.map((e) => e.step).sort(), ['replace', 'scaffold']);
  const run = spawnSync(process.execPath, [BIN, '--apply'], { env: { ...process.env, WORKBENCH_HOME: h }, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.match(JSON.parse(run.stdout).skipped[0].reason, /modified since setup/);
  assert.equal(fs.readFileSync(created, 'utf8'), '# Index\nmy notes\n');
});

test('undo still restores a file whose setup write never happened', async () => {
  const h = home();
  const f = path.join(h, 'kept.txt');
  fs.writeFileSync(f, 'orig\n');
  await recordAndWriteFile(h, { step: 'a', file: f, content: 'new\n' });
  fs.writeFileSync(f, 'orig\n'); // as if the write had failed
  const r = await undoAll(h, { apply: true });
  assert.equal(r.reverted.length, 1);
  assert.equal(r.skipped.length, 0);
  assert.equal(fs.readFileSync(f, 'utf8'), 'orig\n');
});

test('a failure after reverts is reported with a warning and a re-run does not replay reverted entries', { skip: process.getuid?.() === 0 }, async () => {
  const h = home();
  const f = path.join(h, 'proj', 'settings.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ model: 'x' }, null, 2) + '\n');
  const g = path.join(h, 'made.txt');
  await recordAndWriteJson(h, { step: 'j', file: f, pointer: '/model', value: 'y', mode: 'set' });
  await recordAndWriteFile(h, { step: 'f', file: g, content: 'hi\n' });
  const claudeDir = path.join(h, '.claude');
  fs.chmodSync(claudeDir, 0o555); // folder removal after the loop will fail
  let r;
  try {
    r = await undoAll(h, { apply: true });
  } finally {
    fs.chmodSync(claudeDir, 0o755);
  }
  assert.equal(r.reverted.length, 2);
  assert.ok(r.warnings.length >= 1);
  assert.equal(fs.existsSync(g), false);
  assert.deepEqual(readJson(f), { model: 'x' });
  const lf = path.join(workbenchDir(h), 'ledger.json');
  if (fs.existsSync(lf)) assert.deepEqual(readJson(lf).entries, []);
  // the user changes the key again; a re-run must not replay the reverted entry
  fs.writeFileSync(f, JSON.stringify({ model: 'mine' }));
  const r2 = await undoAll(h, { apply: true });
  assert.deepEqual(r2.reverted, []);
  assert.deepEqual(readJson(f), { model: 'mine' });
});

test('the CLI prints the result and a warning when cleanup fails after reverts', { skip: process.getuid?.() === 0 }, () => {
  const h = home();
  const g = path.join(h, 'made.txt');
  const run0 = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {recordAndWriteFile} from ${JSON.stringify(new URL('../lib/ledger.mjs', import.meta.url).href)};
     await recordAndWriteFile(process.env.WORKBENCH_HOME,{step:'f',file:${JSON.stringify(g)},content:'x'});`],
  { env: { ...process.env, WORKBENCH_HOME: h }, encoding: 'utf8' });
  assert.equal(run0.status, 0, run0.stderr);
  const claudeDir = path.join(h, '.claude');
  fs.chmodSync(claudeDir, 0o555);
  let run;
  try {
    run = spawnSync(process.execPath, [BIN, '--apply'], { env: { ...process.env, WORKBENCH_HOME: h }, encoding: 'utf8' });
  } finally {
    fs.chmodSync(claudeDir, 0o755);
  }
  assert.equal(run.status, 0);
  const out = JSON.parse(run.stdout);
  assert.equal(out.reverted.length, 1);
  assert.ok(out.warnings.length >= 1);
  assert.doesNotMatch(run.stderr, /nothing reverted/);
  assert.equal(fs.existsSync(g), false);
});

test('undo leaves a set value the user changed after setup and reports "changed since setup"', async () => {
  const h = home();
  const f = seed(h, original());
  const ours = { type: 'command', command: 'wb' };
  await recordAndWriteJson(h, { step: 'statusline', file: f, pointer: '/statusLine', value: ours, mode: 'set' });
  const ledger = readJson(path.join(workbenchDir(h), 'ledger.json'));
  assert.deepEqual(ledger.entries[0].value, ours, 'the written value is recorded');
  const cur = readJson(f);
  cur.statusLine = { type: 'command', command: 'users-own-line' };
  fs.writeFileSync(f, JSON.stringify(cur, null, 2) + '\n');
  const r = await undoAll(h, { apply: true });
  assert.equal(r.reverted.length, 0);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].reason, 'changed since setup');
  assert.deepEqual(readJson(f).statusLine, { type: 'command', command: 'users-own-line' });
});

test('undo treats a set key the user removed after setup as already reverted', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 'statusline', file: f, pointer: '/statusLine', value: { type: 'command', command: 'wb' }, mode: 'set' });
  const cur = readJson(f);
  delete cur.statusLine;
  fs.writeFileSync(f, JSON.stringify(cur, null, 2) + '\n');
  const r = await undoAll(h, { apply: true });
  assert.equal(r.reverted.length, 1);
  assert.equal(r.skipped.length, 0);
  assert.equal('statusLine' in readJson(f), false, 'the previous value is not put back over the user removal');
  assert.equal(fs.existsSync(workbenchDir(h)), false);
});

test('writing a file with the content it already has records nothing', async () => {
  const h = home();
  const g = path.join(workbenchDir(h), 'statusline.sh');
  await recordAndWriteFile(h, { step: 'statusline', file: g, content: '#!/bin/sh\n', executable: true });
  await recordAndWriteFile(h, { step: 'statusline', file: g, content: '#!/bin/sh\n', executable: true });
  assert.equal(readJson(path.join(workbenchDir(h), 'ledger.json')).entries.length, 1);
});

test('undo removes hq-root when it clears the workbench folder, even when it keeps a restored file', async () => {
  const h = home();
  const dir = workbenchDir(h);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'hq-root'), '/somewhere/workbench-hq\n');
  fs.writeFileSync(path.join(dir, 'statusline.sh'), 'old shim\n');
  await recordAndWriteFile(h, { step: 'statusline', file: path.join(dir, 'statusline.sh'), content: 'new shim\n', executable: true });
  const r = await undoAll(h, { apply: true });
  assert.equal(r.skipped.length, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'statusline.sh'), 'utf8'), 'old shim\n');
  assert.equal(fs.existsSync(path.join(dir, 'hq-root')), false);
  assert.equal(fs.existsSync(path.join(dir, 'ledger.json')), false);
});

test('undoAll with "only" reverts just the matching entries and keeps the rest in the ledger', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 'profile:settings', file: f, pointer: '/model', value: 'y', mode: 'set' });
  await recordAndWriteJson(h, { step: 'statusline', file: f, pointer: '/statusLine', value: { type: 'command', command: 'wb' }, mode: 'set' });
  const only = (e) => e.step === 'profile:settings';
  const dry = await undoAll(h, { apply: false, only });
  assert.deepEqual(dry.plan.map((e) => e.step), ['profile:settings']);
  const r = await undoAll(h, { apply: true, only });
  assert.deepEqual(r.reverted.map((e) => e.step), ['profile:settings']);
  assert.equal(readJson(f).model, 'x');
  assert.deepEqual(readJson(f).statusLine, { type: 'command', command: 'wb' });
  const left = readJson(path.join(workbenchDir(h), 'ledger.json')).entries;
  assert.deepEqual(left.map((e) => e.step), ['statusline']);
});

test('plain undo keeps profile-ledger.json and the folder, removing only setup files', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 's', file: f, pointer: '/model', value: 'y', mode: 'set' });
  fs.writeFileSync(path.join(workbenchDir(h), 'hq-root'), '/x\n');
  fs.writeFileSync(path.join(workbenchDir(h), 'profile-ledger.json'), '{"version":1,"entries":[]}\n');
  const r = await undoAll(h, { apply: true });
  assert.equal(r.skipped.length, 0);
  assert.equal(readJson(f).model, 'x');
  assert.equal(fs.existsSync(path.join(workbenchDir(h), 'ledger.json')), false);
  assert.equal(fs.existsSync(path.join(workbenchDir(h), 'hq-root')), false);
  assert.equal(fs.existsSync(path.join(workbenchDir(h), 'profile-ledger.json')), true);
});

test('undoAll with "only" that removes the last entry deletes ledger.json and keeps the folder', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 'profile:settings', file: f, pointer: '/model', value: 'y', mode: 'set' });
  fs.writeFileSync(path.join(workbenchDir(h), 'hq-root'), '/x\n');
  const r = await undoAll(h, { apply: true, only: (e) => e.step === 'profile:settings' });
  assert.equal(r.reverted.length, 1);
  assert.equal(fs.existsSync(path.join(workbenchDir(h), 'ledger.json')), false);
  assert.equal(fs.existsSync(path.join(workbenchDir(h), 'hq-root')), true);
});

test('undoAll with "only" leaves the folder alone when other entries remain', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 'a', file: f, pointer: '/model', value: 'y', mode: 'set' });
  await recordAndWriteJson(h, { step: 'b', file: f, pointer: '/env/A', value: '2', mode: 'set' });
  await undoAll(h, { apply: true, only: (e) => e.step === 'a' });
  assert.equal(fs.existsSync(path.join(workbenchDir(h), 'ledger.json')), true);
});

test('an optional origin is stored on the entry; entries without it look as before; a non-string origin is corrupt', async () => {
  const h = home();
  const f = seed(h, original());
  assert.equal(await recordAndWriteJson(h, { step: 'deny-rules', file: f, pointer: '/permissions/deny', value: RULES, mode: 'append-unique', origin: 'profile' }), true);
  assert.equal(await recordAndWriteJson(h, { step: 'deny-rules', file: f, pointer: '/permissions/deny', value: RULES, mode: 'append-unique', origin: 'profile' }), false);
  const sh = path.join(workbenchDir(h), 'statusline.sh');
  assert.equal(await recordAndWriteFile(h, { step: 'statusline', file: sh, content: 'x\n', origin: 'profile' }), true);
  await recordAndWriteJson(h, { step: 's', file: f, pointer: '/model', value: 'y', mode: 'set' });
  const entries = (await loadLedger(h)).entries;
  assert.deepEqual(entries.map((e) => e.origin), ['profile', 'profile', undefined]);
  assert.equal('origin' in entries[2], false);
  const raw = readJson(path.join(workbenchDir(h), 'ledger.json'));
  raw.entries[0].origin = 3;
  fs.writeFileSync(path.join(workbenchDir(h), 'ledger.json'), JSON.stringify(raw));
  await assert.rejects(loadLedger(h), LedgerError);
});

test('plain workbench-undo (no filter) reverts entries that carry an origin, like any other', async () => {
  const h = home();
  const f = seed(h, original());
  await recordAndWriteJson(h, { step: 'deny-rules', file: f, pointer: '/permissions/deny', value: RULES, mode: 'append-unique', origin: 'profile' });
  await recordAndWriteJson(h, { step: 'statusline', file: f, pointer: '/statusLine', value: { type: 'command', command: 'wb' }, mode: 'set' });
  const sh = path.join(workbenchDir(h), 'statusline.sh');
  await recordAndWriteFile(h, { step: 'statusline', file: sh, content: 'x\n', executable: true, origin: 'profile' });
  const dry = spawnSync(process.execPath, [BIN], { encoding: 'utf8', env: { ...process.env, WORKBENCH_HOME: h } });
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).plan.length, 3);
  const r = spawnSync(process.execPath, [BIN, '--apply'], { encoding: 'utf8', env: { ...process.env, WORKBENCH_HOME: h } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  const out = JSON.parse(r.stdout);
  assert.equal(out.reverted.length, 3);
  assert.deepEqual(out.skipped, []);
  assert.deepEqual(readJson(f), original());
  assert.equal(fs.existsSync(sh), false);
  assert.equal(fs.existsSync(path.join(workbenchDir(h), 'ledger.json')), false);
});
