import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { confirm, NoTtyError, ttyPaths } from '../lib/profile/prompt.mjs';

const ttyWith = (text) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wbtty-')), 'tty');
  fs.writeFileSync(f, text);
  return f;
};

test('yes returns true without opening anything', async () => {
  assert.equal(await confirm('ok?', { yes: true, ttyPath: '/nonexistent/tty' }), true);
});

test('y and yes in any case are true; everything else is false', async () => {
  for (const [text, want] of [['y\n', true], ['Y\n', true], ['yes\n', true], ['YES\r\n', true], ['  yes  \n', true], ['n\n', false], ['\n', false], ['', false], ['yep\n', false], ['no\n', false]]) {
    assert.equal(await confirm('ok?', { ttyPath: ttyWith(text) }), want, JSON.stringify(text));
  }
});

test('reads only the first line', async () => {
  assert.equal(await confirm('ok?', { ttyPath: ttyWith('n\ny\n') }), false);
});

test('a terminal that cannot be opened throws NoTtyError', async () => {
  await assert.rejects(confirm('ok?', { ttyPath: '/nonexistent/tty' }), (e) => e instanceof NoTtyError && e.name === 'NoTtyError');
});

test('Windows uses CONIN$ and CONOUT$; others use the one path', () => {
  assert.deepEqual(ttyPaths('/dev/tty', 'win32'), { input: 'CONIN$', output: 'CONOUT$' });
  assert.deepEqual(ttyPaths('/dev/tty', 'linux'), { input: '/dev/tty', output: '/dev/tty' });
  assert.deepEqual(ttyPaths('/x/y', 'win32'), { input: '/x/y', output: '/x/y' });
});
