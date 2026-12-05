import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { exportProfile } from '../lib/profile/export.mjs';
import { validateProfile } from '../lib/profile/schema.mjs';
import { recordAndWriteJson } from '../lib/ledger.mjs';

const CLI = fileURLToPath(new URL('../bin/workbench-profile', import.meta.url));
const HOME = path.join(os.tmpdir(), 'wbexp-home-x');
const state = (over = {}) => ({ marketplaces: [], plugins: [], mcpServers: {}, settings: {}, skills: [], ...over });

test('secrets are redacted, other server fields kept', () => {
  const { profile } = exportProfile(
    state({
      mcpServers: {
        gh: { type: 'stdio', command: 'npx', args: ['-y', 'srv'], env: { GITHUB_TOKEN: 'abc' } },
        web: { type: 'http', url: 'https://x.example/mcp', headers: { Authorization: 'Bearer abc', 'X-Api-Key': 'abc' } },
      },
    }),
    { home: HOME },
  );
  assert.deepEqual(profile.mcpServers.gh, { type: 'stdio', command: 'npx', args: ['-y', 'srv'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' } });
  assert.deepEqual(profile.mcpServers.web.headers, { Authorization: '${AUTHORIZATION}', 'X-Api-Key': '${X_API_KEY}' });
  assert.equal(JSON.stringify(profile).includes('abc'), false);
  assert.deepEqual(validateProfile(profile), []);
});

test('an MCP server that mentions the home path is dropped whole', () => {
  const { profile, dropped } = exportProfile(state({ mcpServers: { loc: { command: `${HOME}/bin/srv` }, ok: { command: 'x' } } }), { home: HOME });
  assert.deepEqual(Object.keys(profile.mcpServers), ['ok']);
  assert.deepEqual(dropped, ['mcpServers/loc']);
});

test('denylisted settings keys are absent; deny and ask are kept', () => {
  const { profile } = exportProfile(
    state({
      settings: {
        env: { A: '1' }, apiKeyHelper: 'x', hooks: {}, statusLine: {}, enabledPlugins: {}, extraKnownMarketplaces: {},
        permissions: { allow: ['Bash(ls)'], deny: ['Read(.env)'], ask: ['Bash(rm:*)'] },
        model: 'opus',
      },
    }),
    { home: HOME },
  );
  assert.deepEqual(profile.settings, { permissions: { deny: ['Read(.env)'], ask: ['Bash(rm:*)'] }, model: 'opus' });
});

test('ledger-written pointers are excluded', () => {
  const { profile } = exportProfile(state({ settings: { model: 'opus', theme: 'dark', a: { b: 1, c: 2 } } }), {
    home: HOME,
    ledgerChanges: [{ pointer: '/theme', mode: 'set' }, { pointer: '/a/b', mode: 'set' }],
  });
  assert.deepEqual(profile.settings, { model: 'opus', a: { c: 2 } });
});

test('the smallest enclosing leaf holding the home path is dropped and listed', () => {
  const { profile, dropped } = exportProfile(
    state({ settings: { model: 'opus', nested: { dir: `${HOME}/x`, keep: 1 }, list: ['a', `${HOME}/y`], only: { p: `${HOME}` } } }),
    { home: HOME },
  );
  assert.deepEqual(profile.settings, { model: 'opus', nested: { keep: 1 }, list: ['a'] });
  assert.deepEqual(dropped.sort(), ['/list/1', '/nested/dir', '/only/p']);
});

test('marketplaces, plugins, skills, workbench steps', () => {
  const { profile, notes, dropped } = exportProfile(
    state({
      marketplaces: [
        { name: 'a', key: 'github:o/r', source: { source: 'github', repo: 'Own/Repo' } },
        { name: 'b', key: 'url:https://example.com/m', source: { source: 'url', url: 'https://Example.com/M.git' } },
        { name: 'c', key: 'url:', source: { source: 'directory', path: '/x' } },
      ],
      plugins: ['p@a'],
      skills: ['mine'],
    }),
    { home: HOME, ledgerSteps: ['karpathy', 'lsp', 'intel', 'karpathy', 'memory-scaffold'] },
  );
  assert.deepEqual(profile.marketplaces, ['https://github.com/Own/Repo.git', 'https://Example.com/M.git']);
  assert.deepEqual(dropped, ['marketplaces/c']);
  assert.deepEqual(profile.plugins, ['p@a']);
  assert.deepEqual(profile.skills, ['skills/mine']);
  assert.deepEqual(profile.workbench, ['karpathy', 'intel']);
  assert.ok(notes.some((n) => /copy these skill folders/i.test(n)));
  assert.deepEqual(validateProfile(profile), []);
});

function cli() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wbexp-h-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbexp-o-'));
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, WORKBENCH_HOME: home } });
  return { home, dir, run };
}

test('export --out writes pretty JSON, reports dropped, refuses to overwrite without --force', async () => {
  const { home, dir, run } = cli();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', statusLine: { command: 'x' }, extra: `${home}/z` }));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { gh: { command: 'npx', env: { T: 'abc' } } } }));
  await recordAndWriteJson(home, { step: 'statusline', file: path.join(home, '.claude', 'settings.json'), pointer: '/theme', value: 'dark', mode: 'set' });
  const file = path.join(dir, 'p.json');
  const r = run(['export', '--out', file]);
  assert.equal(r.status, 0, r.stderr);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.endsWith('}\n'));
  const p = JSON.parse(text);
  assert.deepEqual(validateProfile(p), []);
  assert.deepEqual(p.settings, { model: 'opus' });
  assert.deepEqual(p.workbench, ['statusline']);
  assert.equal(text.includes('abc'), false);
  assert.match(r.stdout, /\/extra/);
  const again = run(['export', '--out', file]);
  assert.equal(again.status, 2);
  assert.match(again.stderr, /exists; pass --force to replace it/);
  assert.equal(run(['export', '--out', file, '--force']).status, 0);
});

test('a home path in an object key or MCP server name is dropped and listed', () => {
  const { profile, dropped } = exportProfile(
    state({ settings: { m: { [`${HOME}/p`]: true, ok: 1 }, solo: { [`${HOME}/q`]: true } }, mcpServers: { [`${HOME}/srv`]: { command: 'x' }, ok: { command: 'y' } } }),
    { home: HOME },
  );
  assert.deepEqual(profile.settings, { m: { ok: 1 } });
  assert.deepEqual(Object.keys(profile.mcpServers), ['ok']);
  assert.deepEqual(dropped.sort(), [`/m/${HOME.replace(/\//g, '~1')}~1p`, `/solo/${HOME.replace(/\//g, '~1')}~1q`, `mcpServers/${HOME}/srv`].sort());
});

test('a home path inside an env or header value does not drop the server (it is redacted)', () => {
  const { profile, dropped } = exportProfile(state({ mcpServers: { a: { command: 'x', env: { P: `${HOME}/z` }, headers: { H: `${HOME}` } } } }), { home: HOME });
  assert.deepEqual(profile.mcpServers.a, { command: 'x', env: { P: '${P}' }, headers: { H: '${H}' } });
  assert.deepEqual(dropped, []);
});

test('deny rules the step added are removed; the owner\'s own stay', () => {
  const { profile } = exportProfile(state({ settings: { permissions: { deny: ['Read(.env)', 'Bash(mine)'] } } }), {
    home: HOME,
    ledgerChanges: [{ pointer: '/permissions/deny', mode: 'append-unique', added: ['Read(.env)'] }],
  });
  assert.deepEqual(profile.settings, { permissions: { deny: ['Bash(mine)'] } });
});

test('CLI: a step-added deny rule is excluded, a ledger entry for another file is ignored', async () => {
  const { home, dir, run } = cli();
  const sf = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(sf), { recursive: true });
  fs.writeFileSync(sf, JSON.stringify({ permissions: { deny: ['Bash(mine)'] }, theme: 'dark' }));
  await recordAndWriteJson(home, { step: 'deny-rules', file: sf, pointer: '/permissions/deny', value: ['Read(.env)'], mode: 'append-unique' });
  const other = path.join(home, 'other.json');
  fs.writeFileSync(other, '{}');
  await recordAndWriteJson(home, { step: 'karpathy', file: other, pointer: '/theme', value: 'x', mode: 'set' });
  const file = path.join(dir, 'p.json');
  assert.equal(run(['export', '--out', file]).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).settings, { permissions: { deny: ['Bash(mine)'] }, theme: 'dark' });
});
