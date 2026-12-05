import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { marketplaceKey, readState } from '../lib/profile/state.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (home, rel, content) => {
  const f = path.join(home, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content));
};

test('github https URL and github source are the same marketplace', () => {
  assert.equal(marketplaceKey('https://github.com/O/R.git'), 'github:o/r');
  assert.equal(marketplaceKey({ source: 'github', repo: 'O/R' }), 'github:o/r');
  assert.equal(marketplaceKey({ source: 'url', url: 'https://github.com/o/r' }), 'github:o/r');
  assert.equal(marketplaceKey({ source: 'git', url: 'https://github.com/o/r.git' }), 'github:o/r');
});
test('other URLs are lowercased without .git or trailing slash', () =>
  assert.equal(marketplaceKey('https://Example.com/X/Y.git/'), 'url:https://example.com/x/y'));
test('reads marketplaces with their keys', () => {
  const home = tmp('h-');
  put(home, '.claude/plugins/known_marketplaces.json', {
    m: { source: { source: 'github', repo: 'O/R' }, installLocation: 'x' },
    n: { source: { source: 'url', url: 'https://example.com/a.git' } },
  });
  assert.deepEqual(readState(home).marketplaces, [
    { name: 'm', key: 'github:o/r', source: { source: 'github', repo: 'O/R' } },
    { name: 'n', key: 'url:https://example.com/a', source: { source: 'url', url: 'https://example.com/a.git' } },
  ]);
});
test('reads only user-scope plugins', () => {
  const home = tmp('h-');
  put(home, '.claude/plugins/installed_plugins.json', {
    version: 2,
    plugins: {
      'a@m': [{ scope: 'project' }, { scope: 'user' }],
      'b@m': [{ scope: 'project' }],
      'c@m': { scope: 'local' },
      'd@m': { scope: 'user' },
    },
  });
  assert.deepEqual(readState(home).plugins, ['a@m', 'd@m']);
});
test('reads user MCP servers from ~/.claude.json', () => {
  const home = tmp('h-');
  put(home, '.claude.json', { mcpServers: { s: { command: 'x' } }, projects: { '/p': { mcpServers: { t: {} } } } });
  assert.deepEqual(Object.keys(readState(home).mcpServers), ['s']);
});
test('reads settings and skill folders only', () => {
  const home = tmp('h-');
  put(home, '.claude/settings.json', { model: 'opus' });
  put(home, '.claude/skills/a/SKILL.md', 'x');
  put(home, '.claude/skills/.hidden/SKILL.md', 'x');
  put(home, '.claude/skills/file.md', 'x');
  const s = readState(home);
  assert.deepEqual(s.settings, { model: 'opus' });
  assert.deepEqual(s.skills, ['a']);
});
test('an empty home gives empty state', () =>
  assert.deepEqual(readState(tmp('h-')), { marketplaces: [], plugins: [], mcpServers: {}, settings: {}, skills: [] }));
test('a corrupt known_marketplaces.json gives no marketplaces, no throw', () => {
  const home = tmp('h-');
  put(home, '.claude/plugins/known_marketplaces.json', '{not json');
  assert.deepEqual(readState(home).marketplaces, []);
});
test('values of the wrong type count as empty', () => {
  const home = tmp('h-');
  put(home, '.claude/plugins/known_marketplaces.json', [1]);
  put(home, '.claude/plugins/installed_plugins.json', { plugins: [] });
  put(home, '.claude.json', { mcpServers: [] });
  put(home, '.claude/settings.json', [1]);
  assert.deepEqual(readState(home), { marketplaces: [], plugins: [], mcpServers: {}, settings: {}, skills: [] });
});
