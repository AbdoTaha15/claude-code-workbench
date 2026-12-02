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
    'workbench-docs --cache-dir "${CLAUDE_PLUGIN_DATA}/docs" sub-agents model-config',
    '--grep',
    '${user_config.model_explore}',
    '${user_config.model_general}',
    '${user_config.model_plan}',
  ]) {
    assert.ok(s.includes(needle), `missing ${needle}`);
  }
});

test('guidance uses the configured models and stays within 1500 characters', () => {
  const env = {
    ...process.env,
    CLAUDE_PLUGIN_OPTION_MODEL_EXPLORE: 'sonnet',
    CLAUDE_PLUGIN_OPTION_MODEL_GENERAL: 'opus',
    CLAUDE_PLUGIN_OPTION_MODEL_PLAN: 'fable',
  };
  const out = spawnSync(process.execPath, [GUIDANCE], { encoding: 'utf8', env }).stdout;
  assert.ok(out.includes('sonnet for search, read, summarise'));
  assert.ok(out.includes('opus for implementation, tests, docs'));
  assert.ok(out.includes('fable for hard debugging'));
  assert.ok(!out.includes('haiku'));
  assert.ok(out.length <= 1500, `length ${out.length}`);
});

test('guidance falls back to haiku/sonnet/opus when options are unset', () => {
  const env = { ...process.env };
  for (const k of ['EXPLORE', 'GENERAL', 'PLAN']) delete env[`CLAUDE_PLUGIN_OPTION_MODEL_${k}`];
  const out = spawnSync(process.execPath, [GUIDANCE], { encoding: 'utf8', env }).stdout;
  assert.ok(out.includes('haiku for search'));
  assert.ok(out.includes('sonnet for implementation'));
  assert.ok(out.includes('opus for hard debugging'));
});

test('the model rule is scoped to built-in agent types; plugin and custom agents keep their own model', () => {
  const out = run().stdout;
  assert.match(out, /built-in/);
  assert.match(out, /general-purpose, Explore, Plan/);
  assert.match(out, /plugin and custom agents/i);
  assert.doesNotMatch(out, /on every Agent call/);
  const s = fs.readFileSync(SKILL, 'utf8');
  assert.doesNotMatch(s, /on every Agent call/);
  assert.doesNotMatch(s, /Do not leave `model` out/);
  assert.match(s, /plugin and custom agents/i);
  assert.match(s, /unless the user asks/);
});

test('the delegate skill never asks for whole docs pages to be printed', () => {
  const s = fs.readFileSync(SKILL, 'utf8');
  assert.match(s, /Grep/);
  assert.match(s, /8,000/);
});
