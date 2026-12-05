// The HQ mod's drawing: the band above the prompt, the session pane and the
// figures added to Claude Code's own agent rows. It reads the state the data
// hooks (register.tsx) keep and writes only the pane's tab and selection.
//
// Two trees: the terminal's, monospaced and dense, every row a Box of fixed
// width cells; and the one Desktop, VS Code and the phones draw, with cards,
// a phase stepper, expandable agent rows and Svg bars and sparklines.
import { atom, read, update } from 'claude-code'
import type {
  BoxProps,
  ButtonProps,
  Color,
  ElementConstructor,
  EngineInterface,
  Register,
  RenderElement,
  SvgProps,
  TextProps,
} from 'claude-code'

import type { AgentVM, HqTab, HqUsage, Phase, Task } from '../types'
import { groupPhases, sparkline, spendByModel } from './model'

// The state register.tsx keeps, named again here: the mod's scan reads a
// value's plugin, key and shape where the file that reads it spells them.
// Keep each in step with register.tsx (the `tasks` shape tag above all).
const tasksAtom = atom({ plugin: 'workbench-hq', key: 'tasks' } as const, [], { shape: 'tasks-1' })
const tabAtom = atom({ plugin: 'workbench-hq', key: 'tab' } as const, 'both')
const agentsAtom = atom({ plugin: 'workbench-hq', key: 'agents' } as const, [])
const usageAtom = atom({ plugin: 'workbench-hq', key: 'usage' } as const, { costUsd: 0 })
// The agent the pane has selected: its actions show on it alone.
const selectedAtom = atom({ plugin: 'workbench-hq', key: 'selected' } as const, '')

export const PANE_ID = 'workbench-hq'
const TITLE = 'HQ'

// An agent still going (as the poll reads it); the finished ones.
const GOING = new Set(['pending', 'running', 'waiting'])
const FAILED = new Set(['failed', 'killed'])

// --- Colour ------------------------------------------------------------------

// What a status means, drawn in theme keys (they follow a light or a dark
// theme) where the tree is Text, and in mid-tone hex inside Svg markup, which
// no theme reaches.
type Tone = 'run' | 'done' | 'wait' | 'fail' | 'idle'

const THEME: Record<Tone, Color> = {
  run: 'suggestion',
  done: 'success',
  wait: 'warning',
  fail: 'error',
  idle: 'inactive',
}
const ACCENT: Color = 'claude'
const MUTED: Color = 'inactive'
const TRACK: Color = 'subtle'

const HEX: Record<Tone | 'track' | 'accent', string> = {
  run: '#4f7ff0',
  done: '#2e9e7f',
  wait: '#d4922a',
  fail: '#d65745',
  idle: '#8c8f96',
  track: '#8c8f96',
  accent: '#d97757',
}

function toneOf(status: string): Tone {
  if (status === 'waiting' || status === 'idle') return 'wait'
  if (GOING.has(status)) return 'run'
  if (status === 'completed') return 'done'
  return FAILED.has(status) ? 'fail' : 'idle'
}

const glyph = (status: string) => (GOING.has(status) ? '●' : status === 'completed' ? '✓' : FAILED.has(status) ? '✗' : '○')

// A usage bar turns amber, then red, as a limit nears.
const limitTone = (p: number): Color => (p >= 90 ? THEME.fail : p >= 75 ? THEME.wait : ACCENT)

// --- Text --------------------------------------------------------------------

/** The text cut to `columns` cells, its last one an ellipsis when cut. */
export function fit(text: string, columns: number): string {
  const cells = [...text]
  const room = Math.max(0, Math.floor(columns))
  if (cells.length <= room) return text
  return room === 0 ? '' : `${cells.slice(0, room - 1).join('')}…`
}

const width = (text: string) => [...text].length
const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const money = (usd: unknown) => `$${finite(usd).toFixed(2)}`
const pct = (v: number) => `${Math.round(v)}%`
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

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

// The sparkline's levels back from its glyphs (0 to 7), for an Svg line.
const BARS = '▁▂▃▄▅▆▇█'
const levels = (spark: string) => [...spark].map((ch) => Math.max(0, BARS.indexOf(ch)))

// --- State, read defensively ---------------------------------------------------

type View = { phases: Phase[]; agents: AgentVM[]; usage: HqUsage; tab: HqTab; selected: string }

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
  return v
    .filter((a): a is AgentVM => isObj(a) && typeof a.id === 'string' && typeof a.status === 'string')
    .map((a) => ({
      ...a,
      name: typeof a.name === 'string' ? a.name : a.id,
      label: typeof a.label === 'string' ? a.label : '',
      spark: typeof a.spark === 'string' ? a.spark : '',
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

// --- Figures both trees draw ---------------------------------------------------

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

// A phase shows its tasks while it is under way, or is the one up next.
const isOpen = (phases: Phase[], i: number) => phases[i]?.state === 'active' || i === currentPhase(phases)

type Crew = { running: number; completed: number; failed: number }
function crewOf(agents: AgentVM[]): Crew {
  const count = (f: (a: AgentVM) => boolean) => agents.filter(f).length
  return {
    running: count((a) => GOING.has(a.status)),
    completed: count((a) => a.status === 'completed'),
    failed: count((a) => FAILED.has(a.status)),
  }
}

const totals = (phases: Phase[]) => ({
  done: phases.reduce((n, p) => n + p.done, 0),
  total: phases.reduce((n, p) => n + p.total, 0),
})

// The selected agent: the stored one while listed, else the first going,
// else the first. Undefined with no agents.
function selectedOf(agents: AgentVM[], stored: string): AgentVM | undefined {
  return agents.find((a) => a.id === stored) ?? agents.find((a) => GOING.has(a.status)) ?? agents[0]
}

// What a task shows as its time: how long it ran, or has run so far.
function taskTime(task: Task, now: number | undefined): string {
  if (task.startedAt === undefined) return ''
  if (task.status === 'in_progress') return now !== undefined ? duration(now - task.startedAt) : ''
  return task.endedAt !== undefined ? duration(task.endedAt - task.startedAt) : ''
}

// Who works on a task: its agent's name, `main` for the main loop.
function taskWho(task: Task, names: Map<string, string>): string {
  if (task.status !== 'in_progress') return ''
  return task.agentId ? (names.get(task.agentId) ?? '') : 'main'
}

// The main loop's own share: the session total less the subagents'.
function mainUsd(usage: HqUsage, agents: AgentVM[]): number {
  const agentsUsd = agents.reduce((n, a) => n + Math.max(0, finite(a.costUsd)), 0)
  return Math.max(0, usage.costUsd - agentsUsd)
}

function byModelLine(usage: HqUsage, agents: AgentVM[]): string {
  const spent = spendByModel(agents, { model: usage.model ?? 'main', sessionUsd: usage.costUsd })
  return spent.length > 0 ? `by model: ${spent.map((s) => `${short(s.model)} ${money(s.costUsd)}`).join(' · ')}` : ''
}

// For a tree line under an agent: whether it is the last of its siblings.
function isLastSibling(agents: AgentVM[], i: number): boolean {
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
 * null when there are no tasks and no agents. The band draws the same parts
 * in colour; this is its accessible text and the test of whether it shows.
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
  const { running, completed, failed } = crewOf(agents)
  const crew = [running ? `● ${running} running` : '', completed ? `✓ ${completed}` : '', failed ? `✗ ${failed}` : '']
  if (crew.some(Boolean)) parts.push(crew.filter(Boolean).join(' '))
  parts.push(money(usage.costUsd))
  if (usage.fiveHourPct !== undefined) parts.push(`5h ${pct(usage.fiveHourPct)}`)
  return parts.join(' · ')
}

// --- Svg markup (Desktop, VS Code, phones) ----------------------------------------------

const svg = (w: number, h: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`

/** A rounded two-colour bar, `frac` of it filled. */
export function barSvg(frac: number, w: number, h: number, fill = HEX.accent): string {
  const f = clamp(finite(frac), 0, 1)
  const r = h / 2
  return svg(
    w,
    h,
    `<rect width="${w}" height="${h}" rx="${r}" fill="${HEX.track}" fill-opacity="0.3"/>` +
      (f > 0 ? `<rect width="${Math.max(h, f * w).toFixed(1)}" height="${h}" rx="${r}" fill="${fill}"/>` : ''),
  )
}

/** The phases as dots joined by lines: done filled green, active blue, pending hollow. */
export function stepperSvg(phases: Phase[], w = 280): string {
  const n = phases.length
  const h = 14
  const r = 5
  if (n === 0) return svg(w, h, '')
  const step = n > 1 ? (w - 2 * (r + 1)) / (n - 1) : 0
  const x = (i: number) => (n > 1 ? r + 1 + i * step : w / 2)
  let body = ''
  for (let i = 0; i < n - 1; i++) {
    const done = phases[i]?.state === 'done'
    body += `<line x1="${(x(i) + r + 2).toFixed(1)}" y1="7" x2="${(x(i + 1) - r - 2).toFixed(1)}" y2="7" stroke="${done ? HEX.done : HEX.track}" stroke-opacity="${done ? 1 : 0.45}" stroke-width="2" stroke-linecap="round"/>`
  }
  phases.forEach((p, i) => {
    const c = p.state === 'done' ? HEX.done : p.state === 'active' ? HEX.run : HEX.track
    const fill = p.state === 'pending' ? 'none' : c
    body += `<circle cx="${x(i).toFixed(1)}" cy="7" r="${r}" fill="${fill}" stroke="${c}" stroke-width="2"/>`
  })
  return svg(w, h, body)
}

/** A token sparkline as a polyline. */
export function sparkSvg(spark: string, color: string, w = 120, h = 24): string {
  const v = levels(spark)
  if (v.length < 2) return svg(w, h, '')
  const max = Math.max(1, ...v)
  const points = v.map((y, i) => `${((i * w) / (v.length - 1)).toFixed(1)},${(h - 2 - (y / max) * (h - 4)).toFixed(1)}`)
  return svg(w, h, `<polyline points="${points.join(' ')}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>`)
}

/** A phase's state icon: a check, a part-drawn ring, a dashed ring. */
function phaseIconSvg(state: Phase['state']): string {
  if (state === 'done') {
    return svg(16, 16, `<circle cx="8" cy="8" r="7" fill="${HEX.done}"/><path d="M4.8 8.2l2.1 2.1 4.3-4.5" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>`)
  }
  if (state === 'active') {
    return svg(16, 16, `<circle cx="8" cy="8" r="6.5" fill="none" stroke="${HEX.track}" stroke-opacity="0.5" stroke-width="2"/><path d="M8 1.5a6.5 6.5 0 0 1 6.5 6.5" fill="none" stroke="${HEX.run}" stroke-width="2.2" stroke-linecap="round"/>`)
  }
  return svg(16, 16, `<circle cx="8" cy="8" r="6.5" fill="none" stroke="${HEX.track}" stroke-width="1.5" stroke-dasharray="3 2.5"/>`)
}

// --- Element kits ------------------------------------------------------------------

type Kit = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
}
type RemoteKit = Kit & { Svg: ElementConstructor<SvgProps> }

type Actions = {
  setTab: (to: HqTab) => Promise<unknown>
  select: (id: string) => Promise<unknown>
  open: (id: string) => Promise<unknown>
  stop: (id: string) => Promise<unknown>
}

type Draw = View & { columns: number; rows: number; now: number | undefined; act: Actions }

// --- The terminal's band ------------------------------------------------------------

// One segment of the band: its cells, the parts that draw it, and the order
// in which a narrow band drops it (lower first).
type Seg = { id: string; cells: number; keep: number; draw: (room: number) => RenderElement }

function terminalBand(k: Kit, v: View, columns: number, open: () => Promise<unknown>): RenderElement {
  const { Box, Text, Button } = k
  const { phases, agents, usage } = v
  const left: Seg[] = []
  const right: Seg[] = []
  let now: Task | undefined

  if (phases.length > 0) {
    const at = currentPhase(phases)
    const { done, total } = totals(phases)
    const title = `Phase ${at + 1}/${phases.length} ${phases[at]?.name ?? ''}`
    left.push({
      id: 'phase',
      cells: width(title),
      keep: 9,
      draw: (room) => (
        <Text key="phase" bold color="text" wrap="truncate-end">
          {fit(title, room)}
        </Text>
      ),
    })
    const bw = clamp(total, 5, columns < 100 ? 8 : 12)
    const filled = total > 0 ? Math.round((done / total) * bw) : 0
    const count = `${done}/${total}`
    left.push({
      id: 'bar',
      cells: bw + 1 + width(count),
      keep: 7,
      draw: () => (
        <Box key="bar" flexDirection="row" flexShrink={0}>
          <Text color={ACCENT}>{'█'.repeat(filled)}</Text>
          <Text color={TRACK}>{'█'.repeat(bw - filled)}</Text>
          <Text>{` ${count}`}</Text>
        </Box>
      ),
    })
    now = activeTask(phases, at)
  }
  // `now:` takes the room left over, at least `NOW` cells of it.
  const NOW = 16
  const nowText = now ? `now: ${now.activeForm ?? now.subject}` : ''
  if (nowText) {
    left.push({
      id: 'now',
      cells: Math.min(NOW, width(nowText)),
      keep: 5,
      draw: (room) => (
        <Text key="now" color={MUTED} wrap="truncate-end">
          {fit(nowText, room)}
        </Text>
      ),
    })
  }

  const { running, completed, failed } = crewOf(agents)
  const chip = (id: string, text: string, color: Color, keep: number) =>
    right.push({ id, cells: width(text), keep, draw: () => <Text key={id} color={color}>{text}</Text> })
  if (running) chip('running', `● ${running}`, THEME.run, 6)
  if (completed) chip('completed', `✓ ${completed}`, THEME.done, 3)
  if (failed) chip('failed', `✗ ${failed}`, THEME.fail, 5)
  const cost = money(usage.costUsd)
  right.push({ id: 'cost', cells: width(cost), keep: 8, draw: () => <Text key="cost">{cost}</Text> })
  if (usage.fiveHourPct !== undefined) {
    const p = usage.fiveHourPct
    right.push({
      id: 'limit',
      cells: 4 + width(pct(p)),
      keep: 4,
      draw: () => (
        <Text key="limit" color={p >= 75 ? limitTone(p) : MUTED}>
          {`5h ${pct(p)}`}
        </Text>
      ),
    })
  }
  // `o: open`, the plain Button's own drawing.
  right.push({
    id: 'open',
    cells: 7,
    keep: 6,
    draw: () => <Button key="open" label="open" hotkey="o" plain dimColor onPress={open} />,
  })

  // Two cells between segments, the spacer between the sides taking none of
  // its own; drop the least needed until all fit, then give `now:` what is
  // left over, and the phase's title less where nothing is.
  const GAP = 2
  const span = () => {
    const segs = [...left, ...right]
    return segs.reduce((n, s) => n + s.cells, 0) + GAP * Math.max(0, segs.length - 1) + (left.length && right.length ? GAP : 0)
  }
  while (left.length + right.length > 1 && span() > columns) {
    const drop = [...left, ...right].reduce((a, b) => (b.keep < a.keep ? b : a))
    if (drop.id === 'phase') break
    const from = left.includes(drop) ? left : right
    from.splice(from.indexOf(drop), 1)
  }
  const spare = Math.max(0, columns - span())
  const roomOf = (s: Seg) => (s.id === 'now' ? s.cells + spare : s.id === 'phase' ? Math.max(1, s.cells - Math.max(0, span() - columns)) : s.cells)

  return (
    <Box flexDirection="row" columnGap={GAP} width={columns} justifyContent={left.length ? 'flex-start' : 'flex-end'}>
      {left.map((s) => s.draw(roomOf(s)))}
      {left.length && right.length ? <Box flexGrow={1} /> : null}
      {right.map((s) => s.draw(s.cells))}
    </Box>
  )
}

// --- The terminal's pane ---------------------------------------------------------------

// The agents table's columns, in cells: a three-cell lead (selection mark,
// status glyph, space), then name, model·effort, tokens, trend and cost, one
// cell apart. A narrow pane drops trend, then model, then tokens.
type Cols = { name: number; model: number; tokens: number; spark: number; cost: number }
const LEAD = 3

function agentCols(columns: number): Cols {
  const cost = 7
  let model = clamp(columns - 50, 12, 16)
  let tok = 6
  let spark = 8
  const rest = () => LEAD + cost + (model ? model + 1 : 0) + (tok ? tok + 1 : 0) + (spark ? spark + 1 : 0) + 1
  if (columns - rest() < 10) spark = 0
  if (columns - rest() < 10) model = 0
  if (columns - rest() < 8) tok = 0
  return { name: clamp(columns - rest(), 1, 24), model, tokens: tok, spark, cost }
}

function terminalPane(k: Kit, d: Draw): RenderElement {
  const { Box, Text, Button } = k
  const { phases, agents, usage, tab, columns, now, act } = d
  const names = new Map(agents.map((a) => [a.id, a.name]))

  const line = (key: string, text: string, props: TextProps = {}) => (
    <Text key={key} wrap="truncate-end" {...props}>
      {fit(text, columns)}
    </Text>
  )
  const rule = (key: string) => line(key, '─'.repeat(columns), { dimColor: true })
  // A cell of fixed width; `end` sets it flush right.
  const cell = (w: number, text: string, props: TextProps = {}, end = false) => (
    <Box width={w} flexShrink={0} justifyContent={end ? 'flex-end' : 'flex-start'}>
      <Text wrap="truncate-end" {...props}>
        {fit(text, w)}
      </Text>
    </Box>
  )
  // A header: its title left, a summary flush right.
  const header = (key: string, title: string, summary: string) => {
    const room = Math.max(0, columns - width(title) - 2)
    return (
      <Box key={key} flexDirection="row" width={columns} justifyContent="space-between">
        <Text bold color={MUTED}>
          {fit(title, columns)}
        </Text>
        {room > 3 && summary ? <Text color={MUTED}>{fit(summary, room)}</Text> : null}
      </Box>
    )
  }

  // The room the body has: the surface's rows less the frame and tab row.
  let room = Math.max(1, d.rows - 4) - 1
  const body: RenderElement[] = []

  if (tab !== 'agents') {
    const rows: RenderElement[] = []
    const { done, total } = totals(phases)
    const at = currentPhase(phases)
    const summary = phases.length > 0 ? `phase ${at + 1}/${phases.length} · ${done}/${total} · ${pct(total ? (done / total) * 100 : 0)}` : ''
    rows.push(header('phases-head', 'PHASES', summary), rule('phases-rule'))
    if (phases.length === 0) rows.push(line('no-tasks', 'No tasks yet.', { dimColor: true }))
    const countW = 7
    phases.forEach((phase, i) => {
      const mark = phase.state === 'done' ? '✓' : phase.state === 'active' ? '◐' : '○'
      const color = phase.state === 'done' ? THEME.done : phase.state === 'active' ? THEME.run : MUTED
      rows.push(
        <Box key={`phase-${i}`} flexDirection="row" width={columns}>
          {cell(columns - countW, `${mark} ${i + 1} ${phase.name}`, { bold: true, color })}
          {cell(countW, `${phase.done}/${phase.total}`, { color }, true)}
        </Box>,
      )
      // Done phases stay collapsed; so do the ones not yet up.
      if (!isOpen(phases, i)) return
      for (const task of phase.tasks) {
        const isActive = task.status === 'in_progress'
        const isDone = task.status === 'completed'
        const lead = isActive ? '  ▸ [■] ' : isDone ? '    [x] ' : '    [ ] '
        const who = taskWho(task, names)
        const time = isActive ? taskTime(task, now) || 'now' : taskTime(task, now)
        const whoW = who ? Math.min(14, width(who)) + 1 : 0
        const timeW = time ? 7 : 0
        const color: Color = isActive ? ACCENT : isDone ? MUTED : 'text'
        rows.push(
          <Box key={`task-${task.id}`} flexDirection="row" width={columns}>
            {cell(8, lead, { color, bold: isActive })}
            {cell(Math.max(1, columns - 8 - whoW - timeW), isActive ? (task.activeForm ?? task.subject) : task.subject, {
              color,
              bold: isActive,
            })}
            {whoW ? cell(whoW, ` ${who}`, { color: isActive ? THEME.run : MUTED }) : null}
            {timeW ? cell(timeW, time, { color: MUTED }, true) : null}
          </Box>,
        )
      }
    })
    body.push(...rows)
    room -= rows.length
  }

  if (tab !== 'phases') {
    if (tab === 'both' && body.length > 0) body.push(<Text key="gap"> </Text>)
    const c = agentCols(columns)
    const sel = selectedOf(agents, d.selected)
    const row = (key: string, lead: RenderElement[], name: RenderElement, cells: RenderElement[]) => (
      <Box key={key} flexDirection="row" width={columns} columnGap={1}>
        <Box width={LEAD - 1} flexShrink={0} flexDirection="row">
          {lead}
        </Box>
        <Box width={c.name} flexShrink={0}>
          {name}
        </Box>
        {cells}
      </Box>
    )
    const cells = (model: string, tok: string, spark: RenderElement | string, cost: string, dim: boolean) => {
      const out: RenderElement[] = []
      if (c.model) out.push(cell(c.model, model, { color: MUTED }))
      if (c.tokens) out.push(cell(c.tokens, tok, { dimColor: dim }, true))
      if (c.spark) out.push(typeof spark === 'string' ? cell(c.spark, spark, { color: MUTED }) : spark)
      out.push(cell(c.cost, cost, { bold: !dim }, true))
      return out
    }

    // The column titles, then a rule.
    body.push(
      row(
        'agents-head',
        [<Text> </Text>],
        <Text bold color={MUTED}>
          {fit('AGENTS', c.name)}
        </Text>,
        cells('model·effort', 'tokens', 'trend', 'cost', true),
      ),
      rule('agents-rule'),
    )
    // The used rows: titles, rule, main, totals, by model, keys, `+N more`.
    room -= 7

    // The main loop's row: its model, its context in the trend column, its own cost.
    const mainTask = phases.flatMap((p) => p.tasks).find((t) => t.status === 'in_progress' && !t.agentId)
    body.push(
      row(
        'main',
        [<Text> </Text>, <Text color={ACCENT}>◆</Text>],
        <Text bold color="text">
          {fit('main', c.name)}
        </Text>,
        cells(
          modelEffort(usage.model, usage.effort),
          '',
          usage.ctxPct !== undefined ? `ctx ${pct(usage.ctxPct)}` : '',
          money(mainUsd(usage, agents)),
          false,
        ),
      ),
    )
    if (mainTask) {
      body.push(line('main-doing', `   ↳ ${mainTask.activeForm ?? mainTask.subject}`, { color: MUTED }))
      room -= 1
    }

    let shown = 0
    agents.forEach((a, i) => {
      const isSel = a.id === sel?.id
      const going = GOING.has(a.status)
      const doing = [a.label, going ? duration(a.elapsedMs) : ''].filter(Boolean).join(' · ')
      const need = 1 + (doing ? 1 : 0) + (isSel ? 1 : 0)
      if (shown < i || (shown > 0 && need > room)) return
      room -= need
      shown++
      const tone = toneOf(a.status)
      const indent = '  '.repeat(a.depth)
      body.push(
        row(
          `agent-row-${a.id}`,
          [<Text color={ACCENT}>{isSel ? '▸' : ' '}</Text>, <Text color={THEME[tone]}>{glyph(a.status)}</Text>],
          <Button key={`agent-${a.id}`} label={a.name} plain onPress={() => act.select(a.id)}>
            <Text bold={isSel} color={isSel ? ACCENT : 'text'}>
              {fit(`${indent}${a.name}`, c.name)}
            </Text>
          </Button>,
          cells(
            modelEffort(a.model, a.effort),
            tokens(a.tokens),
            cell(c.spark, a.spark, { color: THEME[tone] }),
            a.costUsd !== undefined ? money(a.costUsd) : '',
            false,
          ),
        ),
      )
      if (doing) {
        const branch = isLastSibling(agents, i) ? '└─' : '├─'
        body.push(line(`doing-${a.id}`, `${indent}   ${branch} ${doing}`, { color: MUTED }))
      }
      if (isSel) {
        body.push(
          <Box key={`actions-${a.id}`} flexDirection="row" columnGap={2} marginLeft={LEAD + 3 + 2 * a.depth}>
            <Button key={`open-${a.id}`} label="open transcript" hotkey="o" plain onPress={() => act.open(a.id)} />
            {going ? <Button key={`stop-${a.id}`} label="stop" hotkey="s" plain onPress={() => act.stop(a.id)} /> : null}
          </Box>,
        )
      }
    })
    if (agents.length === 0) body.push(line('no-agents', 'No agents yet.', { dimColor: true }))
    if (shown < agents.length) body.push(line('more', `+${agents.length - shown} more`, { dimColor: true }))

    // Totals: the session's cost, the 5-hour limit as a bar, the week's.
    const limits: RenderElement[] = []
    if (usage.fiveHourPct !== undefined) {
      const p = clamp(usage.fiveHourPct, 0, 100)
      const bw = clamp(columns - 30, 4, 10)
      const filled = Math.round((p / 100) * bw)
      limits.push(
        <Box key="five" flexDirection="row" flexShrink={0}>
          <Text color={MUTED}>5h </Text>
          <Text color={limitTone(p)}>{'█'.repeat(filled)}</Text>
          <Text color={TRACK}>{'█'.repeat(bw - filled)}</Text>
          <Text>{` ${pct(usage.fiveHourPct)}`}</Text>
        </Box>,
      )
    }
    if (usage.weekPct !== undefined) limits.push(<Text key="week" color={MUTED}>{`wk ${pct(usage.weekPct)}`}</Text>)
    body.push(
      <Box key="totals" flexDirection="row" columnGap={3} width={columns} overflow="hidden">
        <Box flexDirection="row" flexShrink={0}>
          <Text color={MUTED}>Σ </Text>
          <Text bold>{money(usage.costUsd)}</Text>
        </Box>
        {limits}
      </Box>,
    )
    const byModel = byModelLine(usage, agents)
    if (byModel) body.push(line('by-model', byModel, { color: MUTED }))
    if (agents.length > 1) {
      const step = (by: number) => {
        const at = agents.findIndex((a) => a.id === sel?.id)
        const next = agents[(at + by + agents.length) % agents.length]
        return next ? act.select(next.id) : Promise.resolve()
      }
      body.push(
        <Box key="keys" flexDirection="row" columnGap={2}>
          <Button key="next" label="next" hotkey="j" plain dimColor onPress={() => step(1)} />
          <Button key="prev" label="prev" hotkey="k" plain dimColor onPress={() => step(-1)} />
        </Box>,
      )
    }
  }

  // Spec §6.3: 1 agents, 2 phases, 3 both; each key is its place in the row.
  const tabButton = (key: HqTab, label: string, hotkey: string) => {
    const on = tab === key
    return (
      <Button key={`tab-${key}`} label={label} hotkey={hotkey} plain dimColor={!on} onPress={() => act.setTab(key)}>
        {on ? (
          <Text bold color="inverseText" backgroundColor={ACCENT}>
            {` ${label} `}
          </Text>
        ) : (
          <Text>{` ${label} `}</Text>
        )}
      </Button>
    )
  }
  return (
    <Box flexDirection="column">
      <Box key="tabs" flexDirection="row" columnGap={2} marginBottom={1}>
        <Text bold>SESSION</Text>
        {tabButton('agents', 'agents', '1')}
        {tabButton('phases', 'phases', '2')}
        {tabButton('both', 'both', '3')}
      </Box>
      {body}
    </Box>
  )
}

// --- The Desktop, VS Code and phone pane -------------------------------------------------

function remotePane(k: RemoteKit, d: Draw): RenderElement {
  const { Box, Text, Button, Svg } = k
  const { phases, agents, usage, tab, columns, now, act } = d
  const names = new Map(agents.map((a) => [a.id, a.name]))
  const at = currentPhase(phases)
  const fitted = (text: string, props: TextProps = {}, room = columns) => (
    <Text wrap="truncate-end" {...props}>
      {fit(text, room)}
    </Text>
  )
  const caption = (key: string, title: string, summary: string) => (
    <Box key={key} flexDirection="row" justifyContent="space-between" paddingTop={1} columnGap={1}>
      <Text size="caption" bold color={MUTED}>
        {title}
      </Text>
      {summary ? fitted(summary, { size: 'caption', color: MUTED, tabular: true }, Math.max(4, columns - width(title) - 2)) : null}
    </Box>
  )
  let room = Math.max(1, d.rows - 4) - 1
  const body: RenderElement[] = []

  // The stepper: where the session is among its phases, now and next.
  if (tab !== 'agents' && phases.length > 0) {
    const phase = phases[at]
    const nowTask = activeTask(phases, at)
    const next = (phase?.tasks ?? []).filter((t) => t.status === 'pending').map((t) => t.subject)
    const stepAlt = phases.map((p) => `${p.name} ${p.state === 'pending' ? 'not started' : p.state}`).join(', ')
    body.push(
      <Box key="stepper" flexDirection="column" gap="xs">
        <Svg source={stepperSvg(phases)} alt={`Phases: ${stepAlt}`} height={14} />
        {fitted(`Phase ${at + 1} of ${phases.length} · ${phase?.name ?? ''}`, { weight: 'semibold', size: 'heading' })}
        {nowTask ? (
          <Text wrap="truncate-end">
            <Text color={MUTED}>Now: </Text>
            <Text weight="semibold">{fit(nowTask.activeForm ?? nowTask.subject, columns - 5)}</Text>
            <Text color={MUTED}>
              {[taskWho(nowTask, names), taskTime(nowTask, now)]
                .filter(Boolean)
                .map((s) => ` · ${s}`)
                .join('')}
            </Text>
          </Text>
        ) : null}
        {next.length > 0 ? fitted(`Next: ${next.join(', ')}`, { color: MUTED }) : null}
      </Box>,
    )
    room -= 4
  }

  if (tab !== 'phases') {
    const sel = selectedOf(agents, d.selected)
    const limits = [
      usage.fiveHourPct !== undefined ? `5h ${pct(usage.fiveHourPct)}` : '',
      usage.weekPct !== undefined ? `wk ${pct(usage.weekPct)}` : '',
    ].filter(Boolean)
    if (tab === 'agents') {
      // Tiles: the session's cost and the two limits.
      const tile = (key: string, label: string, value: string, frac?: number) => (
        <Box key={key} flexDirection="column" flexGrow={1} borderStyle="round" borderColor="promptBorder" paddingX={1}>
          <Text size="caption" color={MUTED}>
            {label}
          </Text>
          <Text size="heading" weight="semibold" tabular>
            {value}
          </Text>
          {frac !== undefined ? <Svg source={barSvg(frac, 80, 4)} alt={`${label} ${value}`} height={4} /> : null}
        </Box>
      )
      body.push(
        <Box key="tiles" flexDirection="row" gap="sm">
          {tile('tile-cost', 'Session cost', money(usage.costUsd))}
          {usage.fiveHourPct !== undefined ? tile('tile-5h', '5-hour limit', pct(usage.fiveHourPct), usage.fiveHourPct / 100) : null}
          {usage.weekPct !== undefined ? tile('tile-week', 'Weekly limit', pct(usage.weekPct), usage.weekPct / 100) : null}
        </Box>,
      )
      room -= 4
    }
    body.push(caption('agents-head', 'AGENTS', [money(usage.costUsd), ...limits].join(' · ')))
    room -= 4

    const row = (key: string, dot: RenderElement, name: RenderElement, model: string, cost: string) => (
      <Box key={key} flexDirection="row" alignItems="center" columnGap={1} paddingX={1}>
        {dot}
        <Box flexGrow={1} flexShrink={1}>
          {name}
        </Box>
        <Text mono size="footnote" color={MUTED}>
          {model}
        </Text>
        <Box width={7} justifyContent="flex-end" flexShrink={0}>
          <Text mono tabular>
            {cost}
          </Text>
        </Box>
      </Box>
    )
    body.push(
      row(
        'main',
        <Text color={ACCENT}>●</Text>,
        fitted('Main session', { weight: 'medium' }, columns - 20),
        fit(modelEffort(usage.model, usage.effort), 14),
        money(mainUsd(usage, agents)),
      ),
    )

    let shown = 0
    agents.forEach((a, i) => {
      const isSel = a.id === sel?.id
      const need = isSel ? 6 : 1
      if (shown < i || (shown > 0 && need > room)) return
      room -= need
      shown++
      const tone = toneOf(a.status)
      const going = GOING.has(a.status)
      body.push(
        <Box key={`agent-box-${a.id}`} flexDirection="column" marginLeft={2 * a.depth}>
          {row(
            `agent-row-${a.id}`,
            <Text color={THEME[tone]}>{glyph(a.status)}</Text>,
            <Button key={`agent-${a.id}`} label={fit(a.name, columns - 20)} plain dimColor={!isSel} onPress={() => act.select(a.id)} />,
            fit(modelEffort(a.model, a.effort), 14),
            a.costUsd !== undefined ? money(a.costUsd) : '',
          )}
          {isSel ? (
            <Box
              key={`card-${a.id}`}
              flexDirection="column"
              gap="xs"
              marginLeft={2}
              borderStyle="round"
              borderColor={going ? THEME.run : 'promptBorder'}
              paddingX={1}
            >
              {a.label ? fitted(a.label, {}, columns - 6) : null}
              {fitted(
                [modelEffort(a.model, a.effort), `${tokens(a.tokens)} tok`, going ? duration(a.elapsedMs) : a.status]
                  .filter(Boolean)
                  .join(' · '),
                { mono: true, size: 'footnote', color: MUTED },
                columns - 6,
              )}
              {a.spark.length > 1 ? (
                <Svg source={sparkSvg(a.spark, HEX[tone])} alt={`Tokens over time for ${a.name}`} height={24} />
              ) : null}
              <Box flexDirection="row" gap="sm">
                <Button key={`open-${a.id}`} label="Open transcript" onPress={() => act.open(a.id)} />
                {going ? <Button key={`stop-${a.id}`} label="Stop" onPress={() => act.stop(a.id)} /> : null}
              </Box>
            </Box>
          ) : null}
        </Box>,
      )
    })
    if (agents.length === 0) body.push(fitted('No agents yet.', { dimColor: true }))
    if (shown < agents.length) body.push(fitted(`+${agents.length - shown} more`, { dimColor: true }))
    const byModel = byModelLine(usage, agents)
    if (byModel) body.push(fitted(byModel, { size: 'footnote', color: MUTED }))
  }

  if (tab !== 'agents') {
    const taskRow = (task: Task) => {
      const isActive = task.status === 'in_progress'
      const isDone = task.status === 'completed'
      const side = [taskWho(task, names), taskTime(task, now)].filter(Boolean).join(' · ')
      return (
        <Box key={`task-${task.id}`} flexDirection="row" columnGap={1} paddingX={1}>
          <Text color={isActive ? THEME.run : isDone ? THEME.done : MUTED}>{isActive ? '■' : isDone ? '✓' : '□'}</Text>
          <Box flexGrow={1} flexShrink={1}>
            {fitted(isActive ? (task.activeForm ?? task.subject) : task.subject, {
              weight: isActive ? 'semibold' : 'regular',
              color: isDone ? MUTED : 'text',
              strikethrough: isDone,
            }, columns - 4 - width(side))}
          </Box>
          {side ? (
            <Text mono size="footnote" color={isActive ? THEME.run : MUTED}>
              {side}
            </Text>
          ) : null}
        </Box>
      )
    }
    if (phases.length === 0) body.push(fitted('No tasks yet.', { dimColor: true }))
    else if (tab === 'both') {
      // The phase under way: its tasks as a checklist.
      body.push(caption('phase-head', 'THIS PHASE', `${phases[at]?.done ?? 0}/${phases[at]?.total ?? 0}`))
      for (const task of phases[at]?.tasks ?? []) body.push(taskRow(task))
    } else {
      const { done, total } = totals(phases)
      body.push(
        <Box key="progress" flexDirection="column" gap="xs" paddingTop={1}>
          <Box flexDirection="row" justifyContent="space-between">
            <Text weight="semibold">{`${done} of ${total} tasks`}</Text>
            <Text color={MUTED} tabular>
              {pct(total ? (done / total) * 100 : 0)}
            </Text>
          </Box>
          <Svg source={barSvg(total ? done / total : 0, 280, 6)} alt={`${done} of ${total} tasks done`} height={6} />
        </Box>,
      )
      phases.forEach((phase, i) => {
        const open = isOpen(phases, i)
        body.push(
          <Box
            key={`phase-${i}`}
            flexDirection="column"
            borderStyle="round"
            borderColor={phase.state === 'active' ? THEME.run : 'promptBorder'}
            paddingX={1}
          >
            <Box flexDirection="row" alignItems="center" columnGap={1}>
              <Svg source={phaseIconSvg(phase.state)} alt={phase.state === 'pending' ? 'Not started' : phase.state === 'done' ? 'Done' : 'In progress'} width={16} height={16} />
              <Box flexGrow={1} flexShrink={1}>
                {fitted(phase.name, { weight: 'semibold' }, columns - 12)}
              </Box>
              <Text mono tabular color={MUTED}>{`${phase.done}/${phase.total}`}</Text>
            </Box>
            {open ? phase.tasks.map(taskRow) : null}
          </Box>,
        )
      })
    }
  }

  const tabButton = (key: HqTab, label: string, hotkey: string) => (
    <Button
      key={`tab-${key}`}
      label={label}
      hotkey={hotkey}
      variant={tab === key ? 'primary' : 'secondary'}
      dimColor={tab !== key}
      onPress={() => act.setTab(key)}
    />
  )
  return (
    <Box flexDirection="column" gap="sm">
      <Box key="tabs" flexDirection="row" gap="xs">
        {tabButton('agents', 'Agents', '1')}
        {tabButton('phases', 'Phases', '2')}
        {tabButton('both', 'Both', '3')}
      </Box>
      {body}
    </Box>
  )
}

function remoteBand(k: RemoteKit, v: View, columns: number, open: () => Promise<unknown>): RenderElement {
  const { Box, Text, Button, Svg } = k
  const { phases, agents, usage } = v
  const { running, completed, failed } = crewOf(agents)
  const parts: RenderElement[] = []
  let room = columns - 12
  const add = (text: string, props: TextProps = {}) => {
    if (room <= 0) return
    parts.push(
      <Text key={`band-${parts.length}`} wrap="truncate-end" {...props}>
        {fit(text, room)}
      </Text>,
    )
    room -= width(text) + 2
  }
  if (phases.length > 0) {
    const at = currentPhase(phases)
    const { done, total } = totals(phases)
    add(`Phase ${at + 1}/${phases.length} · ${phases[at]?.name ?? ''}`, { weight: 'semibold' })
    parts.push(<Svg key="band-bar" source={barSvg(total ? done / total : 0, 96, 6)} alt={`${done} of ${total} tasks done`} width={96} height={6} />)
    room -= 12
    add(`${done}/${total}`, { tabular: true })
    const now = activeTask(phases, at)
    if (now) add(`now: ${now.activeForm ?? now.subject}`, { color: MUTED })
  }
  const right: RenderElement[] = []
  const chip = (key: string, text: string, color?: Color) =>
    right.push(
      <Text key={key} color={color} tabular>
        {text}
      </Text>,
    )
  if (running) chip('running', `● ${running}`, THEME.run)
  if (completed) chip('completed', `✓ ${completed}`, THEME.done)
  if (failed) chip('failed', `✗ ${failed}`, THEME.fail)
  chip('cost', money(usage.costUsd))
  if (usage.fiveHourPct !== undefined) chip('limit', `5h ${pct(usage.fiveHourPct)}`, MUTED)
  return (
    <Box flexDirection="row" alignItems="center" columnGap={2}>
      {parts}
      <Box flexGrow={1} />
      {right}
      <Button key="open" label="Open HQ" hotkey="o" onPress={open} />
    </Box>
  )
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

  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    const beneath = await next(e)
    const p = e.props
    if (p.isHidden || p.body === '') return beneath
    const { Box, Text } = $.ui.resolve(e)
    const tone = toneOf(p.status)
    const cells: RenderElement[] = []
    const add = (key: string, text: string, props: TextProps = {}) => {
      if (text) cells.push(<Text key={key} {...props}>{`  ${text}`}</Text>)
    }
    add('model', modelEffort(p.model, p.effort), { color: MUTED })
    add('tokens', tokens(p.tokenCount))
    // The desktop's row is one line of words: no sparkline there.
    if (e.surface !== 'desktop') add('spark', sparkline(p.tokenSamples ?? []), { color: THEME[tone] })
    if (p.cost) add('cost', money(p.cost.usd), { bold: true })
    return (
      <Box flexDirection="row">
        {beneath}
        {cells}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
