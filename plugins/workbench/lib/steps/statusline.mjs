// Step statusline: copy the workbench-hq status line script to ~/.claude/workbench/ and point settings.json at it.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { workbenchDir } from '../ledger.mjs';
import { readJsonOrNull, settingsFile } from './util.mjs';

export const STATUS_LINE = { type: 'command', command: '~/.claude/workbench/statusline.sh', refreshInterval: 5 };

export function plan({ home, hqRoot }) {
  const out = { step: 'statusline', writes: [], commands: [], notes: [] };
  const src = hqRoot ? path.join(hqRoot, 'assets', 'statusline.sh') : null;
  let content = null;
  if (src) {
    try {
      content = fs.readFileSync(src, 'utf8');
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
  out.writes.push({ kind: 'file', file: path.join(workbenchDir(home), 'statusline.sh'), value: content, executable: true });
  out.writes.push({ kind: 'json', file: settings, pointer: '/statusLine', value: STATUS_LINE, mode: 'set' });
  return out;
}
