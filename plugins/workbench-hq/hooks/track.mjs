#!/usr/bin/env node
// Classic-hook fallback for workbench-hq: folds task and agent events into
// $CLAUDE_PLUGIN_DATA/state-<session_id>.json, which scripts/statusline.mjs renders.
// Never breaks a session: any problem exits 0 with nothing on stdout.
import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, statSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_PHASE = 'Tasks'
const LOCK_WAIT_MS = 1500
const LOCK_STALE_MS = 2000
const STATUSES = new Set(['pending', 'in_progress', 'completed'])

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' && v.length > 0 ? v : undefined)

function emptyState() {
  return { phases: [], current: null, agentsRunning: 0, agents: [], agentsAnon: 0, tasks: [], updatedAt: 0 }
}

function loadState(file) {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8'))
    if (isObj(s) && Array.isArray(s.tasks)) {
      return {
        ...emptyState(),
        ...s,
        tasks: s.tasks.filter(isObj),
        agents: Array.isArray(s.agents) ? s.agents.filter((a) => typeof a === 'string') : [],
        agentsAnon: Math.max(0, Number(s.agentsAnon) || 0),
      }
    }
  } catch {}
  return emptyState()
}

function phaseOf(metadata) {
  return isObj(metadata) ? str(metadata.phase) : undefined
}

function upsertTask(state, id, patch) {
  let task = state.tasks.find((t) => t.id === id)
  if (!task) {
    task = { id, subject: patch.subject ?? `Task ${id}`, status: 'pending', phase: DEFAULT_PHASE }
    state.tasks.push(task)
  }
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) task[k] = v
  return task
}

function applyTool(state, input) {
  const ti = isObj(input.tool_input) ? input.tool_input : {}
  const tr = isObj(input.tool_response) ? input.tool_response : {}
  switch (input.tool_name) {
    case 'TaskCreate': {
      const id = str(tr.task?.id) ?? (typeof tr.task?.id === 'number' ? String(tr.task.id) : undefined)
      if (!id) return false
      upsertTask(state, id, {
        subject: str(tr.task?.subject) ?? str(ti.subject),
        activeForm: str(ti.activeForm),
        phase: phaseOf(ti.metadata),
        status: 'pending',
      })
      return true
    }
    case 'TaskUpdate': {
      const id = str(ti.taskId) ?? str(tr.taskId)
      if (!id) return false
      if (ti.status === 'deleted') {
        state.tasks = state.tasks.filter((t) => t.id !== id)
        return true
      }
      upsertTask(state, id, {
        subject: str(ti.subject),
        activeForm: str(ti.activeForm),
        phase: phaseOf(ti.metadata),
        status: STATUSES.has(ti.status) ? ti.status : undefined,
      })
      return true
    }
    case 'TodoWrite': {
      const todos = Array.isArray(tr.newTodos) ? tr.newTodos : Array.isArray(ti.todos) ? ti.todos : null
      if (!todos) return false
      state.tasks = todos.filter(isObj).map((t, i) => ({
        id: `todo-${i + 1}`,
        subject: str(t.content) ?? `Todo ${i + 1}`,
        ...(str(t.activeForm) ? { activeForm: t.activeForm } : {}),
        status: STATUSES.has(t.status) ? t.status : 'pending',
        phase: DEFAULT_PHASE,
      }))
      return true
    }
    default:
      return false
  }
}

function derive(state) {
  const phases = []
  for (const t of state.tasks) {
    let p = phases.find((x) => x.name === t.phase)
    if (!p) phases.push((p = { name: t.phase, done: 0, total: 0 }))
    p.total++
    if (t.status === 'completed') p.done++
  }
  state.phases = phases
  const cur = state.tasks.find((t) => t.status === 'in_progress')
  state.current = cur ? { subject: cur.subject, ...(cur.activeForm ? { activeForm: cur.activeForm } : {}), phase: cur.phase } : null
}

export function applyEvent(state, input) {
  switch (input.hook_event_name) {
    case 'PostToolUse':
      if (!applyTool(state, input)) return false
      break
    case 'SubagentStart':
      if (str(input.agent_id)) {
        if (!state.agents.includes(input.agent_id)) state.agents.push(input.agent_id)
      } else state.agentsAnon += 1
      break
    case 'SubagentStop':
      if (str(input.agent_id)) state.agents = state.agents.filter((a) => a !== input.agent_id)
      else state.agentsAnon = Math.max(0, state.agentsAnon - 1)
      break
    default:
      return false
  }
  derive(state)
  state.agentsRunning = state.agents.length + state.agentsAnon
  state.updatedAt = Date.now()
  return true
}

function sweep(dir, keepName) {
  const now = Date.now()
  for (const name of readdirSync(dir)) {
    if (name === keepName || !/^state-.*(\.json|\.tmp)$/.test(name)) continue
    try {
      if (now - statSync(join(dir, name)).mtimeMs > MAX_AGE_MS) rmSync(join(dir, name), { force: true })
    } catch {}
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// Serialise read-modify-write across parallel hook processes with a mkdir lock.
// Returns false (and does not run fn) if the lock cannot be taken in time.
function withLock(lockDir, fn) {
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      mkdirSync(lockDir)
      break
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > LOCK_STALE_MS) {
          rmSync(lockDir, { recursive: true, force: true })
          continue
        }
      } catch {}
      if (Date.now() >= deadline) {
        process.stderr.write('workbench-hq track: state locked, skipping update\n')
        return false
      }
      sleepSync(5 + Math.floor(Math.random() * 10))
    }
  }
  try {
    fn()
  } finally {
    rmSync(lockDir, { recursive: true, force: true })
  }
  return true
}

function main() {
  const dir = process.env.CLAUDE_PLUGIN_DATA
  if (!dir) return
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const sid = input?.session_id
  if (typeof sid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sid)) return
  const name = `state-${sid}.json`
  const file = join(dir, name)
  mkdirSync(dir, { recursive: true })
  if (!['PostToolUse', 'SubagentStart', 'SubagentStop'].includes(input.hook_event_name)) return
  withLock(`${file}.lock`, () => {
    const state = loadState(file)
    if (!applyEvent(state, input)) return
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state))
    renameSync(tmp, file)
    sweep(dir, name)
  })
}

try {
  main()
} catch (err) {
  process.stderr.write(`workbench-hq track: ${err?.message ?? err}\n`)
}
