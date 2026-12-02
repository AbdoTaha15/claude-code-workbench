import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));

test('intel declares exactly codegraph and graphify servers', () => {
  const mcp = readJson('plugins/workbench-intel/.mcp.json');
  assert.deepEqual(mcp, {
    mcpServers: {
      codegraph: { command: 'codegraph', args: ['serve', '--mcp'] },
      graphify: {
        command: 'graphify-mcp',
        args: ['--graph', '${CLAUDE_PROJECT_DIR}/graphify-out/graph.json'],
      },
    },
  });
});

test('intel says it needs codegraph and graphify-mcp on PATH', () => {
  const p = readJson('plugins/workbench-intel/.claude-plugin/plugin.json');
  assert.match(p.description, /CodeGraph/);
  assert.match(p.description, /Graphify/);
  assert.match(p.description, /codegraph/);
  assert.match(p.description, /graphify-mcp/);
  assert.match(p.description, /PATH/);
});

test('intel is not a bundle dependency', () => {
  const b = readJson('plugins/workbench-suite/.claude-plugin/plugin.json');
  assert.ok(!b.dependencies.includes('workbench-intel'));
});
