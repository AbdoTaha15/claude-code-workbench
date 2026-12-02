// Step statusline: copy the workbench-hq status line script to ~/.claude/workbench/ and point settings.json at it.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { workbenchDir } from '../ledger.mjs';
import { readJsonOrNull, settingsFile } from './util.mjs';

export const STATUS_LINE = { type: 'command', command: '~/.claude/workbench/statusline.sh', refreshInterval: 5 };
const HQ = 'workbench-hq@workbench';
const SHIM = ['assets', 'statusline.sh'];

/**
 * The install folder of workbench-hq@workbench from Claude Code's installed_plugins.json
 * ({ plugins: { "<plugin>@<marketplace>": [{ scope, installPath, ... }] } }). A user-scope install wins over a
 * project or local one; only a folder that holds the status-line shim counts. Null when there is none.
 */
export function findHqRoot(home) {
  const installs = readJsonOrNull(path.join(home, '.claude', 'plugins', 'installed_plugins.json'))?.plugins?.[HQ];
  if (!Array.isArray(installs)) return null;
  const ordered = [...installs.filter((i) => i?.scope === 'user'), ...installs.filter((i) => i?.scope !== 'user')];
  for (const i of ordered) {
    if (typeof i?.installPath === 'string' && fs.existsSync(path.join(i.installPath, ...SHIM))) return i.installPath;
  }
  return null;
}

export function plan({ home, hqRoot }) {
  const out = { step: 'statusline', writes: [], commands: [], notes: [] };
  const root = hqRoot ?? findHqRoot(home);
  let content = null;
  if (root) {
    try {
      content = fs.readFileSync(path.join(root, ...SHIM), 'utf8');
    } catch {}
  }
  if (content === null) {
    out.notes.push('install workbench-hq first (its status line script was not found); then run this step again.');
    return out;
  }
  const settings = settingsFile(home);
  const existing = readJsonOrNull(settings)?.statusLine;
  if (isDeepStrictEqual(existing, STATUS_LINE)) {
    out.notes.push('settings.json already points at the workbench status line.');
  } else if (existing !== undefined) {
    out.notes.push(`settings.json already has a statusLine: ${JSON.stringify(existing)}. Applying replaces it (undo puts it back). Ask the user before applying.`);
  }
  out.notes.push('The status line appears from the next session: workbench-hq records its folder when a session starts.');
  out.writes.push({ kind: 'file', file: path.join(workbenchDir(home), 'statusline.sh'), value: content, executable: true });
  out.writes.push({ kind: 'json', file: settings, pointer: '/statusLine', value: STATUS_LINE, mode: 'set' });
  return out;
}
