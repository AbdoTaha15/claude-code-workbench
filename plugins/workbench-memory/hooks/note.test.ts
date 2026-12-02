import { expect, mock, test } from 'claude-code/testing'
import type { ModelCompleteResult, On, SessionMessage } from 'claude-code'

import {
  NOTE_MAX,
  handoffDir,
  projectSlug,
  renderRollingNote,
  scrub,
  summariesToPrune,
  summaryName,
  summaryPrompt,
} from './note'
import * as core from '../lib/handoff-core.mjs'

// Fake secrets are built from pieces so no scanner reads the source as one.
const OPENAI = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0kL'
const GITHUB = 'gh' + 'p_' + 'x'.repeat(36)
// A key long enough that any cut lands inside it: 1.7 KB of body.
const BODY = Array.from({ length: 27 }, (_, i) => `QUJD${String(i).padStart(2, '0')}${'k'.repeat(58)}`).join('\n')
const LONG_KEY = `-----BEGIN RSA PRIVATE ${'KEY'}-----\n${BODY}\n-----END RSA PRIVATE ${'KEY'}-----`

// The scrub and slug tables run once, against the shared module
// (test/handoff-core.test.mjs); the mod must use that module, not a copy.
test('note.ts uses the shared core', () => {
  expect(scrub).toBe(core.scrub)
  expect(projectSlug).toBe(core.projectSlug)
  expect(summaryName).toBe(core.summaryName)
  expect(summariesToPrune).toBe(core.summariesToPrune)
  expect(NOTE_MAX).toBe(core.NOTE_MAX)
  expect(handoffDir('/data/', '/projects/my-app')).toBe('/data/handoff/projects-my-app')
})

test('rolling note stays within 1200 chars and lists open tasks by phase', () => {
  const note = renderRollingNote({
    prompt: 'Add the parser. ' + 'x'.repeat(400),
    tasks: [
      { subject: 'Read the spec', status: 'completed', phase: 'Research' },
      { subject: 'Write the parser', status: 'in_progress', phase: 'Build' },
      { subject: 'Check edge cases', status: 'pending', phase: 'Research' },
      { subject: 'Add tests', status: 'pending', phase: 'Build' },
    ],
    files: ['src/parse.ts', `notes-${GITHUB}.md`],
    branch: 'feat/parser',
    now: Date.UTC(2026, 11, 3, 9, 30),
  })
  expect(note.length <= NOTE_MAX).toBe(true)
  expect(note).toContain('## Last prompt')
  expect(note).toContain('Add the parser. ' + 'x'.repeat(284))
  expect(note).not.toContain('x'.repeat(285))
  expect(note).toContain('## Open tasks\n### Research\n- Check edge cases (pending)\n### Build\n- Write the parser (in progress)\n- Add tests (pending)')
  expect(note).not.toContain('Read the spec')
  expect(note).toContain('## Files edited\n- src/parse.ts\n- notes-[redacted].md')
  expect(note).toContain('## Branch\nfeat/parser')
  expect(note).toContain('2026-12-03 09:30 UTC')

  // Many long tasks and files: still within the cap, every section kept.
  const big = renderRollingNote({
    prompt: 'p',
    tasks: Array.from({ length: 60 }, (_, i) => ({ subject: `Task ${i} ${'y'.repeat(40)}`, status: 'pending', phase: `Phase ${i % 3}` })),
    files: Array.from({ length: 40 }, (_, i) => `src/deep/folder/file-${i}-${'z'.repeat(30)}.ts`),
    branch: null,
    now: 0,
  })
  expect(big.length <= NOTE_MAX).toBe(true)
  for (const heading of ['## Last prompt', '## Open tasks', '## Files edited', '## Branch']) expect(big).toContain(heading)
  expect(big).toMatch(/more\)?$/m)
  expect((big.match(/file-\d+-/g) ?? []).length <= 15).toBe(true)

  // Nothing open, nothing edited, no branch.
  const empty = renderRollingNote({ prompt: '', tasks: [], files: [], branch: null, now: 0 })
  expect(empty).toContain('## Open tasks\n(none)')
  expect(empty).toContain('## Branch\n(none)')
})

test('keeps only the newest 10 summaries', () => {
  const names = Array.from({ length: 12 }, (_, i) => summaryName(Date.UTC(2026, 11, 1 + i, 8)))
  const prune = summariesToPrune(['latest.md', 'notes.txt', ...[...names].reverse()])
  expect(prune).toEqual([names[1], names[0]])
  expect(summariesToPrune(names.slice(0, 10))).toEqual([])
  expect(summaryName(Date.UTC(2026, 11, 3, 1, 2, 3, 456))).toBe('2026-12-03T01-02-03Z.md')
})

test('summaryPrompt scrubs each message before cutting it', () => {
  const prompt = summaryPrompt(
    [
      { role: 'user', text: `Here is the key:\n${LONG_KEY}\nthanks` },
      { role: 'assistant', text: `${'a'.repeat(790)} ${OPENAI} and more` },
    ],
    '',
  )
  expect(prompt).not.toContain('QUJD')
  expect(prompt).not.toContain('sk-')
  expect(prompt).toContain('[redacted]')
})

// --- Hooks, through the engine ---------------------------------------------

const DATA = '/data/workbench-memory'
const PROJECT = '/projects/my-app'
const DIR = `${DATA}/handoff/projects-my-app`

type Fs = {
  writes: { path: string; text: string }[]
  removed: string[]
  files: Record<string, string>
  isWriteRefused: boolean
  // Lets work the plugin left running unawaited finish; moves the clock on.
  settle: () => Promise<void>
  advance: (ms: number) => Promise<void>
}

// The engine beneath the plugin: its environment, project, branch, clock and
// files answered from memory.
function engine(on: On, files: Record<string, string> = {}, env: Record<string, string> = { CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: PROJECT }) {
  const clock = mock.clock(on, { now: Date.UTC(2026, 11, 3, 9, 30) })
  const fs: Fs = { writes: [], removed: [], files: { ...files }, isWriteRefused: false, settle: () => clock.settle(), advance: (ms) => clock.advance(ms) }
  on('process.hookEnv', () => ({ value: env }))
  on('session.root', () => ({ value: '/elsewhere' }))
  on('vcs.detect', (_, e) => ({
    vcs: 'git', root: e.path, mainRoot: e.path, revision: 'abc', branch: 'feat/notes', defaultBranch: 'main', remote: null,
  }))
  on('fs.write', (_, e) => {
    if (fs.isWriteRefused) throw new Error(`write ${e.path} failed: EACCES`)
    fs.writes.push({ path: e.path, text: e.text })
    fs.files[e.path] = e.text
    return { value: undefined }
  })
  on('fs.read', (_, e) => {
    const text = fs.files[e.path]
    if (text === undefined) throw new Error(`read ${e.path} failed: ENOENT`)
    return { value: text }
  })
  on('fs.list', (_, e) => ({
    value: Object.keys(fs.files)
      .filter((p) => p.startsWith(`${e.path}/`))
      .map((p) => ({ name: p.slice(e.path.length + 1), kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.remove', (_, e) => {
    fs.removed.push(e.path)
    delete fs.files[e.path]
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('tool.call', (_, e) =>
    e.tool === 'TaskCreate'
      ? { result: { task: { id: '1', subject: 'Write notes' } }, text: 'Task #1 created successfully: Write notes' }
      : { result: {}, text: 'ok' },
  )
  on('turn.complete', (_, e) => ({ text: e.answer }))
  return fs
}

const composer = { kind: 'composer' } as const
const turnEnd = (agentId?: string) => ({
  answer: 'Done.', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' as const, ...(agentId ? { agentId } : {}),
})

test('turn.complete writes latest.md', async ($, on) => {
  const fs = engine(on)

  const submitted = await $.prompt.submit({ text: `Write the notes. token=${OPENAI}`, wait: false, origin: composer })
  expect(submitted).toEqual({ text: `Write the notes. token=${OPENAI}` })
  await $.tool.call({ tool: 'Edit', file_path: `${PROJECT}/src/note.ts`, old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Write', file_path: '/tmp/outside.txt', content: 'x' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Write notes', description: '', metadata: { phase: 'Build' } })

  // A subagent's turn writes nothing.
  await $.turn.complete(turnEnd('agent-1'))
  expect(fs.writes).toEqual([])

  const done = await $.turn.complete(turnEnd())
  expect(done).toEqual({ text: 'Done.' })
  expect(fs.writes.map((w) => w.path)).toEqual([`${DIR}/latest.md`])
  const note = fs.writes[0]?.text ?? ''
  expect(note).toContain('## Last prompt\nWrite the notes. [redacted]')
  expect(note).not.toContain(OPENAI)
  expect(note).toContain('### Build\n- Write notes (pending)')
  expect(note).toContain('## Files edited\n- /tmp/outside.txt\n- src/note.ts')
  expect(note).toContain('## Branch\nfeat/notes')
  expect(note.length <= NOTE_MAX).toBe(true)
})

test('turn.complete with nothing seen writes nothing; a failed write passes the turn on', async ($, on) => {
  const fs = engine(on)
  expect(await $.turn.complete(turnEnd())).toEqual({ text: 'Done.' })
  expect(fs.writes).toEqual([])

  fs.isWriteRefused = true
  await $.prompt.submit({ text: 'Hello', wait: false, origin: composer })
  expect(await $.turn.complete(turnEnd())).toEqual({ text: 'Done.' })
})

test('with no CLAUDE_PROJECT_DIR the note is filed under the session root', async ($, on) => {
  const fs = engine(on, {}, { CLAUDE_PLUGIN_DATA: DATA })
  await $.prompt.submit({ text: 'Hello', wait: false, origin: composer })
  await $.turn.complete(turnEnd())
  expect(fs.writes.map((w) => w.path)).toEqual([`${DATA}/handoff/elsewhere/latest.md`])
})

test('with no data folder nothing is written', async ($, on) => {
  const fs = engine(on, {}, { CLAUDE_PROJECT_DIR: PROJECT })
  await $.prompt.submit({ text: 'Hello', wait: false, origin: composer })
  expect(await $.turn.complete(turnEnd())).toEqual({ text: 'Done.' })
  expect(fs.writes).toEqual([])
})

test('a prompt is scrubbed before it is cut and stored', async ($, on) => {
  const fs = engine(on)
  const stored: string[] = []
  on('state.set', (_, e, next) => {
    if (e.plugin === 'workbench-memory') stored.push(JSON.stringify(e.value))
    return next(e)
  })
  // A key that starts early and ends past the 1,000-character store cut, and
  // an sk- value straddling that cut.
  await $.prompt.submit({ text: `Use this:\n${LONG_KEY}\n${'p'.repeat(1000)}`, wait: false, origin: composer })
  await $.prompt.submit({ text: `${'q'.repeat(990)}${OPENAI}`, wait: false, origin: composer })
  await $.prompt.submit({ text: `Use this:\n${LONG_KEY}`, wait: false, origin: composer })
  await $.turn.complete(turnEnd())
  expect(stored.length > 0).toBe(true)
  for (const value of stored) {
    expect(value).not.toContain('QUJD')
    expect(value).not.toContain('sk-')
  }
  const note = fs.writes.at(-1)?.text ?? ''
  expect(note).toContain('Use this: [redacted]')
  expect(note).not.toContain('QUJD')
})

test('latest.md is rewritten only when its content changes, so a newer summary stays newest (Ruling W)', async ($, on) => {
  const fs = engine(on)
  on('model.complete', () => ({ value: answered('## Last prompt\nShip it.') }))
  on('session.compact', (_, e) => ({ messages: e.messages }))

  await $.prompt.submit({ text: 'Write the notes.', wait: false, origin: composer })
  await $.turn.complete(turnEnd())
  expect(fs.writes.map((w) => w.path)).toEqual([`${DIR}/latest.md`])

  // A summary, then turns that saw nothing new: latest.md is left alone,
  // even as the clock (and so its Updated line) moves on.
  await $.session.compact({ trigger: 'manual', messages })
  await fs.settle()
  await fs.advance(60_000)
  await $.turn.complete(turnEnd())
  await $.turn.complete(turnEnd())
  expect(fs.writes.map((w) => w.path)).toEqual([`${DIR}/latest.md`, `${DIR}/2026-12-03T09-30-00Z.md`])

  // New work: rewritten.
  await $.tool.call({ tool: 'Edit', file_path: `${PROJECT}/src/new.ts`, old_string: 'a', new_string: 'b' })
  await $.turn.complete(turnEnd())
  expect(fs.writes.map((w) => w.path)).toEqual([`${DIR}/latest.md`, `${DIR}/2026-12-03T09-30-00Z.md`, `${DIR}/latest.md`])
  expect(fs.writes.at(-1)?.text).toContain('src/new.ts')
})

const messages: SessionMessage[] = [
  { role: 'user', text: 'Build the handoff notes.', toolUses: [] },
  { role: 'assistant', text: 'Writing note.ts now.', toolUses: [] },
]
const answered = (text: string): ModelCompleteResult => ({
  isAnswered: true,
  text,
  usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
})
const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

test('compaction writes a summary; a failed model call keeps the rolling note', async ($, on) => {
  const fs = engine(on, { [`${DIR}/latest.md`]: '## Last prompt\nBuild the handoff notes.' })
  const asked: { model: string; prompt: string }[] = []
  const replies: ModelCompleteResult[] = [
    answered(`## Last prompt\nBuild notes.\nsecret: ${GITHUB}\n` + 'w'.repeat(2000)),
    { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: zero },
    { isAnswered: false, reason: 'aborted', usage: zero } as ModelCompleteResult,
    answered('   '),
  ]
  on('model.complete', (_, e) => {
    asked.push({ model: e.model, prompt: e.prompt })
    const reply = replies.shift()
    if (!reply) throw new Error('no reply left')
    return { value: reply }
  })
  on('session.compact', (_, e) => ({ messages: e.messages.slice(-1) }))

  const compacted = await $.session.compact({ trigger: 'manual', messages })
  expect(compacted).toEqual({ messages: messages.slice(-1) })
  await fs.settle()
  expect(asked[0]?.model).toBe('haiku')
  expect(asked[0]?.prompt).toContain('Writing note.ts now.')
  expect(asked[0]?.prompt).toContain('Build the handoff notes.')
  expect(fs.writes.map((w) => w.path)).toEqual([`${DIR}/2026-12-03T09-30-00Z.md`])
  const summary = fs.writes[0]?.text ?? ''
  expect(summary.length <= NOTE_MAX).toBe(true)
  expect(summary).toContain('[redacted]')
  expect(summary).not.toContain(GITHUB)

  // An API error, an abort, an empty reply: no summary, latest.md untouched.
  for (let i = 0; i < 3; i++) {
    expect(await $.session.compact({ trigger: 'auto', messages })).toEqual({ messages: messages.slice(-1) })
    await fs.settle()
  }
  expect(asked).toHaveLength(4)
  expect(fs.writes).toHaveLength(1)
  expect(fs.removed).toEqual([])
  expect(fs.files[`${DIR}/latest.md`]).toBe('## Last prompt\nBuild the handoff notes.')

  // A precompute and a subagent's own compaction ask nothing.
  await $.session.compact({ trigger: 'precompute', messages })
  await $.session.compact({ trigger: 'auto', agentId: 'agent-1', messages })
  await fs.settle()
  expect(asked).toHaveLength(4)
})

test('a compaction summary prunes the folder to the newest 10', async ($, on) => {
  const old: Record<string, string> = { [`${DIR}/latest.md`]: 'rolling', [`${DIR}/notes.txt`]: 'not ours' }
  for (let day = 1; day <= 10; day++) old[`${DIR}/${summaryName(Date.UTC(2026, 10, day))}`] = `day ${day}`
  const fs = engine(on, old)
  on('model.complete', () => ({ value: answered('## Last prompt\nShip it.') }))
  on('session.compact', (_, e) => ({ messages: e.messages }))

  await $.session.compact({ trigger: 'auto', messages })
  await fs.settle()
  expect(fs.removed).toEqual([`${DIR}/${summaryName(Date.UTC(2026, 10, 1))}`])
  expect(Object.keys(fs.files).filter((p) => /\dZ\.md$/.test(p))).toHaveLength(10)
  expect(fs.files[`${DIR}/latest.md`]).toBe('rolling')
  expect(fs.files[`${DIR}/notes.txt`]).toBe('not ours')
})
