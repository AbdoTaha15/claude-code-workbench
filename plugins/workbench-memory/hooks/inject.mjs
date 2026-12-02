#!/usr/bin/env node
// SessionStart (startup): adds the freshest handoff note for this project to
// Claude's context. Plain stdout becomes context. Never breaks a session: on
// any problem it exits 0 with nothing on stdout.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { MAX_AGE_MS, NOTE_MAX, SUMMARY_NAME, capNote, handoffDir, scrub } from '../lib/handoff.mjs'

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  if (!input || input.source !== 'startup') return
  const data = process.env.CLAUDE_PLUGIN_DATA
  // The session's directory at startup: where the mod filed its notes (Ruling S).
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined
  if (!data || !cwd) return
  const dir = handoffDir(data, cwd)

  // latest.md and every summary; the newest by modification time.
  const names = readdirSync(dir).filter((n) => n === 'latest.md' || SUMMARY_NAME.test(n))
  let newest
  for (const name of names) {
    try {
      const st = statSync(join(dir, name))
      if (st.isFile() && (!newest || st.mtimeMs > newest.mtimeMs)) newest = { name, mtimeMs: st.mtimeMs }
    } catch {}
  }
  if (!newest || Date.now() - newest.mtimeMs > MAX_AGE_MS) return
  const note = scrub(readFileSync(join(dir, newest.name), 'utf8')).trim()
  if (!note) return
  const iso = new Date(newest.mtimeMs).toISOString()
  const header = `Handoff from the last session in this project (${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC):\n`
  process.stdout.write(capNote(header + note, NOTE_MAX))
}

try {
  main()
} catch (err) {
  // No folder yet is the usual first session in a project: nothing to say.
  if (err?.code !== 'ENOENT') process.stderr.write(`workbench-memory inject: ${err?.code ?? err?.name ?? 'error'}\n`)
}
process.exitCode = 0
