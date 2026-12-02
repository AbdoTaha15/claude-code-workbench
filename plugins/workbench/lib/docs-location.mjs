// Where the docs cache lives. One rule, used by bin/workbench-docs (writes) and the doctor (reads).
import path from 'node:path';

/**
 * The folder given with --cache-dir, else $CLAUDE_PLUGIN_DATA/docs, else null: no cache. There is deliberately no
 * fallback in the home folder: the plugin writes outside its own data folder only for setup steps the user approved.
 */
export function docsCacheDir(cacheDir, env = process.env) {
  if (cacheDir) return cacheDir;
  return env.CLAUDE_PLUGIN_DATA ? path.join(env.CLAUDE_PLUGIN_DATA, 'docs') : null;
}
