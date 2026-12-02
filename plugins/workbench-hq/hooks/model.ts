// The HQ mod's data model: pure functions from task tool calls and the
// engine's agent list to what the panel draws. No `$`, no I/O.
import type { AgentInfo } from 'claude-code'

import type { AgentVM, Phase, Task, TaskStatus } from '../types'

export const DEFAULT_PHASE = 'Tasks'

export type TaskCall = {
  tool: 'TaskCreate' | 'TaskUpdate' | 'TodoWrite'
  // The tool's arguments as the model wrote them.
  input: unknown
  // The tool's record (`ToolCallResult.result`): TaskCreate's `{ task: { id } }`,
  // TaskUpdate's `{ success }`, TodoWrite's `{ newTodos }`. Read first.
  result?: unknown
  // The result as the model reads it (`ToolCallResult.text`): TaskCreate's id
  // is read from it only when `result` carries none.
  resultText?: string
  // The subagent whose loop made the call; absent for the main loop.
  agentId?: string
  now: number
}

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
const idOf = (v: unknown): string | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' && v.trim() ? v.trim() : undefined
const isStatus = (v: unknown): v is TaskStatus => v === 'pending' || v === 'in_progress' || v === 'completed'

// `metadata.phase`: a name, `null` (the key deleted: back to Tasks), or
// undefined when the call says nothing of it.
function phaseOf(metadata: unknown): string | null | undefined {
  if (!isObj(metadata) || !('phase' in metadata)) return undefined
  if (metadata.phase === null) return null
  return text(metadata.phase)?.trim() ?? null
}

// A status change stamps the times: the first move to in progress starts the
// task, completion ends it, and leaving completed clears the end.
function withStatus(task: Task, status: TaskStatus, now: number): Task {
  const next: Task = { ...task, status }
  if (status === 'in_progress' && next.startedAt === undefined) next.startedAt = now
  if (status === 'completed' && task.status !== 'completed') next.endedAt = now
  if (status !== 'completed') delete next.endedAt
  return next
}

function createdId(call: TaskCall): string | undefined {
  if (isObj(call.result) && isObj(call.result.task)) {
    const id = idOf(call.result.task.id)
    if (id) return id
  }
  return call.resultText ? /#(\d+)/.exec(call.resultText)?.[1] : undefined
}

function create(tasks: Task[], call: TaskCall, input: Obj): Task[] {
  const id = createdId(call)
  if (!id) return tasks
  const saved = isObj(call.result) && isObj(call.result.task) ? text(call.result.task.subject) : undefined
  const subject = saved ?? text(input.subject) ?? `Task ${id}`
  const task: Task = { id, subject, status: 'pending', phase: phaseOf(input.metadata) ?? DEFAULT_PHASE }
  const activeForm = text(input.activeForm)
  if (activeForm) task.activeForm = activeForm
  if (call.agentId) task.agentId = call.agentId
  const at = tasks.findIndex((t) => t.id === id)
  return at < 0 ? [...tasks, task] : tasks.map((t, i) => (i === at ? task : t))
}

function updateTask(tasks: Task[], call: TaskCall, input: Obj): Task[] {
  const id = idOf(input.taskId) ?? (isObj(call.result) ? idOf(call.result.taskId) : undefined)
  if (!id) return tasks
  if (isObj(call.result) && call.result.success === false) return tasks
  if (input.status === 'deleted') return tasks.filter((t) => t.id !== id)

  const at = tasks.findIndex((t) => t.id === id)
  // An id the mod never saw created (a resumed session) joins under Tasks.
  let task: Task = tasks[at] ?? { id, subject: `Task ${id}`, status: 'pending', phase: DEFAULT_PHASE }
  task = { ...task }
  const subject = text(input.subject)
  if (subject) task.subject = subject
  const activeForm = text(input.activeForm)
  if (activeForm) task.activeForm = activeForm
  const phase = phaseOf(input.metadata)
  if (phase !== undefined) task.phase = phase ?? DEFAULT_PHASE
  if (call.agentId) task.agentId = call.agentId
  if (isStatus(input.status)) task = withStatus(task, input.status, call.now)
  return at < 0 ? [...tasks, task] : tasks.map((t, i) => (i === at ? task : t))
}

// TodoWrite sends a loop's whole list each time, and Claude Code keeps one
// list per loop (the main loop's, each subagent's). A write replaces that
// loop's todos alone (ids `todo-<agentId|main>-<n>`) and keeps every other
// loop's and any task the Task tools made. A todo keeps its times by its text.
function todoWrite(tasks: Task[], call: TaskCall, input: Obj): Task[] {
  const list = isObj(call.result) && Array.isArray(call.result.newTodos) ? call.result.newTodos : input.todos
  if (!Array.isArray(list)) return tasks
  const prefix = `todo-${call.agentId ?? 'main'}-`
  const isOwn = (t: Task) => t.id.startsWith('todo-') && t.agentId === call.agentId
  const before = new Map(tasks.filter(isOwn).map((t) => [t.subject, t]))
  const todos = list.filter(isObj).flatMap((todo, i): Task[] => {
    const subject = text(todo.content)
    if (!subject) return []
    const prior = before.get(subject)
    const task: Task = { id: `${prefix}${i + 1}`, subject, status: prior?.status ?? 'pending', phase: DEFAULT_PHASE }
    const activeForm = text(todo.activeForm)
    if (activeForm) task.activeForm = activeForm
    if (call.agentId) task.agentId = call.agentId
    if (prior?.startedAt !== undefined) task.startedAt = prior.startedAt
    if (prior?.endedAt !== undefined) task.endedAt = prior.endedAt
    return [withStatus(task, isStatus(todo.status) ? todo.status : 'pending', call.now)]
  })
  return [...tasks.filter((t) => !isOwn(t)), ...todos]
}

/**
 * Folds one task tool call into the list, returning a new list (the old one
 * is never changed). A call it cannot read leaves the list as it was, and
 * nothing throws: tasks it never saw created and tasks with no
 * `metadata.phase` land in phase "Tasks".
 */
export function applyTaskCall(tasks: Task[], call: TaskCall): Task[] {
  const input = isObj(call.input) ? call.input : {}
  switch (call.tool) {
    case 'TaskCreate':
      return create(tasks, call, input)
    case 'TaskUpdate':
      return updateTask(tasks, call, input)
    case 'TodoWrite':
      return todoWrite(tasks, call, input)
    default:
      return tasks
  }
}

/**
 * The tasks by phase, in the order each phase was first seen. A phase is
 * done when every task is, active when one is in progress or some but not
 * all are done, else pending.
 */
export function groupPhases(tasks: Task[]): Phase[] {
  const phases = new Map<string, Phase>()
  for (const task of tasks) {
    let phase = phases.get(task.phase)
    if (!phase) phases.set(task.phase, (phase = { name: task.phase, done: 0, total: 0, state: 'pending', tasks: [] }))
    phase.tasks.push(task)
    phase.total++
    if (task.status === 'completed') phase.done++
  }
  return [...phases.values()].map((p) => {
    const state =
      p.done === p.total ? 'done' : p.done > 0 || p.tasks.some((t) => t.status === 'in_progress') ? 'active' : 'pending'
    return { ...p, state }
  })
}

const BARS = '▁▂▃▄▅▆▇█'

/** The last `width` samples as bars, scaled to their max (a bad sample is 0). */
export function sparkline(samples: number[], width = 8): string {
  const last = samples.slice(-Math.max(0, width)).map((v) => (Number.isFinite(v) && v > 0 ? v : 0))
  const max = Math.max(0, ...last)
  return last.map((v) => BARS[max > 0 ? Math.round((v / max) * (BARS.length - 1)) : 0]).join('')
}

const FINISHED = new Set(['completed', 'failed', 'killed'])

function toVM(a: AgentInfo, depth: number, now: number): AgentVM {
  const vm: AgentVM = {
    id: a.id,
    depth,
    name: text(a.name) ?? text(a.description) ?? a.type,
    status: a.status,
    label: (a.label ?? '').split('\n')[0]?.trim() ?? '',
    tokens: a.tokenCount ?? 0,
    spark: sparkline(a.tokenSamples ?? []),
    elapsedMs: Math.max(0, now - a.startTime),
  }
  if (a.model) vm.model = a.model
  if (a.effort !== undefined) vm.effort = String(a.effort)
  if (a.cost) vm.costUsd = a.cost.usd
  if (a.contextWindowSize) vm.ctxPct = Math.round((a.tokenCount / a.contextWindowSize) * 100)
  return vm
}

/**
 * The agents as rows, depth-first: each one's children under it, by
 * `parentId` (one whose parent is not listed is a root). Among siblings the
 * ones still going come first, newest first, then the finished, newest first.
 */
export function agentTree(list: AgentInfo[], now: number): AgentVM[] {
  const ids = new Set(list.map((a) => a.id))
  const children = new Map<string | undefined, AgentInfo[]>()
  for (const a of list) {
    const parent = a.parentId !== undefined && ids.has(a.parentId) && a.parentId !== a.id ? a.parentId : undefined
    children.set(parent, [...(children.get(parent) ?? []), a])
  }
  const order = (a: AgentInfo, b: AgentInfo) =>
    Number(FINISHED.has(a.status)) - Number(FINISHED.has(b.status)) || b.startTime - a.startTime
  const rows: AgentVM[] = []
  const seen = new Set<string>()
  const walk = (parent: string | undefined, depth: number) => {
    for (const a of [...(children.get(parent) ?? [])].sort(order)) {
      if (seen.has(a.id)) continue
      seen.add(a.id)
      rows.push(toVM(a, depth, now))
      walk(a.id, depth + 1)
    }
  }
  walk(undefined, 0)
  return rows
}

/**
 * Spend per model, largest first: each subagent's own cost under its model
 * (an `AgentVM` fits), and the main loop's under `main.model`.
 * `main.sessionUsd` is the session's total (`$.session.usage().cost.usd`,
 * which holds the subagents' share), so the main loop's own share is what is
 * left of it once theirs is taken out. All figures are estimates. Models with
 * nothing spent are left out.
 */
export function spendByModel(
  list: readonly { model?: string; costUsd?: number }[],
  main: { model: string; sessionUsd: number },
): { model: string; costUsd: number }[] {
  const by = new Map<string, number>()
  let agents = 0
  for (const a of list) {
    const usd = a.costUsd
    if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) continue
    const model = a.model ?? 'unknown'
    by.set(model, (by.get(model) ?? 0) + usd)
    agents += usd
  }
  const own = Math.max(0, (Number.isFinite(main.sessionUsd) ? main.sessionUsd : 0) - agents)
  if (own > 0) by.set(main.model, (by.get(main.model) ?? 0) + own)
  return [...by].map(([model, costUsd]) => ({ model, costUsd })).sort((a, b) => b.costUsd - a.costUsd)
}
