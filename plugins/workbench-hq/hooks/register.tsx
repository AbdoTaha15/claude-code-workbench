import { atom, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register, SessionUsage, Timer } from 'claude-code'

import type { HqUsage } from '../types'
import { agentTree, applyTaskCall } from './model'

// The panel's state (types/index.d.ts). Bump the `tasks` tag when Task's fields
// change: what an earlier version kept with the transcript then reads as empty.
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
    await update($, usageAtom, () => usageOf(u, model))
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

export const register: Register = (on) => {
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
    // One look, not a poll: agents a resumed session already runs, and a first
    // reading for the usage tiles.
    const [list, u, model] = await Promise.all([
      $.agent.list().catch(() => [] as AgentInfo[]),
      $.session.usage().catch(() => undefined),
      $.session.model().catch(() => undefined),
    ])
    if (u) await update($, usageAtom, () => usageOf(u, model))
    if (list.some((a) => GOING.has(a.status))) startPolling($)
    return started
  }).catch(($, e, next) => next(e))

  // The usage figures, pushed after each main-thread turn and when a rate
  // limit moves: the tiles stay fresh with no agent running.
  on('session.measure', async ($, e, next) => {
    const measured = await next(e)
    const model = await $.session.model().catch(() => undefined)
    await update($, usageAtom, () => usageOf(e, model))
    return measured
  }).catch(($, e, next) => next(e))
}
