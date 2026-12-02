import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const GUIDANCE = fileURLToPath(new URL('../hooks/guidance.mjs', import.meta.url));
const SKILL = fileURLToPath(new URL('../skills/delegate/SKILL.md', import.meta.url));
const run = () => spawnSync(process.execPath, [GUIDANCE], { encoding: 'utf8' });

test('guidance stays within 1500 characters', () => {
  const r = run();
  assert.equal(r.status, 0);
  assert.ok(r.stdout.length > 0);
  assert.ok(r.stdout.length <= 1500, `length ${r.stdout.length}`);
});

test('guidance names model, effort, the delegate skill and metadata.phase', () => {
  const out = run().stdout;
  for (const word of ['model', 'effort', 'delegate', 'metadata.phase']) {
    assert.ok(out.includes(word), `missing ${word}`);
  }
});

test('skill references the docs script and routing options', () => {
  const s = fs.readFileSync(SKILL, 'utf8');
  assert.match(s, /^---\nname: delegate\n/);
  assert.match(s, /^description: \S/m);
  for (const needle of [
    'workbench-docs sub-agents model-config',
    '${user_config.model_explore}',
    '${user_config.model_general}',
    '${user_config.model_plan}',
  ]) {
    assert.ok(s.includes(needle), `missing ${needle}`);
  }
});
