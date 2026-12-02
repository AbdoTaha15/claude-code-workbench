// The HQ mod's drawing: the band above the prompt, the session pane and the
// figures added to Claude Code's own agent rows. It reads the state the data
// hooks (register.tsx) keep and writes only the pane's tab.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentVM, HqTab, HqUsage, Phase, Task } from '../types'
import { groupPhases, sparkline, spendByModel } from './model'

// The state register.tsx keeps, named again here: the mod's scan reads a
// value's plugin, key and shape where the file that reads it spells them.
// Keep each in step with register.tsx (the `tasks` shape tag above all).
const tasksAtom = atom({ plugin: 'workbench-hq', key: 'tasks' } as const, [], { shape: 'tasks-1' })
const tabAtom = atom({ plugin: 'workbench-hq', key: 'tab' } as const, 'both')
const agentsAtom = atom({ plugin: 'workbench-hq', key: 'agents' } as const, [])
const usageAtom = atom({ plugin: 'workbench-hq', key: 'usage' } as const, { costUsd: 0 })

export const PANE_ID = 'workbench-hq'
const TITLE = 'HQ'

// An agent still going (as the poll reads it); the finished ones.
const GOING = new Set(['pending', 'running', 'waiting'])
const FAILED = new Set(['failed', 'killed'])

// --- Text --------------------------------------------------------------------

/** The text cut to `columns` cells, its last one an ellipsis when cut. */
export function fit(text: string, columns: number): string {
  const cells = [...text]
  const room = Math.max(0, Math.floor(columns))
  if (cells.length <= room) return text
  return room === 0 ? '' : `${cells.slice(0, room - 1).join('')}…`
}

const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const money = (usd: unknown) => `$${finite(usd).toFixed(2)}`
const pct = (v: number) => `${Math.round(v)}%`

function tokens(n: unknown): string {
  const v = Math.max(0, finite(n))
  if (v < 1_000) return String(Math.round(v))
  if (v < 1_000_000) return `${(v / 1_000).toFixed(1)}k`
  return `${(v / 1_000_000).toFixed(1)}M`
}

/** `45s`, `1m12s`, `2h05m`. */
function duration(ms: number): string {
  const s = Math.max(0, Math.floor(finite(ms) / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${pad(s % 60)}s`
  return `${Math.floor(s / 3600)}h${pad(Math.floor(s / 60) % 60)}m`
}

const short = (model: string) => model.replace(/^claude-/, '')

function modelEffort(model: string | undefined, effort: unknown): string {
  const e = typeof effort === 'number' || typeof effort === 'string' ? String(effort) : ''
  return [model ? short(model) : '', e].filter(Boolean).join('·')
}

const glyph = (status: string) => (GOING.has(status) ? '●' : status === 'completed' ? '✓' : FAILED.has(status) ? '✗' : '○')

// --- State, read defensively ---------------------------------------------------

type View = { phases: Phase[]; agents: AgentVM[]; usage: HqUsage; tab: HqTab }

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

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
  return v.filter((a): a is AgentVM => isObj(a) && typeof a.id === 'string' && typeof a.status === 'string')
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
  const [tasks, agents, usage, tab] = await Promise.all([
    read($, tasksAtom),
    read($, agentsAtom),
    read($, usageAtom),
    read($, tabAtom),
  ])
  return { phases: groupPhases(tasksOf(tasks)), agents: agentsOf(agents), usage: usageOf(usage), tab: tabOf(tab) }
}

// --- The band ------------------------------------------------------------------

// The phase the session is in: the first active one, else the first not
// started, else (all done) the last.
function currentPhase(phases: Phase[]): number {
  const active = phases.findIndex((p) => p.state === 'active')
  if (active >= 0) return active
  const pending = phases.findIndex((p) => p.state === 'pending')
  return pending >= 0 ? pending : phases.length - 1
}

function activeTask(phases: Phase[], at: number): Task | undefined {
  const inPhase = phases[at]?.tasks.find((t) => t.status === 'in_progress')
  return inPhase ?? phases.flatMap((p) => p.tasks).find((t) => t.status === 'in_progress')
}

const BAR = 5

/**
 * The band's one line, e.g.
 * `Phase 3/5 Mockups ▓▓▓░░ 6/13 · now: Building desktop pane · ● 2 running ✓ 1 · $5.02 · 5h 34%`;
 * null when there are no tasks and no agents.
 */
export function bandText(phases: Phase[], usage: HqUsage, agents: AgentVM[]): string | null {
  if (phases.length === 0 && agents.length === 0) return null
  const parts: string[] = []
  if (phases.length > 0) {
    const at = currentPhase(phases)
    const done = phases.reduce((n, p) => n + p.done, 0)
    const total = phases.reduce((n, p) => n + p.total, 0)
    const filled = Math.round(((at + 1) / phases.length) * BAR)
    const bar = '▓'.repeat(filled) + '░'.repeat(BAR - filled)
    parts.push(`Phase ${at + 1}/${phases.length} ${phases[at]?.name ?? ''} ${bar} ${done}/${total}`)
    const now = activeTask(phases, at)
    if (now) parts.push(`now: ${now.activeForm ?? now.subject}`)
  }
  const count = (f: (a: AgentVM) => boolean) => agents.filter(f).length
  const running = count((a) => GOING.has(a.status))
  const completed = count((a) => a.status === 'completed')
  const failed = count((a) => FAILED.has(a.status))
  const crew = [running ? `● ${running} running` : '', completed ? `✓ ${completed}` : '', failed ? `✗ ${failed}` : '']
  if (crew.some(Boolean)) parts.push(crew.filter(Boolean).join(' '))
  parts.push(money(usage.costUsd))
  if (usage.fiveHourPct !== undefined) parts.push(`5h ${pct(usage.fiveHourPct)}`)
  return parts.join(' · ')
}

// --- The pane's lines ------------------------------------------------------------

// One line of the pane: its text, already cut to the body, and how it looks.
type Line = { text: string; bold?: true; dim?: true }

function phaseLines(phases: Phase[], agents: AgentVM[], now: number | undefined): Line[] {
  if (phases.length === 0) return [{ text: 'No tasks yet.', dim: true }]
  const names = new Map(agents.map((a) => [a.id, a.name]))
  const lines: Line[] = []
  for (const phase of phases) {
    const count = `${phase.done}/${phase.total}`
    if (phase.state === 'done') {
      // Done phases stay collapsed.
      lines.push({ text: `✓ ${phase.name} ${count}`, dim: true })
      continue
    }
    lines.push(
      phase.state === 'active'
        ? { text: `▾ ${phase.name} ${count} · active`, bold: true }
        : { text: `○ ${phase.name} ${count}` },
    )
    for (const task of phase.tasks) {
      const isActive = task.status === 'in_progress'
      const words = [isActive ? (task.activeForm ?? task.subject) : task.subject]
      const who = task.agentId ? names.get(task.agentId) : undefined
      if (isActive && who) words.push(who)
      if (task.startedAt !== undefined) {
        if (isActive && now !== undefined) words.push(duration(now - task.startedAt))
        else if (task.endedAt !== undefined) words.push(duration(task.endedAt - task.startedAt))
      }
      const mark = isActive ? '●' : task.status === 'completed' ? '✓' : '○'
      const line: Line = { text: `  ${mark} ${words.join(' · ')}` }
      if (isActive) line.bold = true
      if (task.status === 'completed') line.dim = true
      lines.push(line)
    }
  }
  return lines
}

function agentLine(a: AgentVM): string {
  const going = GOING.has(a.status)
  const parts = [
    `${'  '.repeat(Math.max(0, a.depth))}${glyph(a.status)} ${a.name}`,
    modelEffort(a.model, a.effort),
    // A finished agent's age keeps growing in the poll: none is shown for it.
    going ? duration(a.elapsedMs) : '',
    a.spark,
    tokens(a.tokens),
    a.costUsd !== undefined ? money(a.costUsd) : '',
  ]
  return parts.filter(Boolean).join('  ')
}

// --- Hooks -------------------------------------------------------------------------

const openPane = ($: EngineInterface) => $.ui.open({ id: PANE_ID, title: TITLE })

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
    const { phases, agents, usage } = await view($)
    const text = bandText(phases, usage, agents)
    if (text === null) return next(e)
    const { Button, Text } = $.ui.resolve(e)
    return (
      <Button key="open" label="Open HQ" plain onPress={() => openPane($)}>
        <Text wrap="truncate-end">{fit(text, e.props.bodyColumns)}</Text>
      </Button>
    )
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e, next) => {
    const { phases, agents, usage, tab } = await view($)
    // No clock, no running times: the rest still draws.
    const now = await $.clock.now().catch(() => undefined)
    const columns = e.props.bodyColumns
    const { Box, Button, Text } = $.ui.resolve(e)
    const draw = (line: Line) => (
      <Text wrap="truncate-end" bold={line.bold ?? false} dimColor={line.dim ?? false}>
        {fit(line.text, columns)}
      </Text>
    )
    const setTab = (to: HqTab) => update($, tabAtom, () => to)
    const tabButton = (key: HqTab, label: string, hotkey: string) => (
      <Button key={`tab-${key}`} label={label} hotkey={hotkey} plain dimColor={tab !== key} onPress={() => setTab(key)} />
    )

    // The room the body has: the surface's rows less the frame and tab row.
    let room = Math.max(1, (e.viewport?.rows ?? 24) - 4) - 1
    const body: ReturnType<typeof draw>[] = []

    if (tab !== 'agents') {
      for (const line of phaseLines(phases, agents, now)) body.push(draw(line))
      room -= body.length
    }

    if (tab !== 'phases') {
      const tiles = [`${money(usage.costUsd)} session`]
      if (usage.fiveHourPct !== undefined) tiles.push(`5h ${pct(usage.fiveHourPct)}`)
      if (usage.weekPct !== undefined) tiles.push(`wk ${pct(usage.weekPct)}`)
      body.push(draw({ text: tiles.join(' · '), dim: true }))

      // The main loop's own share: the session total less the subagents'.
      const spent = spendByModel(agents, { model: usage.model ?? 'main', sessionUsd: usage.costUsd })
      const agentsUsd = agents.reduce((n, a) => n + Math.max(0, finite(a.costUsd)), 0)
      const main = [
        '◆ main',
        modelEffort(usage.model, usage.effort),
        usage.ctxPct !== undefined ? `ctx ${pct(usage.ctxPct)}` : '',
        money(Math.max(0, usage.costUsd - agentsUsd)),
      ]
      body.push(draw({ text: main.filter(Boolean).join('  ') }))

      // Rows for the tiles, main, the by-model line and a `+N more`.
      room -= 4
      let shown = 0
      for (const a of agents) {
        const rows = a.label ? 3 : 2
        if (shown > 0 && rows > room) break
        room -= rows
        shown++
        const going = GOING.has(a.status) || a.status === 'idle'
        body.push(
          <Box flexDirection="column">
            {draw({ text: agentLine(a), bold: true })}
            {a.label ? draw({ text: `${'  '.repeat(Math.max(0, a.depth))}  ${a.label}`, dim: true }) : null}
            <Box flexDirection="row" columnGap={1} marginLeft={2 * Math.max(0, a.depth) + 2}>
              <Button key={`open-${a.id}`} label="Open transcript" onPress={() => $.ui.view({ agentId: a.id })} />
              {going ? (
                <Button key={`stop-${a.id}`} label="Stop" onPress={() => $.tool.call({ tool: 'TaskStop', task_id: a.id })} />
              ) : null}
            </Box>
          </Box>,
        )
      }
      if (agents.length === 0) body.push(draw({ text: 'No agents yet.', dim: true }))
      if (shown < agents.length) body.push(draw({ text: `+${agents.length - shown} more`, dim: true }))
      if (spent.length > 0) {
        body.push(draw({ text: `by model: ${spent.map((s) => `${short(s.model)} ${money(s.costUsd)}`).join(' · ')}`, dim: true }))
      }
    }

    return (
      <Box flexDirection="column">
        {/* Spec §6.3: 1 agents, 2 phases, 3 both; each key is its place in the row. */}
        <Box flexDirection="row" columnGap={2}>
          {tabButton('agents', 'Agents', '1')}
          {tabButton('phases', 'Phases', '2')}
          {tabButton('both', 'Both', '3')}
        </Box>
        {body}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    const beneath = await next(e)
    const p = e.props
    if (p.isHidden || p.body === '') return beneath
    const parts = [modelEffort(p.model, p.effort), tokens(p.tokenCount)]
    // The desktop's row is one line of words: no sparkline there.
    if (e.surface !== 'desktop') parts.push(sparkline(p.tokenSamples ?? []))
    if (p.cost) parts.push(money(p.cost.usd))
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="row">
        {beneath}
        <Text dimColor wrap="truncate-end">{`  ${parts.filter(Boolean).join('  ')}`}</Text>
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
