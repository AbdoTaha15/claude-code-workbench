import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { MemoryWork } from '../types'
import {
  applyTaskCall,
  cleanSummary,
  handoffDir,
  isSameNote,
  relativeTo,
  rememberFile,
  renderRollingNote,
  summariesToPrune,
  summaryName,
  scrub,
  summaryPrompt,
} from './note'

// What the session did, for the rolling note (types/index.d.ts). It comes back
// with the transcript, so a resumed session's next note still holds it. Bump
// the tag when MemoryWork's fields change.
export const workAtom = atom(
  { plugin: 'workbench-memory', key: 'work' } as const,
  { prompt: '', tasks: [], files: [] },
  { shape: 'work-1' },
)

// Prompts a person sent: not a notification, a peer's message or a loop.
const PERSON = new Set(['composer', 'bridge', 'sdk', 'unclassified'])
const PROMPT_KEEP = 1000

type Where = { data: string; root: string }

// The plugin's data folder and the project directory the notes are filed
// under. The project is CLAUDE_PROJECT_DIR, the directory the session started
// in: what the next session's SessionStart hook reads as `cwd` at startup, so
// the writer and the reader agree on the folder. `$.session.root()` moves with /cd and worktrees, so it is only
// the fallback.
async function where($: EngineInterface): Promise<Where | undefined> {
  const env = await $.process.hookEnv()
  const data = env.CLAUDE_PLUGIN_DATA
  if (!data) return undefined
  const root = env.CLAUDE_PROJECT_DIR || (await $.session.root())
  return root ? { data, root } : undefined
}

async function writeLatest($: EngineInterface): Promise<void> {
  const work: MemoryWork = await read($, workAtom)
  if (!work.prompt && work.tasks.length === 0 && work.files.length === 0) return
  const at = await where($)
  if (!at) return
  const [copy, now] = await Promise.all([$.vcs.detect({ path: at.root }).catch(() => null), $.clock.now()])
  const note = renderRollingNote({
    prompt: work.prompt,
    tasks: work.tasks,
    files: [...work.files].reverse().map((f) => relativeTo(at.root, f)),
    branch: copy?.branch ?? null,
    now,
  })
  // Only a note that says something new is written: an unchanged
  // turn keeps latest.md's time, so a newer summary or /handoff note stays the
  // newest file and is the one injected.
  const path = `${handoffDir(at.data, at.root)}/latest.md`
  const prior = await $.fs.read(path).catch(() => undefined)
  if (prior !== undefined && isSameNote(prior, note)) return
  await $.fs.write(path, note)
}

// The Haiku summary at compaction. Any failure, abort or empty reply writes
// nothing, and latest.md stays as it was.
async function writeSummary($: EngineInterface, messages: readonly { role: string; text: string }[]): Promise<void> {
  const at = await where($)
  if (!at) return
  const dir = handoffDir(at.data, at.root)
  const latest = await $.fs.read(`${dir}/latest.md`).catch(() => '')
  const reply = await $.model.complete({
    model: 'haiku',
    prompt: summaryPrompt(messages, latest),
    maxTokens: 800,
    timeoutMs: 60_000,
  })
  if (!reply.isAnswered) return
  const note = cleanSummary(reply.text)
  if (!note) return
  await $.fs.write(`${dir}/${summaryName(await $.clock.now())}`, note)
  const names = (await $.fs.list(dir)).filter((entry) => entry.kind === 'file').map((entry) => entry.name)
  for (const name of summariesToPrune(names)) await $.fs.remove(`${dir}/${name}`).catch(() => undefined)
}

export const register: Register = (on) => {
  // The person's last prompt, as it entered the session.
  on('prompt.submit', async ($, e, next) => {
    const entered = await next(e)
    if (entered.drop !== undefined || e.command || e.isMeta || !PERSON.has(e.origin.kind)) return entered
    // Scrubbed whole, then cut: a cut can leave a key with no END line, or a
    // token too short for its pattern.
    const prompt = scrub(entered.text).slice(0, PROMPT_KEEP)
    await update($, workAtom, (work) => ({ ...work, prompt }), { lasts: 'transcript' }).catch(() => undefined)
    return entered
  }).catch(($, e, next) => next(e))

  // Files edited, by any loop.
  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    const path = e.tool === 'NotebookEdit' ? e.notebook_path : e.tool === 'Edit' || e.tool === 'Write' ? e.file_path : undefined
    if (typeof path === 'string' && path) {
      await update($, workAtom, (work) => ({ ...work, files: rememberFile(work.files, path) }), { lasts: 'transcript' }).catch(() => undefined)
    }
    return ran
  }).catch(($, e, next) => next(e))

  // Tasks, from the task tools. Each plugin parses them itself: plugins stay self-contained.
  on('tool.call', { tool: ['TaskCreate', 'TaskUpdate', 'TodoWrite'] }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    const tool = e.tool
    if (tool !== 'TaskCreate' && tool !== 'TaskUpdate' && tool !== 'TodoWrite') return ran
    const call = { tool, input: e, result: ran.result, resultText: ran.text, agentId: e.agentId }
    await update($, workAtom, (work) => ({ ...work, tasks: applyTaskCall(work.tasks, call) }), { lasts: 'transcript' }).catch(() => undefined)
    return ran
  }).catch(($, e, next) => next(e))

  // The rolling note, after each main-loop turn.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) await writeLatest($).catch(() => undefined)
    return done
  }).catch(($, e, next) => next(e))

  // A summary beside it when the main conversation compacts. Not awaited: the
  // compaction goes on unchanged and never waits on the summarizer.
  on('session.compact', async ($, e, next) => {
    if (e.agentId === undefined && e.trigger !== 'precompute') void writeSummary($, e.messages).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))
}
