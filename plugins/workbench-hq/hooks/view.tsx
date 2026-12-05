// The HQ mod's drawing hooks: the band above the prompt (band.tsx), the
// session pane (terminal-pane.tsx; remote-pane.tsx for Desktop, VS Code and
// phones) and the figures added to Claude Code's own agent rows. It reads
// the state the data hooks (register.tsx) keep, and writes only the pane's
// tab and selected agent.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, TextProps } from 'claude-code'

import type { AgentVM, HqTab, HqUsage, Task } from '../types'
import { remoteBand, terminalBand } from './band'
import { MUTED, THEME, bandText, finite, isObj, modelEffort, money, toneOf, tokens } from './common'
import type { Actions, Draw, View } from './common'
import { groupPhases, sparkline } from './model'
import { remotePane } from './remote-pane'
import { terminalPane } from './terminal-pane'

export { bandText } from './common'

// The state this file reads, named here: the mod's scan reads a value's
// plugin, key and shape where the file that reads it spells them. `tasks`,
// `agents` and `usage` are written by register.tsx, which names them too
// (keep the `tasks` shape tag in step); `tab` and `selected` are this file's.
const tasksAtom = atom({ plugin: 'workbench-hq', key: 'tasks' } as const, [], { shape: 'tasks-1' })
const agentsAtom = atom({ plugin: 'workbench-hq', key: 'agents' } as const, [])
const usageAtom = atom({ plugin: 'workbench-hq', key: 'usage' } as const, { costUsd: 0 })
const tabAtom = atom({ plugin: 'workbench-hq', key: 'tab' } as const, 'both')
// The agent the pane has selected: its actions show on it alone.
const selectedAtom = atom({ plugin: 'workbench-hq', key: 'selected' } as const, '')

export const PANE_ID = 'workbench-hq'
const TITLE = 'HQ'

// --- State, read defensively ---------------------------------------------------

// A value an earlier build or a damaged transcript left is drawn as nothing,
// never thrown on: a draw hook must not fail.
function tasksOf(v: unknown): Task[] {
  if (!Array.isArray(v)) return []
  return v.filter(
    (t): t is Task => isObj(t) && typeof t.id === 'string' && typeof t.subject === 'string' && typeof t.phase === 'string',
  )
}

function agentsOf(v: unknown): AgentVM[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((a): a is AgentVM => isObj(a) && typeof a.id === 'string' && typeof a.status === 'string')
    .map((a) => ({
      ...a,
      name: typeof a.name === 'string' ? a.name : a.id,
      label: typeof a.label === 'string' ? a.label : '',
      spark: typeof a.spark === 'string' ? a.spark : '',
      tokens: finite(a.tokens),
      depth: Math.max(0, Math.floor(finite(a.depth))),
    }))
}

function usageOf(v: unknown): HqUsage {
  if (!isObj(v)) return { costUsd: 0 }
  const out: HqUsage = { costUsd: finite(v.costUsd) }
  const num = (k: 'fiveHourPct' | 'weekPct' | 'ctxPct') => {
    const n = v[k]
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = n
  }
  num('fiveHourPct')
  num('weekPct')
  num('ctxPct')
  if (typeof v.model === 'string' && v.model) out.model = v.model
  if (typeof v.effort === 'string' && v.effort) out.effort = v.effort
  return out
}
const tabOf = (v: unknown): HqTab => (v === 'phases' || v === 'agents' ? v : 'both')

async function view($: EngineInterface): Promise<View> {
  const [tasks, agents, usage, tab, selected] = await Promise.all([
    read($, tasksAtom),
    read($, agentsAtom),
    read($, usageAtom),
    read($, tabAtom),
    read($, selectedAtom),
  ])
  return {
    phases: groupPhases(tasksOf(tasks)),
    agents: agentsOf(agents),
    usage: usageOf(usage),
    tab: tabOf(tab),
    selected: typeof selected === 'string' ? selected : '',
  }
}

// --- Hooks -------------------------------------------------------------------------

const openPane = ($: EngineInterface) => $.ui.open({ id: PANE_ID, title: TITLE })

function actions($: EngineInterface): Actions {
  return {
    setTab: (to) => update($, tabAtom, () => to),
    select: (id) => update($, selectedAtom, () => id),
    open: (id) => $.ui.view({ agentId: id }),
    stop: (id) => $.tool.call({ tool: 'TaskStop', task_id: id }),
  }
}

// An engine agent row narrower than these drops the sparkline, then the model.
const ROW_SPARK_MIN = 60
const ROW_MODEL_MIN = 45

/**
 * `/workbench-hq`, run from register.tsx's `session.start` (one per plugin).
 * A mod's command is not namespaced: its name is what the person types.
 */
export async function registerCommand($: EngineInterface): Promise<void> {
  await $.command.register({ name: 'workbench-hq', description: 'Open the HQ pane: phases, tasks and agents' })
}

export const registerView: Register = (on) => {
  on('command.run', { command: 'workbench-hq' }, async ($) => {
    const opened = await openPane($)
    return { text: opened.isPlaced ? 'HQ pane opened.' : 'The HQ pane cannot open here.' }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const v = await view($)
    if (bandText(v.phases, v.usage, v.agents) === null) return next(e)
    const open = () => openPane($)
    if (e.surface === 'terminal') return terminalBand($.ui.resolve(e), v, e.props.bodyColumns, open)
    return remoteBand($.ui.resolve(e), v, e.props.bodyColumns, open)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e, next) => {
    const v = await view($)
    // No clock, no running times: the rest still draws.
    const now = await $.clock.now().catch(() => undefined)
    const d: Draw = { ...v, columns: e.props.bodyColumns, rows: e.viewport?.rows ?? 24, now, act: actions($) }
    if (e.surface === 'terminal') return terminalPane($.ui.resolve(e), d)
    return remotePane($.ui.resolve(e), d)
  }).catch(($, e, next) => next(e))

  // The engine's row, then `model·effort  tokens  sparkline  $cost`, each cut
  // at its end rather than wrapped.
  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    const beneath = await next(e)
    const p = e.props
    if (p.isHidden || p.body === '') return beneath
    const { Box, Text } = $.ui.resolve(e)
    const columns = p.columns ?? Infinity
    const cells: RenderElement[] = []
    const add = (key: string, text: string, props: TextProps = {}) => {
      if (text) {
        cells.push(
          <Text key={key} wrap="truncate-end" {...props}>
            {`  ${text}`}
          </Text>,
        )
      }
    }
    if (columns >= ROW_MODEL_MIN) add('model', modelEffort(p.model, p.effort), { color: MUTED })
    if (finite(p.tokenCount) > 0) add('tokens', tokens(p.tokenCount))
    // The desktop's row is one line of words: no sparkline there.
    if (e.surface !== 'desktop' && columns >= ROW_SPARK_MIN) {
      add('spark', sparkline(p.tokenSamples ?? []), { color: THEME[toneOf(p.status)] })
    }
    if (p.cost) add('cost', money(p.cost.usd), { bold: true })
    return (
      <Box flexDirection="row">
        {beneath}
        {cells}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
