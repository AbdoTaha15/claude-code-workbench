import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getPage, headings, grepLines } from '../lib/docs-cache.mjs';

const H = 3600 * 1000;
const NOW = 1_800_000_000_000;
const BIN = fileURLToPath(new URL('../bin/workbench-docs', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wbdocs-'));
function stub(handler) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return handler(url, calls.length);
  };
  return { fetchImpl, calls };
}
const ok = (t) => ({ ok: true, status: 200, text: async () => t });
const base = 'https://example.test/docs/en';
const mk = (cacheDir, fetchImpl, now = NOW) => ({ cacheDir, baseUrl: base, ttlMs: 24 * H, now, fetchImpl });

test('fetches and caches a page', async () => {
  const cacheDir = tmp();
  const s = stub(() => ok('hello'));
  const r = await getPage('sub-agents', mk(cacheDir, s.fetchImpl));
  assert.equal(r.state, 'fresh');
  assert.equal(r.text, 'hello');
  assert.equal(r.fetchedAt, NOW);
  assert.equal(fs.readFileSync(path.join(cacheDir, 'sub-agents.md'), 'utf8'), 'hello');
  assert.deepEqual(s.calls, [`${base}/sub-agents.md`]);
});

test('serves cache within 24 h without fetching', async () => {
  const cacheDir = tmp();
  const s = stub(() => ok('hello'));
  await getPage('sub-agents', mk(cacheDir, s.fetchImpl));
  const r = await getPage('sub-agents', mk(cacheDir, s.fetchImpl, NOW + 23 * H));
  assert.equal(r.state, 'cached');
  assert.equal(r.text, 'hello');
  assert.equal(s.calls.length, 1);
});

test('refetches after 24 h', async () => {
  const cacheDir = tmp();
  const s = stub((u, n) => ok('v' + n));
  await getPage('sub-agents', mk(cacheDir, s.fetchImpl));
  const r = await getPage('sub-agents', mk(cacheDir, s.fetchImpl, NOW + 25 * H));
  assert.equal(r.state, 'fresh');
  assert.equal(r.text, 'v2');
});

test('falls back to stale cache when fetch fails', async () => {
  for (const bad of [() => { throw new Error('offline'); }, () => ({ ok: false, status: 404, text: async () => 'nope' })]) {
    const cacheDir = tmp();
    await getPage('sub-agents', mk(cacheDir, stub(() => ok('old')).fetchImpl));
    const r = await getPage('sub-agents', mk(cacheDir, stub(bad).fetchImpl, NOW + 25 * H));
    assert.equal(r.state, 'stale');
    assert.equal(r.text, 'old');
    assert.equal(r.fetchedAt, NOW);
  }
});

test('reports unavailable with no cache and no network', async () => {
  const r = await getPage('sub-agents', mk(tmp(), stub(() => { throw new Error('offline'); }).fetchImpl));
  assert.equal(r.state, 'unavailable');
  assert.equal(r.text, null);
  assert.equal(r.fetchedAt, null);
});

test('rejects unsafe page names', async () => {
  const s = stub(() => ok('x'));
  for (const p of ['../x', '/etc/passwd', 'A', '', '-a']) {
    const r = await getPage(p, mk(tmp(), s.fetchImpl));
    assert.equal(r.state, 'unavailable');
  }
  assert.equal(s.calls.length, 0);
});

test('getPage without a cache dir fetches, writes nothing and reports file null', async () => {
  const s = stub(() => ok('hello'));
  const r = await getPage('sub-agents', mk(null, s.fetchImpl));
  assert.equal(r.state, 'fresh');
  assert.equal(r.text, 'hello');
  assert.equal(r.file, null);
  assert.equal(s.calls.length, 1);
});

test('getPage reports the cache file path', async () => {
  const cacheDir = tmp();
  const r = await getPage('sub-agents', mk(cacheDir, stub(() => ok('hello')).fetchImpl));
  assert.equal(r.file, path.join(cacheDir, 'sub-agents.md'));
});

test('headings lists markdown headings with line numbers and skips code fences', () => {
  const text = '# Title\nbody\n```bash\n# not a heading\n```\n## Choose a model\n~~~\n## nope\n~~~\n### Effort\n';
  assert.deepEqual(headings(text), ['L1 # Title', 'L6 ## Choose a model', 'L10 ### Effort']);
});

test('grepLines prints matches with 2 lines of context and separates groups', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  lines[4] = 'the model field';
  lines[15] = 'another MODEL';
  const out = grepLines(lines.join('\n'), /model/i);
  assert.deepEqual(out, [
    'L3  line 3', 'L4  line 4', 'L5: the model field', 'L6  line 6', 'L7  line 7',
    '--',
    'L14  line 14', 'L15  line 15', 'L16: another MODEL', 'L17  line 17', 'L18  line 18',
  ]);
});

/** A local docs server. `pages` maps a path like '/hooks.md' to its body. */
async function serve(pages) {
  const server = http.createServer((req, res) => {
    if (pages[req.url] != null) res.end(pages[req.url]);
    else { res.statusCode = 404; res.end('no'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
function cli(base, home, extraEnv = {}) {
  const env = { ...process.env, WORKBENCH_HOME: home, WORKBENCH_DOCS_BASE: base, ...extraEnv };
  if (!('CLAUDE_PLUGIN_DATA' in extraEnv)) delete env.CLAUDE_PLUGIN_DATA;
  return (...args) => new Promise((resolve) => {
    const c = spawn(process.execPath, [BIN, ...args], { env });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('close', (code) => resolve({ code, out }));
  });
}
/** A page shaped like the real sub-agents.md: ~250 KB, many headings, long bodies. */
function bigPage(sections = 400) {
  const parts = ['# Big page'];
  for (let i = 0; i < sections; i++) {
    parts.push(`## Section ${i} about the model and effort settings`);
    parts.push(('Body text that mentions model and effort. ').repeat(14));
  }
  return parts.join('\n');
}

test('CLI exits 0 and prints a status line, the cache path and headings, never the body', async () => {
  const { server, base } = await serve({ '/hooks.md': '# Hooks\nHOOKS BODY\n## Events\nmore body' });
  const cacheDir = tmp();
  const run = cli(base, tmp());
  try {
    const a = await run('--cache-dir', cacheDir, 'hooks', 'missing', '../x');
    assert.equal(a.code, 0);
    assert.match(a.out, /^=== hooks · fresh \d{4}-\d\d-\d\dT.*? ===$/m);
    assert.ok(a.out.includes(`cache: ${path.join(cacheDir, 'hooks.md')}`));
    assert.match(a.out, /^L1 # Hooks$/m);
    assert.match(a.out, /^L3 ## Events$/m);
    assert.doesNotMatch(a.out, /HOOKS BODY/);
    assert.match(a.out, /^=== missing · unavailable \(offline, no cache\) ===$/m);
    assert.match(a.out, /^=== \.\.\/x · unavailable \(offline, no cache\) ===$/m);
    const b = await run('--cache-dir', cacheDir, 'hooks');
    assert.match(b.out, /^=== hooks · cached /m);
  } finally {
    server.close();
  }
});

test('CLI output is capped at 8,000 characters for two large pages', async () => {
  const { server, base } = await serve({ '/sub-agents.md': bigPage(), '/model-config.md': bigPage(500) });
  const run = cli(base, tmp());
  try {
    const r = await run('--cache-dir', tmp(), 'sub-agents', 'model-config');
    assert.equal(r.code, 0);
    assert.ok(r.out.length <= 8000, `length ${r.out.length}`);
    assert.match(r.out, /^=== sub-agents · fresh /m);
    assert.match(r.out, /^=== model-config · fresh /m);
    assert.match(r.out, /truncated/);
  } finally {
    server.close();
  }
});

test('CLI --grep prints matching lines with context, capped at 8,000 characters', async () => {
  const page = ['# Models', 'intro', 'a', '`model`: the alias to use', 'b', 'c', 'd', 'e', 'f', '`effort`: low to max'].join('\n');
  const { server, base } = await serve({ '/model-config.md': page, '/sub-agents.md': bigPage() });
  const run = cli(base, tmp());
  try {
    const r = await run('--cache-dir', tmp(), '--grep', '`model`', 'model-config');
    assert.equal(r.code, 0);
    assert.match(r.out, /^L4: `model`: the alias to use$/m);
    assert.match(r.out, /^L2  intro$/m);
    assert.match(r.out, /^L6  c$/m);
    assert.doesNotMatch(r.out, /effort/);
    assert.doesNotMatch(r.out, /^L1 # Models$/m, 'headings are replaced by matches');
    const big = await run('--cache-dir', tmp(), '--grep', 'model', 'sub-agents');
    assert.ok(big.out.length <= 8000, `length ${big.out.length}`);
    assert.match(big.out, /truncated/);
    const bad = await run('--grep', '(', 'model-config');
    assert.equal(bad.code, 0);
    assert.match(bad.out, /invalid --grep/);
  } finally {
    server.close();
  }
});

test('CLI caches nothing without --cache-dir or CLAUDE_PLUGIN_DATA, and says so', async () => {
  const { server, base } = await serve({ '/hooks.md': '# Hooks' });
  const home = tmp();
  const run = cli(base, home);
  try {
    const r = await run('hooks');
    assert.equal(r.code, 0);
    assert.match(r.out, /^=== hooks · fresh /m);
    assert.match(r.out, /not cached/);
    assert.match(r.out, /^L1 # Hooks$/m);
    assert.deepEqual(fs.readdirSync(home), [], 'nothing written under the home folder');
  } finally {
    server.close();
  }
});

test('CLI caches under CLAUDE_PLUGIN_DATA/docs when the variable is set', async () => {
  const { server, base } = await serve({ '/hooks.md': '# Hooks' });
  const data = tmp();
  const run = cli(base, tmp(), { CLAUDE_PLUGIN_DATA: data });
  try {
    const r = await run('hooks');
    assert.ok(r.out.includes(`cache: ${path.join(data, 'docs', 'hooks.md')}`));
    assert.equal(fs.readFileSync(path.join(data, 'docs', 'hooks.md'), 'utf8'), '# Hooks');
  } finally {
    server.close();
  }
});
