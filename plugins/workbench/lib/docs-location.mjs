// Where the docs cache lives. One rule, used by bin/workbench-docs (writes) and the doctor (reads).
import os from 'node:os';
import path from 'node:path';

/** CLAUDE_PLUGIN_DATA/docs when that variable is set, else <home>/.cache/workbench/docs. */
export function docsCacheDir(home = process.env.WORKBENCH_HOME || os.homedir(), env = process.env) {
  return env.CLAUDE_PLUGIN_DATA
    ? path.join(env.CLAUDE_PLUGIN_DATA, 'docs')
    : path.join(home, '.cache', 'workbench', 'docs');
}
