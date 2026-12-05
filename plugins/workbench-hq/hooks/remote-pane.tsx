// The pane Desktop, VS Code and phones draw, as VSCode.dc.html and
// Main.dc.html do: a phase stepper with "Now" and "Next", usage tiles, agent
// rows that expand into a card (Svg sparkline, Open transcript, Stop), phase
// cards and the phase under way as a checklist.
import type { RenderElement, TextProps } from 'claude-code'

import type { HqTab, Task } from '../types'
import {
  ACCENT,
  GOING,
  MUTED,
  NO_AGENT,
  THEME,
  activeTask,
  bodyRoom,
  byModelLine,
  currentPhase,
  duration,
  fit,
  glyph,
  isOpen,
  mainRow,
  modelEffort,
  money,
  pct,
  taskTime,
  taskWho,
  toneOf,
  tokens,
  totals,
  usageLine,
  visibleAgents,
  width,
} from './common'
import type { Draw, RemoteKit } from './common'
import { HEX, STEPPER_MAX, barSvg, phaseIconSvg, sparkSvg, stepperSvg } from './svg'

// What each block takes of the pane's rows, for the agent list's cap.
const STEPPER_ROWS = 4
const TILE_ROWS = 4
// The AGENTS caption (with the space above it), the main row and by model.
const AGENT_CHROME_ROWS = 4
// An agent's row, and its card once expanded.
const AGENT_ROWS = 1
const CARD_ROWS = 6
// What a row keeps beside an agent's name: its dot, model and cost.
const NAME_ROOM = 16

export function remotePane(k: RemoteKit, d: Draw): RenderElement {
  const { Box, Text, Button, Svg } = k
  const { phases, agents, usage, tab, columns, now, act } = d
  const names = new Map(agents.map((a) => [a.id, a.name]))
  const at = currentPhase(phases)
  const nameRoom = Math.max(4, columns - NAME_ROOM)
  const fitted = (text: string, props: TextProps = {}, room = columns) => (
    <Text wrap="truncate-end" {...props}>
      {fit(text, room)}
    </Text>
  )
  const caption = (key: string, title: string, summary: string) => (
    <Box key={key} flexDirection="row" justifyContent="space-between" paddingTop={1} columnGap={1}>
      <Text size="caption" bold color={MUTED}>
        {fit(title, columns)}
      </Text>
      {summary && columns - width(title) - 2 >= 4
        ? fitted(summary, { size: 'caption', color: MUTED, tabular: true }, columns - width(title) - 2)
        : null}
    </Box>
  )
  let room = bodyRoom(d.rows)
  const body: RenderElement[] = []

  // The stepper: where the session is among its phases, now and next. Past
  // STEPPER_MAX phases the dots would crowd, and the heading alone says it.
  if (tab !== 'agents' && phases.length > 0) {
    const phase = phases[at]
    const nowTask = activeTask(phases, at)
    const next = (phase?.tasks ?? []).filter((t) => t.status === 'pending').map((t) => t.subject)
    const stepAlt = phases.map((p) => `${p.name} ${p.state === 'pending' ? 'not started' : p.state}`).join(', ')
    const side = nowTask
      ? [taskWho(nowTask, names), taskTime(nowTask, now)]
          .filter(Boolean)
          .map((s) => ` · ${s}`)
          .join('')
      : ''
    // Who and how long, while the task's own words keep eight cells.
    const nowSide = columns - 5 - width(side) >= 8 ? side : ''
    body.push(
      <Box key="stepper" flexDirection="column" gap="xs">
        {phases.length <= STEPPER_MAX ? (
          <Svg source={stepperSvg(phases)} alt={`Phases: ${stepAlt}`} height={14} />
        ) : null}
        {fitted(`Phase ${at + 1} of ${phases.length} · ${phase?.name ?? ''}`, { weight: 'semibold', size: 'heading' })}
        {nowTask ? (
          <Text wrap="truncate-end">
            <Text color={MUTED}>Now: </Text>
            <Text weight="semibold">{fit(nowTask.activeForm ?? nowTask.subject, Math.max(1, columns - 5 - width(nowSide)))}</Text>
            <Text color={MUTED}>{nowSide}</Text>
          </Text>
        ) : null}
        {next.length > 0 ? fitted(`Next: ${next.join(', ')}`, { color: MUTED }) : null}
      </Box>,
    )
    room -= STEPPER_ROWS
  }

  if (tab !== 'phases') {
    if (tab === 'agents') {
      // Tiles: the session's cost and the two limits.
      const tile = (key: string, label: string, value: string, frac?: number) => (
        <Box key={key} flexDirection="column" flexGrow={1} borderStyle="round" borderColor="promptBorder" paddingX={1}>
          <Text size="caption" color={MUTED} wrap="truncate-end">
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
      room -= TILE_ROWS
    }
    body.push(caption('agents-head', 'AGENTS', usageLine(usage)))
    room -= AGENT_CHROME_ROWS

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
    const main = mainRow(usage, agents)
    body.push(
      row('main', <Text color={ACCENT}>●</Text>, fitted('Main session', { weight: 'medium' }, nameRoom), fit(main.model, 14), money(main.costUsd)),
    )

    const { shown, selected } = visibleAgents(agents, d.selected, room, (_, isSel) => AGENT_ROWS + (isSel ? CARD_ROWS : 0))
    for (const a of shown) {
      const isSel = a.id === selected?.id
      const tone = toneOf(a.status)
      const going = GOING.has(a.status)
      // A press opens the agent's card; on the open one, closes it.
      const press = () => act.select(isSel ? NO_AGENT : a.id)
      body.push(
        <Box key={`agent-box-${a.id}`} flexDirection="column" marginLeft={2 * a.depth}>
          {row(
            `agent-row-${a.id}`,
            <Text color={THEME[tone]}>{glyph(a.status)}</Text>,
            <Button key={`agent-${a.id}`} label={fit(a.name, nameRoom)} plain dimColor={!isSel} onPress={press} />,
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
                [modelEffort(a.model, a.effort), a.tokens > 0 ? `${tokens(a.tokens)} tok` : '', going ? duration(a.elapsedMs) : a.status]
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
    }
    if (agents.length === 0) body.push(fitted('No agents yet.', { dimColor: true }))
    if (shown.length < agents.length) body.push(fitted(`+${agents.length - shown.length} more`, { dimColor: true }))
    const byModel = byModelLine(usage, agents)
    if (byModel) body.push(fitted(byModel, { size: 'footnote', color: MUTED }))
  }

  if (tab !== 'agents') {
    const taskRow = (task: Task) => {
      const isActive = task.status === 'in_progress'
      const isDone = task.status === 'completed'
      const side = [taskWho(task, names), taskTime(task, now)].filter(Boolean).join(' · ')
      const showSide = side !== '' && columns - width(side) - 4 >= 8
      return (
        <Box key={`task-${task.id}`} flexDirection="row" columnGap={1} paddingX={1}>
          <Text color={isActive ? THEME.run : isDone ? THEME.done : MUTED}>{isActive ? '■' : isDone ? '✓' : '□'}</Text>
          <Box flexGrow={1} flexShrink={1}>
            {fitted(
              isActive ? (task.activeForm ?? task.subject) : task.subject,
              { weight: isActive ? 'semibold' : 'regular', color: isDone ? MUTED : 'text', strikethrough: isDone },
              columns - 4 - (showSide ? width(side) + 1 : 0),
            )}
          </Box>
          {showSide ? (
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
            {fitted(`${done} of ${total} tasks`, { weight: 'semibold' }, columns - 6)}
            <Text color={MUTED} tabular>
              {pct(total ? (done / total) * 100 : 0)}
            </Text>
          </Box>
          <Svg source={barSvg(total ? done / total : 0, 280, 6)} alt={`${done} of ${total} tasks done`} height={6} />
        </Box>,
      )
      phases.forEach((phase, i) => {
        const stateAlt = phase.state === 'pending' ? 'Not started' : phase.state === 'done' ? 'Done' : 'In progress'
        body.push(
          <Box
            key={`phase-${i}`}
            flexDirection="column"
            borderStyle="round"
            borderColor={phase.state === 'active' ? THEME.run : 'promptBorder'}
            paddingX={1}
          >
            <Box flexDirection="row" alignItems="center" columnGap={1}>
              <Svg source={phaseIconSvg(phase.state)} alt={stateAlt} width={16} height={16} />
              <Box flexGrow={1} flexShrink={1}>
                {fitted(phase.name, { weight: 'semibold' }, columns - 12)}
              </Box>
              <Text mono tabular color={MUTED}>{`${phase.done}/${phase.total}`}</Text>
            </Box>
            {isOpen(phases, i) ? phase.tasks.map(taskRow) : null}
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
