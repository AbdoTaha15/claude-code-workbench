import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentOs, validateProfile, mergeForOs, loadProfile, ProfileError } from '../lib/profile/schema.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('accepts the documented keys', () =>
  assert.deepEqual(
    validateProfile({
      version: 1,
      node: { version: 'lts' },
      marketplaces: ['https://github.com/o/r.git'],
      plugins: ['p@m'],
      mcpServers: { s: { command: 'x' } },
      connectors: ['c'],
      skills: ['skills/a'],
      settings: { model: 'opus' },
      workbench: ['statusline'],
      os: { windows: { plugins: ['q@m'] } },
    }),
    [],
  ));
test('rejects an unknown key with its path', () => assert.match(validateProfile({ version: 1, plugin: [] })[0], /^plugin: unknown key/));
test('rejects a project-level step', () => assert.match(validateProfile({ version: 1, workbench: ['lsp'] })[0], /^workbench\[0\]: .*per project/));
test('rejects a non-https marketplace', () => assert.match(validateProfile({ version: 1, marketplaces: ['ssh://github.com/o/r.git'] })[0], /^marketplaces\[0\]: .*https/));
test('rejects node versions below 20', () => assert.match(validateProfile({ version: 1, node: { version: '18' } })[0], /^node\.version/));
test('accepts node 22 as a number', () => assert.deepEqual(validateProfile({ version: 1, node: { version: 22 } }), []));
test('rejects a skill path outside the profile', () => assert.match(validateProfile({ version: 1, skills: ['../x'] })[0], /^skills\[0\]/));
test('rejects an absolute skill path', () => assert.match(validateProfile({ version: 1, skills: ['/etc/x'] })[0], /^skills\[0\]/));
test('rejects a plugin id without @', () => assert.match(validateProfile({ version: 1, plugins: ['p'] })[0], /^plugins\[0\]/));
test('rejects an unknown os key', () => assert.match(validateProfile({ version: 1, os: { beos: {} } })[0], /^os\.beos/));
test('reports nested os errors with the full path', () =>
  assert.match(validateProfile({ version: 1, os: { windows: { plugins: ['a@m', 'b'] } } })[0], /^os\.windows\.plugins\[1\]/));
test('rejects a missing or wrong version', () => {
  assert.match(validateProfile({})[0], /^version/);
  assert.match(validateProfile({ version: 2 })[0], /^version/);
});
test('non-object input is a root error', () => {
  assert.match(validateProfile([])[0], /^\(root\)/);
  assert.match(validateProfile(null)[0], /^\(root\)/);
});
test('returns every error found', () => assert.equal(validateProfile({ version: 1, plugins: ['a', 'b'], skills: ['../x'] }).length, 3));
test('rejects wrong types', () => {
  assert.match(validateProfile({ version: 1, plugins: 'a@m' })[0], /^plugins/);
  assert.match(validateProfile({ version: 1, settings: [] })[0], /^settings/);
  assert.match(validateProfile({ version: 1, mcpServers: { s: 'x' } })[0], /^mcpServers\.s/);
  assert.match(validateProfile({ version: 1, connectors: [''] })[0], /^connectors\[0\]/);
  assert.match(validateProfile({ version: 1, node: { version: 'lts', x: 1 } })[0], /^node\.x/);
});

test('merges the os section', () =>
  assert.deepEqual(
    mergeForOs(
      { version: 1, plugins: ['a@m'], settings: { x: 1, y: { z: 1 } }, os: { windows: { plugins: ['b@m'], settings: { y: { w: 2 } } } } },
      'windows',
    ),
    { version: 1, plugins: ['a@m', 'b@m'], settings: { x: 1, y: { z: 1, w: 2 } } },
  ));
test('merge skips duplicates, replaces scalars and ignores other os sections', () =>
  assert.deepEqual(
    mergeForOs(
      { version: 1, plugins: ['a@m'], settings: { x: 1 }, os: { windows: { plugins: ['a@m'], settings: { x: 2 } }, linux: { plugins: ['l@m'] } } },
      'windows',
    ),
    { version: 1, plugins: ['a@m'], settings: { x: 2 } },
  ));
test('merge does not mutate its input', () => {
  const p = { version: 1, plugins: ['a@m'], os: { linux: { plugins: ['b@m'] } } };
  const copy = structuredClone(p);
  mergeForOs(p, 'linux');
  assert.deepEqual(p, copy);
});

test('WSL counts as linux', () => assert.equal(currentOs('linux', { WSL_DISTRO_NAME: 'Ubuntu' }, '6.1-microsoft-standard-WSL2'), 'linux'));
test('darwin is macos', () => assert.equal(currentOs('darwin', {}, ''), 'macos'));
test('win32 is windows', () => assert.equal(currentOs('win32', {}, ''), 'windows'));
test('an unsupported platform throws', () => assert.throws(() => currentOs('freebsd', {}, ''), /freebsd/));

test('loadProfile reads a folder and reports bad JSON with the file name', () => {
  const dir = tmp('wbprof-');
  fs.writeFileSync(path.join(dir, 'profile.json'), '{ nope');
  assert.throws(() => loadProfile(dir), (e) => e instanceof ProfileError && e.message.includes('profile.json'));
  fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify({ version: 1, plugins: ['p@m'] }));
  assert.deepEqual(loadProfile(dir), { profile: { version: 1, plugins: ['p@m'] }, root: dir });
});
test('loadProfile reads a .json file and roots at its folder', () => {
  const dir = tmp('wbprof-');
  const f = path.join(dir, 'mine.json');
  fs.writeFileSync(f, JSON.stringify({ version: 1 }));
  assert.equal(loadProfile(f).root, dir);
});
test('loadProfile throws ProfileError listing validation errors, and for a missing file', () => {
  const dir = tmp('wbprof-');
  fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify({ version: 1, plugins: ['p'] }));
  assert.throws(() => loadProfile(dir), (e) => e instanceof ProfileError && /plugins\[0\]/.test(e.message));
  assert.throws(() => loadProfile(path.join(dir, 'gone')), ProfileError);
});

test('rejects a skill path naming the profile folder itself (M14)', () => {
  for (const bad of ['.', './', 'skills/..', '.\\', 'a/../.']) assert.ok(validateProfile({ version: 1, skills: [bad] }).length > 0, bad);
  assert.deepEqual(validateProfile({ version: 1, skills: ['./skills/a'] }), []);
});

test('rejects plugin ids and MCP server names that are empty or start with "-" (M14)', () => {
  assert.match(validateProfile({ version: 1, plugins: ['-x@m'] })[0], /^plugins\[0\]: /);
  assert.match(validateProfile({ version: 1, mcpServers: { '-s': { command: 'x' } } })[0], /^mcpServers\.-s: /);
  assert.match(validateProfile({ version: 1, mcpServers: { '': { command: 'x' } } })[0], /^mcpServers\.: /);
  assert.match(validateProfile({ version: 1, os: { linux: { mcpServers: { '--x': {} } } } })[0], /^os\.linux\.mcpServers\.--x: /);
});
