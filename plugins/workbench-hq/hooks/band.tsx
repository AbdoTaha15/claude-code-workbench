// The band above the prompt: one row of coloured segments and a separate
// open control. The terminal draws block bars and a plain hotkey Button;
// Desktop, VS Code and phones an Svg bar and a native "Open HQ" Button.
// Both fit the row to `bodyColumns` the same way (`layout`).
import type { Color, RenderElement, TextProps } from 'claude-code'

import type { Task } from '../types'
import {
  ACCENT,
  MUTED,
  THEME,
  TRACK,
  activeTask,
  clamp,
  crewOf,
  currentPhase,
  fit,
  limitTone,
  money,
  pct,
  totals,
  width,
} from './common'
import type { Kit, RemoteKit, View } from './common'
import { barSvg } from './svg'

// Two cells between segments.
const GAP = 2
// `now:` takes the room left over, at least this much of it.
const NOW_MIN = 16
// What the Svg bar and the "Open HQ" Button take, in cells (an estimate:
// a remote surface measures them itself).
export const SVG_BAR_CELLS = 12
export const OPEN_BUTTON_CELLS = 9

// The order a narrow band drops its segments in, first to last; the phase's
// title is never dropped, only cut.
const KEEP = {
  completed: 1,
  limit: 2,
  failed: 3,
  waiting: 4,
  now: 5,
  bar: 6,
  running: 7,
  count: 8,
  cost: 9,
  open: 10,
  phase: 11,
} as const

/** One segment: its cells, its place in the drop order, and its drawing in `room` cells. */
type Seg = { id: keyof typeof KEEP; cells: number; draw: (room: number) => RenderElement }

/**
 * Fits the two sides to `columns`: drops the segment least needed until all
 * fit, then gives `now:` what is left and cuts the phase's title where even
 * it alone is too wide. A spacer between the sides costs one more gap.
 */
function layout(left: Seg[], right: Seg[], columns: number): (s: Seg) => number {
  const span = () => {
    const segs = [...left, ...right]
    const gaps = GAP * Math.max(0, segs.length - 1) + (left.length && right.length ? GAP : 0)
    return segs.reduce((n, s) => n + s.cells, 0) + gaps
  }
  while (left.length + right.length > 1 && span() > columns) {
    const drop = [...left, ...right].reduce((a, b) => (KEEP[b.id] < KEEP[a.id] ? b : a))
    const from = left.includes(drop) ? left : right
    from.splice(from.indexOf(drop), 1)
  }
  const spare = columns - span()
  return (s) => (s.id === 'now' ? s.cells + Math.max(0, spare) : s.id === 'phase' ? Math.max(1, s.cells + Math.min(0, spare)) : s.cells)
}

type Parts = { phaseTitle: string; done: number; total: number; now: Task | undefined }

function partsOf(v: View, sep: string): Parts | undefined {
  if (v.phases.length === 0) return undefined
  const at = currentPhase(v.phases)
  return {
    phaseTitle: `Phase ${at + 1}/${v.phases.length}${sep}${v.phases[at]?.name ?? ''}`,
    ...totals(v.phases),
    now: activeTask(v.phases, at),
  }
}

// The right side's chips, cost and limit, drawn as Text on both trees.
function chips(k: Kit, v: View, textProps: TextProps): Seg[] {
  const { Text } = k
  const { running, waiting, completed, failed } = crewOf(v.agents)
  const out: Seg[] = []
  const chip = (id: Seg['id'], text: string, color?: Color) =>
    out.push({
      id,
      cells: width(text),
      draw: () => (
        <Text key={id} color={color} {...textProps}>
          {text}
        </Text>
      ),
    })
  if (running) chip('running', `● ${running}`, THEME.run)
  if (waiting) chip('waiting', `○ ${waiting}`, THEME.wait)
  if (completed) chip('completed', `✓ ${completed}`, THEME.done)
  if (failed) chip('failed', `✗ ${failed}`, THEME.fail)
  chip('cost', money(v.usage.costUsd))
  const p = v.usage.fiveHourPct
  if (p !== undefined) chip('limit', `5h ${pct(p)}`, p >= 75 ? limitTone(p) : MUTED)
  return out
}

function nowSeg(k: Kit, now: Task | undefined): Seg[] {
  if (!now) return []
  const { Text } = k
  const text = `now: ${now.activeForm ?? now.subject}`
  return [
    {
      id: 'now',
      cells: Math.min(NOW_MIN, width(text)),
      draw: (room) => (
        <Text key="now" color={MUTED} wrap="truncate-end">
          {fit(text, room)}
        </Text>
      ),
    },
  ]
}

function row(k: Kit, left: Seg[], right: Seg[], columns: number, alignItems?: 'center'): RenderElement {
  const { Box } = k
  const roomOf = layout(left, right, columns)
  return (
    <Box
      flexDirection="row"
      alignItems={alignItems}
      columnGap={GAP}
      width={columns}
      justifyContent={left.length ? 'flex-start' : 'flex-end'}
    >
      {left.map((s) => s.draw(roomOf(s)))}
      {left.length && right.length ? <Box flexGrow={1} /> : null}
      {right.map((s) => s.draw(roomOf(s)))}
    </Box>
  )
}

/** The terminal's band: bold phase, a block bar in two colours, chips, `o: open`. */
export function terminalBand(k: Kit, v: View, columns: number, open: () => Promise<unknown>): RenderElement {
  const { Box, Text, Button } = k
  const left: Seg[] = []
  const p = partsOf(v, ' ')
  if (p) {
    left.push({
      id: 'phase',
      cells: width(p.phaseTitle),
      draw: (room) => (
        <Text key="phase" bold color="text" wrap="truncate-end">
          {fit(p.phaseTitle, room)}
        </Text>
      ),
    })
    const bw = clamp(p.total, 5, columns < 100 ? 8 : 12)
    const filled = p.total > 0 ? Math.round((p.done / p.total) * bw) : 0
    left.push({
      id: 'bar',
      cells: bw,
      draw: () => (
        <Box key="bar" flexDirection="row" flexShrink={0}>
          <Text color={ACCENT}>{'█'.repeat(filled)}</Text>
          <Text color={TRACK}>{'█'.repeat(bw - filled)}</Text>
        </Box>
      ),
    })
    const count = `${p.done}/${p.total}`
    left.push({ id: 'count', cells: width(count), draw: () => <Text key="count">{count}</Text> })
    left.push(...nowSeg(k, p.now))
  }
  // `o: open`, the plain Button's own drawing.
  const right = [
    ...chips(k, v, {}),
    { id: 'open', cells: 7, draw: () => <Button key="open" label="open" hotkey="o" plain dimColor onPress={open} /> } as Seg,
  ]
  return row(k, left, right, columns)
}

/** Desktop, VS Code and phones: the same parts, an Svg bar and an "Open HQ" Button. */
export function remoteBand(k: RemoteKit, v: View, columns: number, open: () => Promise<unknown>): RenderElement {
  const { Text, Button, Svg } = k
  const left: Seg[] = []
  const p = partsOf(v, ' · ')
  if (p) {
    left.push({
      id: 'phase',
      cells: width(p.phaseTitle),
      draw: (room) => (
        <Text key="phase" weight="semibold" wrap="truncate-end">
          {fit(p.phaseTitle, room)}
        </Text>
      ),
    })
    const alt = `${p.done} of ${p.total} tasks done`
    left.push({
      id: 'bar',
      cells: SVG_BAR_CELLS,
      draw: () => <Svg key="bar" source={barSvg(p.total ? p.done / p.total : 0, 96, 6)} alt={alt} width={96} height={6} />,
    })
    const count = `${p.done}/${p.total}`
    left.push({ id: 'count', cells: width(count), draw: () => <Text key="count" tabular>{count}</Text> })
    left.push(...nowSeg(k, p.now))
  }
  const right = [
    ...chips(k, v, { tabular: true }),
    { id: 'open', cells: OPEN_BUTTON_CELLS, draw: () => <Button key="open" label="Open HQ" hotkey="o" onPress={open} /> } as Seg,
  ]
  return row(k, left, right, columns, 'center')
}
