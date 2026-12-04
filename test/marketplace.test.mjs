import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const m = readJson('.claude-plugin/marketplace.json');

test('marketplace name is workbench and allows claude-plugins-official', () => {
  assert.equal(m.name, 'workbench');
  assert.deepEqual(m.allowCrossMarketplaceDependenciesOn, ['claude-plugins-official']);
});

test('lists the five local plugins by relative path', () => {
  for (const n of ['workbench-suite', 'workbench', 'workbench-hq', 'workbench-memory', 'workbench-intel']) {
    const e = m.plugins.find((p) => p.name === n);
    assert.ok(e, `missing ${n}`);
    assert.equal(e.source, `./plugins/${n}`);
  }
});

test('lists karpathy skills from an https git url, so installs need no GitHub SSH key', () => {
  const e = m.plugins.find((p) => p.name === 'andrej-karpathy-skills');
  assert.ok(e);
  assert.equal(e.source.source, 'url');
  assert.equal(e.source.url, 'https://github.com/forrestchang/andrej-karpathy-skills.git');
  assert.match(e.source.sha, /^[0-9a-f]{40}$/, 'pinned to a full commit SHA');
});

test('bundle depends on core, hq, memory, karpathy and superpowers, not intel', () => {
  const b = readJson('plugins/workbench-suite/.claude-plugin/plugin.json');
  assert.deepEqual(
    [...b.dependencies].sort(),
    ['workbench', 'workbench-hq', 'workbench-memory', 'andrej-karpathy-skills', 'superpowers@claude-plugins-official'].sort(),
  );
});

test('every plugin declares engines >=2.1.334 and an allowed name', () => {
  const dirs = readdirSync(join(root, 'plugins')).filter((d) => existsSync(join(root, 'plugins', d, '.claude-plugin/plugin.json')));
  assert.ok(dirs.length >= 5);
  for (const d of dirs) {
    const p = readJson(`plugins/${d}/.claude-plugin/plugin.json`);
    assert.equal(p.engines['claude-code'], '>=2.1.334');
    assert.doesNotMatch(p.name, /^(claude-|anthropic-|cc-plugin-)/);
  }
});
