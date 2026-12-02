import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, utimesSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { projectSlug } from '../lib/handoff.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const INJECT = join(here, '..', 'hooks', 'inject.mjs')
const HANDOFF = join(here, '..', 'bin', 'workbench-handoff')
const PROJECT = '/projects/my-app'
const DAY = 24 * 60 * 60 * 1000

const tmp = () => mkdtempSync(join(tmpdir(), 'wb-mem-'))

function inject(data, payload, extraEnv = {}) {
  const home = tmp()
  const env = { PATH: process.env.PATH, HOME: home, WORKBENCH_HOME: home, ...extraEnv }
  if (data !== undefined) env.CLAUDE_PLUGIN_DATA = data
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const r = spawnSync(process.execPath, [INJECT], { input, env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}

// A note file in the project's folder, dated `ageMs` ago.
function note(data, name, text, ageMs, project = PROJECT) {
  const dir = join(data, 'handoff', projectSlug(project))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, text)
  const at = new Date(Date.now() - ageMs)
  utimesSync(file, at, at)
  return file
}

const start = (source = 'startup', cwd = PROJECT) => ({
  session_id: 's1', transcript_path: '', cwd, hook_event_name: 'SessionStart', source,
})

test('inject reads the folder the mod writes for the same project', () => {
  const data = tmp()
  // Where the mod's turn.complete writes for /projects/my-app (note.test.ts).
  mkdirSync(join(data, 'handoff', 'projects-my-app'), { recursive: true })
  writeFileSync(join(data, 'handoff', 'projects-my-app', 'latest.md'), '## Last prompt\nShip it.')
  assert.match(inject(data, start()), /Ship it\./)
})

test('inject prints the newest fresh note only on startup', () => {
  const data = tmp()
  note(data, 'latest.md', '## Last prompt\nRolling one.', 2 * DAY)
  note(data, '2026-12-01T10-00-00Z.md', '## Last prompt\nSummary one.', DAY)

  // Not on resume, clear or compact.
  for (const source of ['resume', 'clear', 'compact', 'fork']) assert.equal(inject(data, start(source)), '')

  // Fresh: the header and the newer of the two notes.
  const out = inject(data, start())
  assert.match(out, /^Handoff from the last session in this project \(\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\):\n## Last prompt\nSummary one\.$/)
  assert.ok(out.length <= 1200)

  // latest.md newer than the summary wins.
  note(data, 'latest.md', '## Last prompt\nRolling two.', 60_000)
  assert.match(inject(data, start()), /Rolling two\.$/)

  // Another project's notes never show here.
  assert.equal(inject(data, start('startup', '/projects/other')), '')
})

test('inject reads CLAUDE_PROJECT_DIR first and falls back to stdin cwd', () => {
  const data = tmp()
  note(data, 'latest.md', 'From the env project.', 1000)
  // The env names the project the mod filed under; stdin cwd differs.
  assert.match(inject(data, start('startup', '/projects/my-app/sub'), { CLAUDE_PROJECT_DIR: PROJECT }), /From the env project\.$/)
  // An env naming another project wins over a cwd that would match.
  assert.equal(inject(data, start(), { CLAUDE_PROJECT_DIR: '/projects/other' }), '')
  // No env: stdin cwd.
  assert.match(inject(data, start()), /From the env project\.$/)
  assert.equal(inject(data, start('startup', '/projects/my-app/sub')), '')
})

test('inject prints nothing for a note 8 days old', () => {
  const data = tmp()
  note(data, 'latest.md', 'old', 8 * DAY)
  note(data, '2026-11-01T10-00-00Z.md', 'older', 9 * DAY)
  assert.equal(inject(data, start()), '')
})

test('inject caps the output at 1200 characters', () => {
  const data = tmp()
  note(data, 'latest.md', 'n'.repeat(5000), 1000)
  const out = inject(data, start())
  assert.ok(out.startsWith('Handoff from the last session in this project ('))
  assert.equal(out.length, 1200)
})

test('inject exits 0 with no stdout on any error', () => {
  const data = tmp()
  note(data, 'latest.md', 'fine', 1000)
  assert.equal(inject(undefined, start()), '')
  assert.equal(inject(data, 'not json'), '')
  assert.equal(inject(data, ''), '')
  assert.equal(inject(data, { source: 'startup' }), '')
  assert.equal(inject(join(data, 'missing'), start()), '')
  assert.equal(inject(data, { ...start(), cwd: 42 }), '')
  // An empty note is no note.
  note(data, 'latest.md', '   \n', 1000)
  assert.equal(inject(data, start()), '')
})

// --- bin/workbench-handoff: what the handoff skill runs -----------------------

function handoff(args, input) {
  const home = tmp()
  return spawnSync(process.execPath, [HANDOFF, ...args], {
    input,
    env: { PATH: process.env.PATH, HOME: home, WORKBENCH_HOME: home },
    encoding: 'utf8',
  })
}

test('workbench-handoff writes a scrubbed summary where inject reads it', () => {
  const data = tmp()
  const gh = 'gh' + 'p_' + 'x'.repeat(36)
  const r = handoff(['--data', data, '--project', PROJECT], `## Last prompt\nShip it. ${gh}\n` + 'z'.repeat(3000))
  assert.equal(r.status, 0, r.stderr)
  const file = r.stdout.trim()
  assert.match(file, /handoff[\\/]projects-my-app[\\/]\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.md$/)
  const text = readFileSync(file, 'utf8')
  assert.ok(text.length <= 1200)
  assert.ok(text.includes('[redacted]'))
  assert.ok(!text.includes(gh))
  assert.match(inject(data, start()), /Ship it\. \[redacted\]/)
})

test('workbench-handoff writes the note readable by the owner only (0600)', { skip: process.platform === 'win32' }, () => {
  const data = tmp()
  const r = handoff(['--data', data, '--project', PROJECT], 'private note')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(statSync(r.stdout.trim()).mode & 0o777, 0o600)
})

test('workbench-handoff keeps only the newest 10 summaries', () => {
  const data = tmp()
  for (let day = 1; day <= 12; day++) note(data, `2026-11-${String(day).padStart(2, '0')}T08-00-00Z.md`, `day ${day}`, 3 * DAY)
  note(data, 'latest.md', 'rolling', DAY)
  note(data, 'keep.txt', 'not ours', DAY)
  const r = handoff(['--data', data, '--project', PROJECT], 'Fresh summary')
  assert.equal(r.status, 0, r.stderr)
  const names = readdirSync(join(data, 'handoff', 'projects-my-app')).sort()
  const summaries = names.filter((n) => /Z\.md$/.test(n))
  assert.equal(summaries.length, 10)
  assert.ok(!summaries.includes('2026-11-01T08-00-00Z.md'))
  assert.ok(!summaries.includes('2026-11-03T08-00-00Z.md'))
  assert.ok(summaries.includes('2026-11-04T08-00-00Z.md'))
  assert.ok(names.includes('latest.md') && names.includes('keep.txt'))
})

test('workbench-handoff exits 0 with no stdout when it cannot write', () => {
  const data = tmp()
  for (const [args, input] of [
    [['--project', PROJECT], 'note'],
    [['--data', data], 'note'],
    [['--data', data, '--project', PROJECT], '  \n'],
    [['--data', '--project', PROJECT], 'note'],
  ]) {
    const r = handoff(args, input)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, '')
  }
  assert.ok(!existsSync(join(data, 'handoff')))
})

test('the handoff skill writes through workbench-handoff to the mod\'s folder', () => {
  const skill = readFileSync(join(here, '..', 'skills', 'handoff', 'SKILL.md'), 'utf8')
  assert.match(skill, /^---\nname: handoff\n/)
  assert.match(skill, /^description: \S/m)
  assert.ok(skill.includes('workbench-handoff --data "${CLAUDE_PLUGIN_DATA}" --project "${CLAUDE_PROJECT_DIR}"'))
  for (const heading of ['## Last prompt', '## Open tasks', '## Files edited', '## Branch', '1,200']) {
    assert.ok(skill.includes(heading), `missing ${heading}`)
  }
})
