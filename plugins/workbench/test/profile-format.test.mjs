import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REDACTED, redactPlan, redactResult, countChanges, formatPlan, formatReport } from '../lib/profile/format.mjs';

const mcpItem = { section: 'mcpServers', id: 'mcpServers:s', action: 'add', ops: [{ kind: 'claude', args: ['mcp', 'add-json', 's', '-', '-s', 'user'], input: '{"env":{"K":"topsecret"}}', inverse: ['mcp', 'remove', 's', '-s', 'user'] }] };
const envItem = { section: 'settings', id: 'settings:/env/K', action: 'update', ops: [{ kind: 'json', file: '/h/settings.json', pointer: '/env/K', value: 'new', mode: 'set' }], replaces: [{ path: '/env/K', from: 'old', to: 'new' }] };
const helperItem = { section: 'settings', id: 'settings:/apiKeyHelper', action: 'update', ops: [], replaces: [{ path: '/apiKeyHelper', from: 'a', to: 'b' }] };
const modelItem = { section: 'settings', id: 'settings:/model', action: 'update', ops: [], replaces: [{ path: '/model', from: 'sonnet', to: 'opus' }] };

test('redactPlan hides the add-json stdin, /env values and /apiKeyHelper, and keeps the rest', () => {
  const plan = { items: [mcpItem, envItem, helperItem, modelItem], updateChecks: [{ args: ['update'] }] };
  const before = JSON.stringify(plan);
  const r = redactPlan(plan);
  assert.equal(JSON.stringify(plan), before, 'input is not changed');
  assert.equal(r.items[0].ops[0].input, REDACTED);
  assert.deepEqual(r.items[0].ops[0].args, ['mcp', 'add-json', 's', '-', '-s', 'user']);
  assert.deepEqual(r.items[1].replaces[0], { path: '/env/K', from: REDACTED, to: REDACTED });
  assert.equal(r.items[1].ops[0].value, REDACTED);
  assert.deepEqual(r.items[2].replaces[0], { path: '/apiKeyHelper', from: REDACTED, to: REDACTED });
  assert.deepEqual(r.items[3].replaces[0], { path: '/model', from: 'sonnet', to: 'opus' });
  assert.deepEqual(r.updateChecks, [{ args: ['update'] }]);
  assert.ok(!JSON.stringify(r).match(/topsecret|"old"|"new"/));
});

test('redactResult covers applied, skipped and failed', () => {
  const r = redactResult({ applied: [envItem], skipped: [mcpItem], failed: [{ item: helperItem, error: 'x' }], checks: [] });
  assert.ok(!JSON.stringify(r).match(/topsecret|"old"|"new"|"a"|"b"/));
  assert.equal(r.failed[0].error, 'x');
});

test('countChanges counts add and update items only', () => {
  assert.equal(countChanges({ items: [mcpItem, envItem, { action: 'present' }, { action: 'skip' }] }), 2);
});

test('formatPlan groups by section with counts, shows replaces and skip reasons', () => {
  const plan = {
    items: [
      { section: 'plugins', id: 'plugins:a@b', action: 'add', ops: [] },
      { section: 'plugins', id: 'plugins:c@d', action: 'skip', reason: 'because', ops: [] },
      { section: 'plugins', id: 'plugins:e@f', action: 'present', ops: [] },
      modelItem,
      envItem,
      { section: 'mcpServers', id: 'mcpServers:s', action: 'update', ops: [], replaces: [{ path: 'command' }, { path: 'args' }] },
    ],
    updateChecks: [{ args: ['update'] }, { args: ['plugin', 'update', 'a@b'] }],
  };
  const out = formatPlan(plan);
  assert.match(out, /plugins \(1 add, 0 update, 1 skip, 1 present\)/);
  assert.match(out, /settings \(0 add, 2 update, 0 skip\)/);
  assert.match(out, /because/);
  assert.match(out, /\/model: "sonnet" → "opus" {2}\(replaces your value\)/);
  assert.match(out, /\/env\/K: <redacted> → <redacted>/);
  assert.match(out, /changed: command, args/);
  assert.match(out, /Update checks: 2/);
  assert.match(out, /4 changes to apply/);
});

test('formatPlan says when nothing changes', () => {
  assert.match(formatPlan({ items: [{ section: 'plugins', id: 'plugins:a@b', action: 'present', ops: [] }], updateChecks: [] }), /Nothing to change/);
});

test('formatReport shows counts, failures with the restore note, and update checks', () => {
  const out = formatReport({
    applied: [modelItem],
    skipped: [{ section: 'connectors', id: 'connectors:x', action: 'skip', reason: 'sign in', ops: [] }],
    failed: [
      { item: mcpItem, error: 'boom\nsecond line', restored: true },
      { item: { ...mcpItem, id: 'mcpServers:t' }, error: 'bad' },
      { item: { ...mcpItem, id: 'mcpServers:u' }, error: 'gone', restored: false },
    ],
    checks: [{ args: ['update'], ok: true }, { args: ['plugin', 'update', 'p'], ok: false, error: 'nope' }],
  });
  assert.match(out, /Applied: 1, skipped: 1, failed: 3/);
  assert.match(out, /mcpServers:s: boom \(restored the previous server\)/);
  assert.match(out, /mcpServers:t: bad\n/);
  assert.match(out, /mcpServers:u: gone \(the previous server was removed and could not be put back; add it again by hand\)/);
  assert.doesNotMatch(out, /second line/);
  assert.match(out, /sign in/);
  assert.match(out, /Update checks: 1 ok, 1 failed/);
  assert.match(out, /plugin update p: nope/);
});
