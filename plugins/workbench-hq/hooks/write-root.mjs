#!/usr/bin/env node
// SessionStart: record this plugin's root so the shared status-line shim can find it.
// Writes only when core setup already created ~/.claude/workbench/; never creates it.
import { existsSync, writeFileSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

try {
  const root = process.env.CLAUDE_PLUGIN_ROOT
  const dir = join(process.env.WORKBENCH_HOME || homedir(), '.claude', 'workbench')
  if (root && existsSync(dir)) {
    const file = join(dir, 'hq-root')
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, root + '\n')
    renameSync(tmp, file)
  }
} catch (err) {
  process.stderr.write(`workbench-hq write-root: ${err?.message ?? err}\n`)
}
