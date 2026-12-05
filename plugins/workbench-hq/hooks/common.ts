// What every drawing of the HQ mod shares: colours, text helpers, the view
// it draws from, and the figures both trees compute (the phase under way,
// the crew, the selected agent, which agents fit). No `$`, no elements.
import type { BoxProps, ButtonProps, Color, ElementConstructor, SvgProps, TextProps } from 'claude-code'

import type { AgentVM, HqTab, HqUsage, Phase, Task } from '../types'
import { spendByModel } from './model'

// An agent still going (as the poll reads it); the finished ones.
export const GOING = new Set(['pending', 'running', 'waiting'])
export const FAILED = new Set(['failed', 'killed'])
// Waiting: a subagent held up, or a teammate idle until a message comes.
export const WAITING = new Set(['waiting', 'idle'])

// --- Colour ------------------------------------------------------------------

// What a status means, drawn in theme keys (they follow a light or a dark
// theme) where the tree is Text, and in mid-tone hex inside Svg markup
// (svg.ts), which no theme reaches.
export type Tone = 'run' | 'done' | 'wait' | 'fail' | 'idle'

export const THEME: Record<Tone, Color> = {
  run: 'suggestion',
  done: 'success',
  wait: 'warning',
  fail: 'error',
  idle: 'inactive',
}
export const ACCENT: Color = 'claude'
export const MUTED: Color = 'inactive'
export const TRACK: Color = 'subtle'

export function toneOf(status: string): Tone {
  if (WAITING.has(status)) return 'wait'
  if (GOING.has(status)) return 'run'
  if (status === 'completed') return 'done'
  return FAILED.has(status) ? 'fail' : 'idle'
}

export const glyph = (status: string) =>
  GOING.has(status) ? '●' : status === 'completed' ? '✓' : FAILED.has(status) ? '✗' : '○'

// A usage bar turns amber, then red, as a limit nears.
export const limitTone = (p: number): Color => (p >= 90 ? THEME.fail : p >= 75 ? THEME.wait : ACCENT)

// --- Text --------------------------------------------------------------------

/** The text cut to `columns` cells, its last one an ellipsis when cut. */
export function fit(text: string, columns: number): string {
  const cells = [...text]
  const room = Math.max(0, Math.floor(columns))
  if (cells.length <= room) return text
  return room === 0 ? '' : `${cells.slice(0, room - 1).join('')}…`
}

export const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
export const width = (text: string) => [...text].length
export const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
export const money = (usd: unknown) => `$${finite(usd).toFixed(2)}`
export const pct = (v: number) => `${Math.round(v)}%`
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function tokens(n: unknown): string {
  const v = Math.max(0, finite(n))
  if (v < 1_000) return String(Math.round(v))
  if (v < 1_000_000) return `${(v / 1_000).toFixed(1)}k`
  return `${(v / 1_000_000).toFixed(1)}M`
}

/** `45s`, `1m12s`, `2h05m`. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(finite(ms) / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${pad(s % 60)}s`
  return `${Math.floor(s / 3600)}h${pad(Math.floor(s / 60) % 60)}m`
}

export const short = (model: string) => model.replace(/^claude-/, '')

export function modelEffort(model: string | undefined, effort: unknown): string {
  const e = typeof effort === 'number' || typeof effort === 'string' ? String(effort) : ''
  return [model ? short(model) : '', e].filter(Boolean).join('·')
}

// --- The view and its kits ------------------------------------------------------

/** What a drawing reads: the stored state, read defensively by view.tsx. */
export type View = { phases: Phase[]; agents: AgentVM[]; usage: HqUsage; tab: HqTab; selected: string }

/** Stored as `selected` when the person closed the open agent: none is. */
export const NO_AGENT = '-'

export type Actions = {
  setTab: (to: HqTab) => Promise<unknown>
  select: (id: string) => Promise<unknown>
  open: (id: string) => Promise<unknown>
  stop: (id: string) => Promise<unknown>
}

/** A pane's drawing: the view, its room and the presses it answers. */
export type Draw = View & { columns: number; rows: number; now: number | undefined; act: Actions }

export type Kit = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
}
export type RemoteKit = Kit & { Svg: ElementConstructor<SvgProps> }

// The rows a pane's surface keeps for itself (the frame and its top row)
// and the tab row: what is left of `viewport.rows` is the body's.
const FRAME_ROWS = 4
const TAB_ROWS = 1
export const bodyRoom = (rows: number) => Math.max(1, rows - FRAME_ROWS) - TAB_ROWS

// --- Figures ----------------------------------------------------------------------

// The phase the session is in: the first active one, else the first not
// started, else (all done) the last.
export function currentPhase(phases: Phase[]): number {
  const active = phases.findIndex((p) => p.state === 'active')
  if (active >= 0) return active
  const pending = phases.findIndex((p) => p.state === 'pending')
  return pending >= 0 ? pending : phases.length - 1
}

export function activeTask(phases: Phase[], at: number): Task | undefined {
  const inPhase = phases[at]?.tasks.find((t) => t.status === 'in_progress')
  return inPhase ?? phases.flatMap((p) => p.tasks).find((t) => t.status === 'in_progress')
}

// A phase shows its tasks while it is under way, or is the one up next;
// done phases and those not yet up stay collapsed (as the mockups draw them).
export const isOpen = (phases: Phase[], i: number) => phases[i]?.state === 'active' || i === currentPhase(phases)

export const totals = (phases: Phase[]) => ({
  done: phases.reduce((n, p) => n + p.done, 0),
  total: phases.reduce((n, p) => n + p.total, 0),
})

/** The chips' counts: running (blue), waiting (amber), done, failed. */
export function crewOf(agents: AgentVM[]) {
  const count = (f: (a: AgentVM) => boolean) => agents.filter(f).length
  return {
    running: count((a) => GOING.has(a.status) && !WAITING.has(a.status)),
    waiting: count((a) => WAITING.has(a.status)),
    completed: count((a) => a.status === 'completed'),
    failed: count((a) => FAILED.has(a.status)),
  }
}

/**
 * The selected agent among `agents`: the stored one while listed, else the
 * first going, else the first; none when the person closed it (NO_AGENT).
 */
export function selectedOf(agents: AgentVM[], stored: string): AgentVM | undefined {
  if (stored === NO_AGENT) return undefined
  return agents.find((a) => a.id === stored) ?? agents.find((a) => GOING.has(a.status)) ?? agents[0]
}

/**
 * The agents that fit in `room` rows, in order (the first always does), and
 * the selected one among them. `rowsOf` is what an agent takes, selected or
 * not; the selection falls back to one drawn when the stored one is not.
 */
export function visibleAgents(
  agents: AgentVM[],
  stored: string,
  room: number,
  rowsOf: (a: AgentVM, isSelected: boolean) => number,
): { shown: AgentVM[]; selected: AgentVM | undefined } {
  const first = selectedOf(agents, stored)
  const shown: AgentVM[] = []
  let left = room
  for (const a of agents) {
    const need = rowsOf(a, a.id === first?.id)
    if (shown.length > 0 && need > left) break
    left -= need
    shown.push(a)
  }
  const selected = first && shown.includes(first) ? first : selectedOf(shown, stored === NO_AGENT ? NO_AGENT : '')
  return { shown, selected }
}

// What a task shows as its time: how long it ran, or has run so far.
export function taskTime(task: Task, now: number | undefined): string {
  if (task.startedAt === undefined) return ''
  if (task.status === 'in_progress') return now !== undefined ? duration(now - task.startedAt) : ''
  return task.endedAt !== undefined ? duration(task.endedAt - task.startedAt) : ''
}

// Who works on a task: its agent's name, `main` for the main loop.
export function taskWho(task: Task, names: Map<string, string>): string {
  if (task.status !== 'in_progress') return ''
  return task.agentId ? (names.get(task.agentId) ?? '') : 'main'
}

/** The main loop's row: its model·effort and its own share of the cost. */
export function mainRow(usage: HqUsage, agents: AgentVM[]) {
  const agentsUsd = agents.reduce((n, a) => n + Math.max(0, finite(a.costUsd)), 0)
  return { model: modelEffort(usage.model, usage.effort), costUsd: Math.max(0, usage.costUsd - agentsUsd) }
}

/** The main loop's task in progress: one no subagent made. */
export const mainTask = (phases: Phase[]) =>
  phases.flatMap((p) => p.tasks).find((t) => t.status === 'in_progress' && !t.agentId)

/** `by model: opus $4.25 · sonnet $0.42`, or '' when nothing was spent. */
export function byModelLine(usage: HqUsage, agents: AgentVM[]): string {
  const spent = spendByModel(agents, { model: usage.model ?? 'main', sessionUsd: usage.costUsd })
  return spent.length > 0 ? `by model: ${spent.map((s) => `${short(s.model)} ${money(s.costUsd)}`).join(' · ')}` : ''
}

/** `$5.02 · 5h 34% · wk 12%`, the parts it has. */
export function usageLine(usage: HqUsage): string {
  return [
    money(usage.costUsd),
    usage.fiveHourPct !== undefined ? `5h ${pct(usage.fiveHourPct)}` : '',
    usage.weekPct !== undefined ? `wk ${pct(usage.weekPct)}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** What an agent's "doing" line says: its label, and its age while going. */
export const doingOf = (a: AgentVM) => [a.label, GOING.has(a.status) ? duration(a.elapsedMs) : ''].filter(Boolean).join(' · ')

// For a tree line under an agent: whether it is the last of its siblings.
export function isLastSibling(agents: AgentVM[], i: number): boolean {
  const depth = agents[i]?.depth ?? 0
  for (let j = i + 1; j < agents.length; j++) {
    const d = agents[j]?.depth ?? 0
    if (d < depth) return true
    if (d === depth) return false
  }
  return true
}

// --- The band's text ----------------------------------------------------------------

const BAR = 5

/**
 * The band's one line as words, e.g.
 * `Phase 3/5 Mockups ▓▓▓░░ 6/13 · now: Building desktop pane · ● 2 running ✓ 1 · $5.02 · 5h 34%`;
 * null when there are no tasks and no agents. It decides whether the band
 * shows; the band draws the same parts in colour (band.tsx).
 */
export function bandText(phases: Phase[], usage: HqUsage, agents: AgentVM[]): string | null {
  if (phases.length === 0 && agents.length === 0) return null
  const parts: string[] = []
  if (phases.length > 0) {
    const at = currentPhase(phases)
    const { done, total } = totals(phases)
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
