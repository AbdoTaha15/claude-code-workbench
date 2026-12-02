// The handoff note: pure functions from what the session did to the text the
// next session reads. No `$`, no I/O. lib/handoff.mjs holds the Node side's
// copies of projectSlug, scrub, capNote and the summary names (Ruling C): the
// tests pin both to the same values.
import type { NoteTask, TaskStatus } from '../types'

export const NOTE_MAX = 1200
export const PROMPT_MAX = 300
export const FILES_MAX = 15
export const KEEP_SUMMARIES = 10
export const DEFAULT_PHASE = 'Tasks'

/**
 * The project's folder name under `handoff/`: the directory with every `/`
 * (and `\` and `:`, for Windows paths) turned into `-`, leading `-` dropped.
 */
export function projectSlug(root: string): string {
  const trimmed = root.length > 1 ? root.replace(/[\\/]+$/, '') : root
  const slug = trimmed.replace(/[\\/:]/g, '-').replace(/^-+/, '')
  return slug === '' || slug === '.' || slug === '..' ? 'root' : slug
}

/** Where a project's notes live: `<data>/handoff/<slug>`. */
export function handoffDir(data: string, root: string): string {
  return `${data.replace(/[\\/]+$/, '')}/handoff/${projectSlug(root)}`
}

const SECRETS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /AKIA[0-9A-Z]{16}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /gh[pousr]_[A-Za-z0-9]{30,}/g,
  /xox[abposr]-[A-Za-z0-9-]{10,}/g,
  /(password|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi,
]

/** Replaces anything that looks like a key, a token or a password with `[redacted]`. */
export function scrub(text: string): string {
  return SECRETS.reduce((out, re) => out.replace(re, '[redacted]'), text)
}

/** Cuts a note to `max` characters, the last one an ellipsis when cut. */
export function capNote(text: string, max = NOTE_MAX): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`
}

const stamp = (now: number) => {
  const iso = new Date(now).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

const LABEL: Readonly<Record<string, string>> = { in_progress: 'in progress', pending: 'pending' }

export type RollingNoteInput = {
  prompt: string
  tasks: { subject: string; status: string; phase: string }[]
  files: string[]
  branch: string | null
  now: number
}

/**
 * The rolling note: `Last prompt` (its first 300 characters), `Open tasks` by
 * phase, `Files edited` (at most 15, in the order given) and `Branch`,
 * scrubbed and within 1,200 characters. Long lists shrink, with a `(+N more)`
 * line, before anything is cut.
 */
export function renderRollingNote(input: RollingNoteInput): string {
  const prompt = oneLine(scrub(input.prompt), PROMPT_MAX)
  // Open tasks, grouped by phase in the order each phase is first seen (done
  // tasks included, so the phases keep the order the work had).
  const phases = new Map<string, string[]>()
  for (const t of input.tasks) {
    const phase = oneLine(scrub(t.phase), 60) || DEFAULT_PHASE
    const lines = phases.get(phase) ?? []
    phases.set(phase, lines)
    if (t.status === 'completed') continue
    lines.push(`- ${oneLine(scrub(t.subject), 120)} (${LABEL[t.status] ?? oneLine(t.status, 20)})`)
  }
  const tasks = [...phases].flatMap(([phase, lines]) => lines.map((line) => ({ phase, line })))
  const files = input.files.map((f) => oneLine(scrub(f), 160)).filter(Boolean)
  const branch = input.branch ? oneLine(scrub(input.branch), 100) : ''

  const render = (taskLimit: number, fileLimit: number) => {
    const out = [`Updated ${stamp(input.now)}`, '', '## Last prompt', prompt || '(none)', '', '## Open tasks']
    let last: string | undefined
    for (const t of tasks.slice(0, taskLimit)) {
      if (t.phase !== last) out.push(`### ${t.phase}`)
      out.push(t.line)
      last = t.phase
    }
    if (tasks.length === 0) out.push('(none)')
    else if (taskLimit < tasks.length) out.push(`(+${tasks.length - taskLimit} more)`)
    out.push('', '## Files edited')
    const shown = files.slice(0, Math.min(FILES_MAX, fileLimit))
    out.push(...shown.map((f) => `- ${f}`))
    if (files.length === 0) out.push('(none)')
    else if (shown.length < files.length) out.push(`(+${files.length - shown.length} more)`)
    out.push('', '## Branch', branch || '(none)')
    return out.join('\n')
  }

  let taskLimit = tasks.length
  let fileLimit = Math.min(FILES_MAX, files.length)
  let note = render(taskLimit, fileLimit)
  while (note.length > NOTE_MAX && (taskLimit > 0 || fileLimit > 0)) {
    if (fileLimit > taskLimit || taskLimit === 0) fileLimit--
    else taskLimit--
    note = render(taskLimit, fileLimit)
  }
  return capNote(scrub(note))
}

/** A summary's file name: the time as ISO 8601 to the second, `:` as `-`. */
export function summaryName(now: number): string {
  return `${new Date(now).toISOString().slice(0, 19).replace(/:/g, '-')}Z.md`
}

const SUMMARY_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.md$/

/** The summaries past the newest `keep`, oldest last; other names are never listed. */
export function summariesToPrune(names: readonly string[], keep = KEEP_SUMMARIES): string[] {
  return names
    .filter((n) => SUMMARY_NAME.test(n))
    .sort()
    .reverse()
    .slice(keep)
}

/** A path inside the project as relative to it; any other as given. */
export function relativeTo(root: string, path: string): string {
  const base = root.replace(/[\\/]+$/, '')
  if (base && (path.startsWith(`${base}/`) || path.startsWith(`${base}\\`))) return path.slice(base.length + 1)
  return path
}

/** Adds an edited file: most recent last, each once, the newest 15 kept. */
export function rememberFile(files: readonly string[], path: string): string[] {
  return [...files.filter((f) => f !== path), path].slice(-FILES_MAX)
}

// --- Task tool calls ------------------------------------------------------------

export type TaskCall = {
  tool: 'TaskCreate' | 'TaskUpdate' | 'TodoWrite'
  input: unknown
  result?: unknown
  resultText?: string
  agentId?: string
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const idOf = (v: unknown): string | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? String(v) : text(v)
const isStatus = (v: unknown): v is TaskStatus => v === 'pending' || v === 'in_progress' || v === 'completed'
const phaseOf = (metadata: unknown): string | null | undefined =>
  !isObj(metadata) || !('phase' in metadata) ? undefined : (text(metadata.phase) ?? null)

/**
 * Folds one task tool call into the list (a copy). A call it cannot read
 * leaves the list as it was; tasks with no `metadata.phase` and ids it never
 * saw created land in "Tasks". TodoWrite replaces its own loop's todos alone.
 */
export function applyTaskCall(tasks: NoteTask[], call: TaskCall): NoteTask[] {
  const input = isObj(call.input) ? call.input : {}
  const result = isObj(call.result) ? call.result : {}
  const own = (t: NoteTask): NoteTask => (call.agentId ? { ...t, agentId: call.agentId } : t)
  if (call.tool === 'TaskCreate') {
    const saved = isObj(result.task) ? result.task : {}
    const id = idOf(saved.id) ?? (call.resultText ? /#(\d+)/.exec(call.resultText)?.[1] : undefined)
    if (!id) return tasks
    const task = own({ id, subject: text(saved.subject) ?? text(input.subject) ?? `Task ${id}`, status: 'pending', phase: phaseOf(input.metadata) ?? DEFAULT_PHASE })
    return [...tasks.filter((t) => t.id !== id), task]
  }
  if (call.tool === 'TaskUpdate') {
    const id = idOf(input.taskId) ?? idOf(result.taskId)
    if (!id || result.success === false) return tasks
    if (input.status === 'deleted') return tasks.filter((t) => t.id !== id)
    const prior = tasks.find((t) => t.id === id) ?? { id, subject: `Task ${id}`, status: 'pending' as const, phase: DEFAULT_PHASE }
    const phase = phaseOf(input.metadata)
    const task: NoteTask = {
      ...prior,
      subject: text(input.subject) ?? prior.subject,
      status: isStatus(input.status) ? input.status : prior.status,
      phase: phase === undefined ? prior.phase : (phase ?? DEFAULT_PHASE),
    }
    return tasks.some((t) => t.id === id) ? tasks.map((t) => (t.id === id ? task : t)) : [...tasks, task]
  }
  if (call.tool === 'TodoWrite') {
    const list = Array.isArray(result.newTodos) ? result.newTodos : input.todos
    if (!Array.isArray(list)) return tasks
    const prefix = `todo-${call.agentId ?? 'main'}-`
    const todos = list.filter(isObj).flatMap((todo, i): NoteTask[] => {
      const subject = text(todo.content)
      if (!subject) return []
      return [own({ id: `${prefix}${i + 1}`, subject, status: isStatus(todo.status) ? todo.status : 'pending', phase: DEFAULT_PHASE })]
    })
    return [...tasks.filter((t) => !t.id.startsWith(prefix)), ...todos]
  }
  return tasks
}

// --- The compaction summary -----------------------------------------------------

const INSTRUCTIONS = [
  'Write a handoff note for the next Claude Code session in this project.',
  'At most 1,200 characters, Markdown, these sections in this order and nothing else:',
  '"## Last prompt" (what the person last asked), "## Open tasks" (unfinished ones, by phase),',
  '"## Files edited", "## Branch". Be concrete and terse.',
  'Never copy secrets, tokens, passwords or keys.',
].join('\n')

const EXCERPT_MAX = 12_000

/**
 * What the summarizer is asked: the instructions, the rolling note and the
 * conversation's last messages (newest kept first, each cut short), scrubbed.
 */
export function summaryPrompt(messages: readonly { role: string; text: string }[], latest: string): string {
  const lines: string[] = []
  let size = 0
  for (const m of [...messages].reverse()) {
    const body = oneLine(m.text, 800)
    if (!body) continue
    const line = `${m.role}: ${body}`
    if (size + line.length > EXCERPT_MAX) break
    lines.unshift(line)
    size += line.length + 1
  }
  const parts = [
    INSTRUCTIONS,
    `Rolling note:\n${latest.trim() || '(none)'}`,
    `Last messages, oldest first:\n${lines.join('\n') || '(none)'}`,
  ]
  return scrub(parts.join('\n\n'))
}

/** The summarizer's reply as a note: trimmed, scrubbed, capped; '' when empty. */
export function cleanSummary(reply: string): string {
  const trimmed = reply.trim()
  return trimmed ? capNote(scrub(trimmed)) : ''
}
