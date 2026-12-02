import { atom, update } from 'claude-code'
import type { AgentInfo, Register, SessionUsage, Timer } from 'claude-code'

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

export function usageOf(u: SessionUsage, model: string | undefined): HqUsage {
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

export const register: Register = (on) => {
  let timer: Timer | undefined
  let wasGoing = true // the first tick after a start writes what stands
  let isPolling = false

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

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    timer?.cancel()
    wasGoing = true
    // Each tick lists the agents (cheap) and, while one is going or the last
    // poll saw one, writes the agent rows and the usage. A failure skips the
    // tick and never leaves the timer.
    timer = $.clock.every(POLL_MS, () => {
      if (isPolling) return
      isPolling = true
      void (async () => {
        try {
          const list: AgentInfo[] = await $.agent.list()
          const isGoing = list.some((a) => GOING.has(a.status))
          if (!isGoing && !wasGoing) return
          const [u, model, now] = await Promise.all([
            $.session.usage(),
            $.session.model().catch(() => undefined),
            $.clock.now(),
          ])
          await update($, agentsAtom, () => agentTree(list, now))
          await update($, usageAtom, () => usageOf(u, model))
          wasGoing = isGoing
        } catch {
          // Skip this tick; the next one tries again.
        } finally {
          isPolling = false
        }
      })()
    })
    return started
  }).catch(($, e, next) => next(e))
}
