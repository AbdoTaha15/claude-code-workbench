// Small helpers shared by the setup steps. Read-only: steps only plan; the CLI applies through the ledger.
import fs from 'node:fs';
import path from 'node:path';

/** True when `name` is an executable file in a directory of `pathEnv` (no shelling out to `which`). */
export function hasBinary(name, pathEnv) {
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of (pathEnv || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const f = path.join(dir, name + ext);
      try {
        if (!fs.statSync(f).isFile()) continue;
        fs.accessSync(f, fs.constants.X_OK);
        return true;
      } catch {}
    }
  }
  return false;
}

/** Parsed JSON of `file`, or null when it does not exist or is not valid JSON. */
export function readJsonOrNull(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export const settingsFile = (home) => path.join(home, '.claude', 'settings.json');
