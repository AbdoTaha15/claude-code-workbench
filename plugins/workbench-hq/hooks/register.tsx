import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register, SessionUsage, Timer } from 'claude-code'

import type { HqUsage } from '../types'
import { demoState } from './demo'
import { agentTree, applyTaskCall } from './model'
import { registerCommand, registerView } from './view'

// The panel's state (types/index.d.ts). Bump the `tasks` tag when Task's fields
// change: what an earlier version kept with the transcript then reads as empty.
// view.tsx names the same atoms again (its reads must spell them): change both.
export const tasksAtom = atom({ plugin: 'workbench-hq', key: 'tasks' } as const, [], { shape: 'tasks-1' })
export const tabAtom = atom({ plugin: 'workbench-hq', key: 'tab' } as const, 'both')
export const agentsAtom = atom({ plugin: 'workbench-hq', key: 'agents' } as const, [])
export const usageAtom = atom({ plugin: 'workbench-hq', key: 'usage' } as const, { costUsd: 0 })

const POLL_MS = 5000
// An agent still going; a teammate that waits for a message (`idle`) is not.
const GOING = new Set<string>(['pending', 'running', 'waiting'])

type Usage = Pick<SessionUsage, 'context' | 'rateLimits' | 'cost'>

// What the panel's usage tiles show: `$.session.usage()`'s figures, or the
// same figures as `session.measure` pushes them.
export function usageOf(u: Usage, model: string | undefined): HqUsage {
  const limit = (kind: string) => u.rateLimits.find((r) => r.kind === kind)?.percentUsed
  const out: HqUsage = { costUsd: u.cost?.usd ?? 0 }
  const fiveHourPct = limit('five_hour')
  const weekPct = limit('seven_day')
  if (fiveHourPct !== undefined) out.fiveHourPct = fiveHourPct
  if (weekPct !== undefined) out.weekPct = weekPct
  if (model) out.model = model
  if (u.context.percent !== undefined) out.ctxPct = u.context.percent
  return out
}

// The agent poll runs only while a subagent does (global budget): a spawn,
// a SendMessage that wakes an agent, or an agent already running at
// session.start starts it; the first poll that finds none running writes that
// last state and stops it. Module state: a reload ends the plugin's timers too.
let timer: Timer | undefined
let isPolling = false
// Set by a spawn or SendMessage while a timer runs: the tick in flight may
// hold a list taken before that agent began, so it must not stop the poll.
let isRearmed = false

// The main loop's effort, which only turn.step tells. Usage writes
// keep it: the poll and session.measure know nothing of it.
const keepEffort = (next: HqUsage, prev: HqUsage): HqUsage =>
  prev.effort !== undefined && next.effort === undefined ? { ...next, effort: prev.effort } : next

// Writes the main loop's effort when the stored value differs. The stored
// value decides, not a copy here: /clear, /resume and /branch put usage back
// to its default with no session.start, and the next step must write again.
async function recordEffort($: EngineInterface, effort: string): Promise<void> {
  if ((await read($, usageAtom)).effort === effort) return
  await update($, usageAtom, (prev) => (prev.effort === effort ? prev : { ...prev, effort }))
}

async function tick($: EngineInterface): Promise<void> {
  if (isPolling) return
  isPolling = true
  isRearmed = false
  try {
    const list: AgentInfo[] = await $.agent.list()
    const [u, model, now] = await Promise.all([
      $.session.usage(),
      $.session.model().catch(() => undefined),
      $.clock.now(),
    ])
    await update($, agentsAtom, () => agentTree(list, now))
    await update($, usageAtom, (prev) => keepEffort(usageOf(u, model), prev))
    if (!list.some((a) => GOING.has(a.status)) && !isRearmed) {
      timer?.cancel()
      timer = undefined
    }
  } catch {
    // Skip this tick; the next one tries again.
  } finally {
    isPolling = false
  }
}

// Never a second timer while one runs; one running is kept past its next tick.
function startPolling($: EngineInterface): void {
  if (timer) {
    isRearmed = true
    return
  }
  timer = $.clock.every(POLL_MS, () => void tick($))
}

export const register: Register = (on, options) => {
  // Development only (userConfig `demo_data`, off by default): sample state
  // like the design mockups, so the drawing can be checked with no subagents.
  // The real usage figures then leave the sample alone.
  const isDemo = options.demo_data === true

  on('tool.call', { tool: ['TaskCreate', 'TaskUpdate', 'TodoWrite'] }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    const tool = e.tool
    if (tool !== 'TaskCreate' && tool !== 'TaskUpdate' && tool !== 'TodoWrite') return ran
    const now = await $.clock.now()
    await update(
      $,
      tasksAtom,
      (list) => applyTaskCall(list, { tool, input: e, result: ran.result, resultText: ran.text, agentId: e.agentId, now }),
      { lasts: 'transcript' },
    )
    return ran
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    if (spawned.deny === undefined) startPolling($)
    return spawned
  }).catch(($, e, next) => next(e))

  // An agent woken again by a message runs once more.
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) startPolling($)
    return ran
  }).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // `/workbench-hq`, which opens the pane; a refusal costs the command alone.
    await registerCommand($).catch(() => undefined)
    // One look, not a poll: agents a resumed session already runs, and a first
    // reading for the usage tiles.
    const [list, u, model] = await Promise.all([
      $.agent.list().catch(() => [] as AgentInfo[]),
      $.session.usage().catch(() => undefined),
      $.session.model().catch(() => undefined),
    ])
    if (isDemo) {
      const demo = demoState(await $.clock.now())
      await update($, tasksAtom, () => demo.tasks)
      await update($, agentsAtom, () => demo.agents)
      await update($, usageAtom, () => demo.usage)
      return started
    }
    if (u) await update($, usageAtom, (prev) => keepEffort(usageOf(u, model), prev))
    if (list.some((a) => GOING.has(a.status))) startPolling($)
    return started
  }).catch(($, e, next) => next(e))

  // The usage figures, pushed after each main-thread turn and when a rate
  // limit moves: the tiles stay fresh with no agent running.
  on('session.measure', async ($, e, next) => {
    const measured = await next(e)
    if (isDemo) return measured
    const model = await $.session.model().catch(() => undefined)
    await update($, usageAtom, (prev) => keepEffort(usageOf(e, model), prev))
    return measured
  }).catch(($, e, next) => next(e))

  // The main row's effort: read from each main-loop model step, never changed.
  // Neither the read nor the write is awaited, so the request is not held.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined && e.effort !== undefined) {
      void recordEffort($, String(e.effort)).catch(() => undefined)
    }
    return yield* next(e)
  }).catch(async function* ($, e, next) {
    return yield* next(e)
  })

  // The band, the pane and the agent rows.
  registerView(on, options)
}
