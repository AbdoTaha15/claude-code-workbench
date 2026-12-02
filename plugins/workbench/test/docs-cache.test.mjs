import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getPage } from '../lib/docs-cache.mjs';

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

test('CLI exits 0 and prints headers', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/hooks.md') { res.end('HOOKS BODY'); } else { res.statusCode = 404; res.end('no'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const home = tmp();
  const env = { ...process.env, WORKBENCH_HOME: home, WORKBENCH_DOCS_BASE: `http://127.0.0.1:${server.address().port}`, CLAUDE_PLUGIN_DATA: '' };
  delete env.CLAUDE_PLUGIN_DATA;
  const run = (...args) => new Promise((resolve) => {
    const c = spawn(process.execPath, [BIN, ...args], { env });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('close', (code) => resolve({ code, out }));
  });
  try {
    const a = await run('hooks', 'missing', '../x');
    assert.equal(a.code, 0);
    assert.match(a.out, /^=== hooks · fresh \d{4}-\d\d-\d\dT.*? ===$/m);
    assert.match(a.out, /HOOKS BODY/);
    assert.match(a.out, /^=== missing · unavailable \(offline, no cache\) ===$/m);
    assert.match(a.out, /^=== \.\.\/x · unavailable \(offline, no cache\) ===$/m);
    const b = await run('hooks');
    assert.match(b.out, /^=== hooks · cached /m);
  } finally {
    server.close();
  }
});
