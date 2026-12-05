// The terminal's pane, as Terminal.dc.html draws it: monospaced and dense,
// every row a Box of fixed-width cells, one Text per cell. PHASES lists the
// phases with their counts flush right and the open phase's tasks; AGENTS is
// a table (name, model·effort, tokens, trend, cost) with a "doing" line under
// each agent, totals, the spend by model and the selection's keys.
import type { Color, RenderElement, TextProps } from 'claude-code'

import type { HqTab } from '../types'
import {
  ACCENT,
  GOING,
  MUTED,
  THEME,
  TRACK,
  bodyRoom,
  byModelLine,
  clamp,
  currentPhase,
  doingOf,
  fit,
  glyph,
  isLastSibling,
  isOpen,
  limitTone,
  mainRow,
  mainTask,
  money,
  modelEffort,
  pct,
  taskTime,
  taskWho,
  toneOf,
  tokens,
  totals,
  visibleAgents,
  width,
} from './common'
import type { Draw, Kit } from './common'

// The agents table's columns, in cells: a two-cell lead (selection mark and
// status glyph), then name, model·effort, tokens, trend and cost, each one
// cell after the last. A narrow pane drops trend, then model, then tokens.
export type Cols = { lead: number; name: number; model: number; tokens: number; spark: number; cost: number }
const LEAD = 2
const COST = 7
const NAME_MAX = 24

export function agentCols(columns: number): Cols {
  let model = clamp(columns - 50, 12, 16)
  let tok = 6
  let spark = 8
  // Every cell but the name, and the one-cell gap after the lead and before each cell.
  const rest = () => LEAD + 1 + (model ? model + 1 : 0) + (tok ? tok + 1 : 0) + (spark ? spark + 1 : 0) + COST + 1
  if (columns - rest() < 10) spark = 0
  if (columns - rest() < 10) model = 0
  if (columns - rest() < 8) tok = 0
  return { lead: LEAD, name: clamp(columns - rest(), 1, NAME_MAX), model, tokens: tok, spark, cost: COST }
}

// A task row's lead (`  ▸ [■] `) and the most its agent and time cells take.
const TASK_LEAD = 8
const TASK_TIME = 7
const TASK_WHO_MAX = 15
const SUBJECT_MIN = 8

// The rows the AGENTS section always takes: titles, rule, main, totals, by
// model, keys and a `+N more`.
const AGENT_CHROME_ROWS = 7

export function terminalPane(k: Kit, d: Draw): RenderElement {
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

  // The tab row has a blank row under it.
  let room = bodyRoom(d.rows) - 1
  const body: RenderElement[] = []

  if (tab !== 'agents') {
    const rows: RenderElement[] = []
    const { done, total } = totals(phases)
    const at = currentPhase(phases)
    const summary =
      phases.length > 0 ? `phase ${at + 1}/${phases.length} · ${done}/${total} · ${pct(total ? (done / total) * 100 : 0)}` : ''
    rows.push(header('phases-head', 'PHASES', summary), rule('phases-rule'))
    if (phases.length === 0) rows.push(line('no-tasks', 'No tasks yet.', { dimColor: true }))
    const countW = Math.min(7, Math.max(0, columns - 1))
    phases.forEach((phase, i) => {
      const mark = phase.state === 'done' ? '✓' : phase.state === 'active' ? '◐' : '○'
      const color = phase.state === 'done' ? THEME.done : phase.state === 'active' ? THEME.run : MUTED
      rows.push(
        <Box key={`phase-${i}`} flexDirection="row" width={columns}>
          {cell(Math.max(1, columns - countW), `${mark} ${i + 1} ${phase.name}`, { bold: true, color })}
          {cell(countW, `${phase.done}/${phase.total}`, { color }, true)}
        </Box>,
      )
      if (!isOpen(phases, i)) return
      for (const task of phase.tasks) {
        const isActive = task.status === 'in_progress'
        const isDone = task.status === 'completed'
        const lead = isActive ? '  ▸ [■] ' : isDone ? '    [x] ' : '    [ ] '
        const who = taskWho(task, names)
        const time = isActive ? taskTime(task, now) || 'now' : taskTime(task, now)
        // The subject keeps SUBJECT_MIN cells: the agent goes first, then the time.
        const avail = Math.max(1, columns - TASK_LEAD)
        let whoW = who ? Math.min(TASK_WHO_MAX, width(who) + 1) : 0
        let timeW = time ? TASK_TIME : 0
        if (avail - whoW - timeW < SUBJECT_MIN) whoW = Math.max(0, avail - timeW - SUBJECT_MIN)
        if (whoW < 5) whoW = 0
        if (avail - whoW - timeW < SUBJECT_MIN) timeW = 0
        const color: Color = isActive ? ACCENT : isDone ? MUTED : 'text'
        rows.push(
          <Box key={`task-${task.id}`} flexDirection="row" width={columns}>
            {cell(Math.min(TASK_LEAD, columns), lead, { color, bold: isActive })}
            {cell(Math.max(1, avail - whoW - timeW), isActive ? (task.activeForm ?? task.subject) : task.subject, {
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
    if (tab === 'both' && body.length > 0) {
      body.push(<Text key="gap"> </Text>)
      room -= 1
    }
    const c = agentCols(columns)
    const row = (key: string, lead: RenderElement[], name: RenderElement, cells: RenderElement[]) => (
      <Box key={key} flexDirection="row" width={columns} columnGap={1}>
        <Box width={c.lead} flexShrink={0} flexDirection="row">
          {lead}
        </Box>
        <Box width={c.name} flexShrink={0}>
          {name}
        </Box>
        {cells}
      </Box>
    )
    const cells = (model: string, tok: string, spark: RenderElement | string, cost: string, isHead: boolean) => {
      const out: RenderElement[] = []
      if (c.model) out.push(cell(c.model, model, { color: MUTED }))
      if (c.tokens) out.push(cell(c.tokens, tok, { dimColor: isHead }, true))
      if (c.spark) out.push(typeof spark === 'string' ? cell(c.spark, spark, { color: MUTED }) : spark)
      out.push(cell(c.cost, cost, { bold: !isHead }, true))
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
    room -= AGENT_CHROME_ROWS

    // The main loop's row: its model, its context in the trend column, its own cost.
    const main = mainRow(usage, agents)
    body.push(
      row(
        'main',
        [<Text> </Text>, <Text color={ACCENT}>◆</Text>],
        <Text bold color="text">
          {fit('main', c.name)}
        </Text>,
        cells(main.model, '', usage.ctxPct !== undefined ? `ctx ${pct(usage.ctxPct)}` : '', money(main.costUsd), false),
      ),
    )
    const mine = mainTask(phases)
    if (mine) {
      body.push(line('main-doing', `   ↳ ${mine.activeForm ?? mine.subject}`, { color: MUTED }))
      room -= 1
    }

    // An agent's rows: its own, its "doing" line, and the action row when selected.
    const { shown, selected } = visibleAgents(agents, d.selected, room, (a, isSel) => 1 + (doingOf(a) ? 1 : 0) + (isSel ? 1 : 0))
    shown.forEach((a) => {
      const isSel = a.id === selected?.id
      const going = GOING.has(a.status)
      const doing = doingOf(a)
      const tone = toneOf(a.status)
      const indent = '  '.repeat(a.depth)
      // Enter on a name selects that agent; on the selected one, opens its transcript.
      const press = () => (isSel ? act.open(a.id) : act.select(a.id))
      body.push(
        row(
          `agent-row-${a.id}`,
          [<Text color={ACCENT}>{isSel ? '▸' : ' '}</Text>, <Text color={THEME[tone]}>{glyph(a.status)}</Text>],
          <Button key={`agent-${a.id}`} label={a.name} plain onPress={press}>
            <Text bold={isSel} color={isSel ? ACCENT : 'text'}>
              {fit(`${indent}${a.name}`, c.name)}
            </Text>
          </Button>,
          cells(
            modelEffort(a.model, a.effort),
            a.tokens > 0 ? tokens(a.tokens) : '',
            cell(c.spark, a.spark, { color: THEME[tone] }),
            a.costUsd !== undefined ? money(a.costUsd) : '',
            false,
          ),
        ),
      )
      if (doing) {
        const branch = isLastSibling(agents, agents.indexOf(a)) ? '└─' : '├─'
        body.push(line(`doing-${a.id}`, `${indent}   ${branch} ${doing}`, { color: MUTED }))
      }
      if (isSel) {
        body.push(
          <Box key={`actions-${a.id}`} flexDirection="row" columnGap={2} marginLeft={c.lead + 1 + 2 * a.depth}>
            <Button
              key={`open-${a.id}`}
              label={columns >= 36 ? 'open transcript' : 'open'}
              hotkey="o"
              plain
              onPress={() => act.open(a.id)}
            />
            {going ? <Button key={`stop-${a.id}`} label="stop" hotkey="s" plain onPress={() => act.stop(a.id)} /> : null}
          </Box>,
        )
      }
    })
    if (agents.length === 0) body.push(line('no-agents', 'No agents yet.', { dimColor: true }))
    if (shown.length < agents.length) body.push(line('more', `+${agents.length - shown.length} more`, { dimColor: true }))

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
    if (usage.weekPct !== undefined && columns >= 36) {
      limits.push(<Text key="week" color={MUTED}>{`wk ${pct(usage.weekPct)}`}</Text>)
    }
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
    if (shown.length > 0) {
      // j and k walk the agents drawn, round the ends.
      const step = (by: number) => {
        const at = shown.findIndex((a) => a.id === selected?.id)
        const next = shown[at < 0 ? 0 : (at + by + shown.length) % shown.length]
        return next ? act.select(next.id) : Promise.resolve()
      }
      const hint = 'enter: select, again: open'
      const hintRoom = columns - 18
      body.push(
        <Box key="keys" flexDirection="row" columnGap={2}>
          <Button key="next" label="next" hotkey="j" plain dimColor onPress={() => step(1)} />
          <Button key="prev" label="prev" hotkey="k" plain dimColor onPress={() => step(-1)} />
          {hintRoom >= 12 ? (
            <Text key="enter" dimColor wrap="truncate-end">
              {fit(hint, hintRoom)}
            </Text>
          ) : null}
        </Box>,
      )
    }
  }

  // Spec §6.3: 1 agents, 2 phases, 3 both; each key is its place in the row.
  const isRoomy = columns >= 50
  const tabButton = (key: HqTab, label: string, hotkey: string) => {
    const on = tab === key
    const text = isRoomy ? ` ${label} ` : label
    return (
      <Button key={`tab-${key}`} label={label} hotkey={hotkey} plain dimColor={!on} onPress={() => act.setTab(key)}>
        {on ? (
          <Text bold color="inverseText" backgroundColor={ACCENT}>
            {text}
          </Text>
        ) : (
          <Text>{text}</Text>
        )}
      </Button>
    )
  }
  return (
    <Box flexDirection="column">
      <Box key="tabs" flexDirection="row" columnGap={isRoomy ? 2 : 1} marginBottom={1}>
        {isRoomy ? <Text bold>SESSION</Text> : null}
        {tabButton('agents', 'agents', '1')}
        {tabButton('phases', 'phases', '2')}
        {tabButton('both', 'both', '3')}
      </Box>
      {body}
    </Box>
  )
}
