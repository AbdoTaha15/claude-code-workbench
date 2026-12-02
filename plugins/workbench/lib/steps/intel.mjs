// Step intel: install CodeGraph and Graphify (commands only) and then the workbench-intel plugin. Writes nothing.
import path from 'node:path';
import { hasBinary, readJsonOrNull } from './util.mjs';

/** True when ~/.claude.json registers an MCP server whose command is `codegraph` (globally or in any project). */
function codegraphRegistered(home) {
  const cfg = readJsonOrNull(path.join(home, '.claude.json'));
  if (!cfg || typeof cfg !== 'object') return false;
  const scopes = [cfg.mcpServers, ...Object.values(cfg.projects && typeof cfg.projects === 'object' ? cfg.projects : {}).map((p) => p?.mcpServers)];
  return scopes.some((servers) => servers && typeof servers === 'object' && Object.values(servers).some((s) => s?.command === 'codegraph'));
}

export function plan({ home, pathEnv }) {
  const out = { step: 'intel', writes: [], commands: [], notes: [] };
  if (!hasBinary('codegraph', pathEnv)) out.commands.push('npm i -g @colbymchenry/codegraph');
  if (!hasBinary('graphify-mcp', pathEnv)) {
    if (hasBinary('uv', pathEnv) || !hasBinary('pipx', pathEnv)) {
      out.commands.push('uv tool install "graphifyy[mcp]"');
      if (!hasBinary('uv', pathEnv)) out.notes.push('Neither `uv` nor `pipx` is on PATH; install uv (or pipx) before running the Graphify command.');
    } else {
      out.commands.push('pipx install "graphifyy[mcp]"');
    }
  }
  // Claude Code connects once per server command: the user-scope entry wins over the plugin's identical one.
  if (codegraphRegistered(home)) out.notes.push("CodeGraph already registered by its own installer; Claude Code uses that entry and ignores the plugin's duplicate");
  out.commands.push('claude plugin install workbench-intel@workbench');
  return out;
}
