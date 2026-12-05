import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'

import type { AgentVM, HqTab, HqUsage, Task } from '../types'
import { groupPhases } from './model'
import { bandText } from './view'

const SURFACES = ['terminal', 'desktop', 'vscode'] as const
const REMOTE = ['desktop', 'vscode'] as const
const PLUGIN = 'workbench-hq'

// --- Fixtures ----------------------------------------------------------------

const task = (id: string, phase: string, status: Task['status'], extra: Partial<Task> = {}): Task => ({
  id,
  subject: `Task ${id}`,
  status,
  phase,
  ...extra,
})

// Five phases, 13 tasks, 6 done; the third phase is under way.
const TASKS: Task[] = [
  task('1', 'Recon', 'completed'),
  task('2', 'Recon', 'completed'),
  task('3', 'Plan', 'completed'),
  task('4', 'Plan', 'completed'),
  task('5', 'Plan', 'completed'),
  task('6', 'Mockups', 'completed', { subject: 'Sketch the band' }),
  task('7', 'Mockups', 'in_progress', {
    subject: 'Build desktop pane',
    activeForm: 'Building desktop pane',
    agentId: 'a1',
    startedAt: 40_000,
  }),
  task('8', 'Mockups', 'pending', { subject: 'Draw agent rows' }),
  task('9', 'Mockups', 'pending'),
  task('10', 'Build', 'pending'),
  task('11', 'Build', 'pending'),
  task('12', 'Ship', 'pending'),
  task('13', 'Ship', 'pending'),
]

const vm = (id: string, extra: Partial<AgentVM> = {}): AgentVM => ({
  id,
  depth: 0,
  name: `agent ${id}`,
  status: 'running',
  label: `Working on ${id}`,
  tokens: 12_300,
  spark: '▁▃▅█',
  elapsedMs: 72_000,
  ...extra,
})

const AGENTS: AgentVM[] = [
  vm('a1', { name: 'reviewer', model: 'claude-sonnet', effort: 'high', costUsd: 0.42 }),
  vm('a2', { name: 'explorer', model: 'claude-haiku', costUsd: 0.1 }),
  vm('a3', { name: 'planner', status: 'completed', model: 'claude-haiku', costUsd: 0.25 }),
]

const USAGE: HqUsage = { costUsd: 5.02, fiveHourPct: 34, weekPct: 12, model: 'claude-opus', effort: 'xhigh', ctxPct: 25 }

type Seed = { tasks?: unknown; agents?: AgentVM[]; usage?: HqUsage; tab?: HqTab }

// The plugin's `$.state` as the data hooks would have left it, answered
// beneath the plugin. A key not seeded (the tab or the selection, in the
// tests that press) falls through to the kit's own store, which a press writes to.
function seed(on: On, s: Seed): void {
  const values = new Map<string, unknown>()
  if (s.tasks !== undefined) values.set('tasks', { shape: 'tasks-1', value: s.tasks })
  if (s.agents) values.set('agents', s.agents)
  if (s.usage) values.set('usage', s.usage)
  if (s.tab) values.set('tab', s.tab)
  on('state.get', (_, e, next) =>
    e.plugin === PLUGIN && values.has(e.key) ? { value: { value: values.get(e.key), version: 1 } } : next(e),
  )
}

const BAND = (bodyColumns: number) =>
  ({
    plugin: PLUGIN,
    component: 'AbovePrompt',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns,
      scroll: { offset: 0, bodyRows: 9 },
      view: {},
    },
  }) as const

const PANE = (bodyColumns: number, rows: number) =>
  ({
    plugin: PLUGIN,
    component: 'Pane',
    requestId: 'workbench-hq',
    viewport: { columns: bodyColumns + 4, rows },
    props: {
      title: 'HQ',
      isFocused: true,
      bodyColumns,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: rows - 4 },
      view: {},
    },
  }) as const

const info = (id: string, extra: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  description: `Task ${id}`,
  type: 'general-purpose',
  status: 'running',
  kind: 'local_agent',
  taskStatus: 'running',
  label: `Working on ${id}`,
  startTime: 1_000,
  cwd: '/repo',
  tokenCount: 0,
  tokenSamples: [],
  hasRow: true,
  ...extra,
})

type Found = { type: string; text: string; props: Record<string, unknown> }
type Finder = { findAll: (q: { type?: string; text?: string | RegExp }) => Promise<Found[]> }

// What the drawing shows as words: its Texts and its Buttons' labels (the
// remote tree's agent names are Buttons).
async function shows(ui: Finder, text: string | RegExp): Promise<Found | undefined> {
  const found = [...(await ui.findAll({ type: 'Text', text })), ...(await ui.findAll({ type: 'Button', text }))]
  return found[0]
}

// The Text exactly `text`, for its props.
async function cell(ui: Finder, text: string): Promise<Found | undefined> {
  return (await ui.findAll({ type: 'Text', text })).find((t) => t.text === text)
}

// --- bandText ----------------------------------------------------------------

test('bandText reads phase, progress, the active task, agents, cost and limit', () => {
  expect(bandText(groupPhases(TASKS), USAGE, AGENTS)).toBe(
    'Phase 3/5 Mockups ▓▓▓░░ 6/13 · now: Building desktop pane · ● 2 running ✓ 1 · $5.02 · 5h 34%',
  )
  expect(bandText([], { costUsd: 0 }, [])).toBeNull()
  // Agents alone: no phase part; tasks alone: no agents part.
  expect(bandText([], { costUsd: 1.5 }, [vm('x')])).toBe('● 1 running · $1.50')
  expect(bandText(groupPhases([task('1', 'Tasks', 'completed')]), { costUsd: 0 }, [])).toBe(
    'Phase 1/1 Tasks ▓▓▓▓▓ 1/1 · $0.00',
  )
})

// --- Band --------------------------------------------------------------------

test('band draws phase, a two-colour bar, the active task, agents and cost as coloured segments', async ($, on) => {
  const opened: unknown[] = []
  on('ui.open', (_, e) => {
    opened.push(e)
    return { value: { isPlaced: true } }
  })
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND(120), surface })
    const title = surface === 'terminal' ? 'Phase 3/5 Mockups' : 'Phase 3/5 · Mockups'
    expect((await cell(ui, title))?.props.bold ?? (await cell(ui, title))?.props.weight).toBeTruthy()
    expect(await shows(ui, /6\/13/)).toBeDefined()
    expect(await shows(ui, 'now: Building desktop pane')).toBeDefined()
    // Running blue, done green, by theme key.
    expect((await cell(ui, '● 2'))?.props.color).toBe('suggestion')
    expect((await cell(ui, '✓ 1'))?.props.color).toBe('success')
    expect(await cell(ui, '$5.02')).toBeDefined()
    expect(await cell(ui, '5h 34%')).toBeDefined()
    if (surface === 'terminal') {
      // The bar: filled cells in the accent, the rest in the track colour.
      const filled = (await ui.findAll({ type: 'Text', text: /^█+$/ })).map((t) => t.props.color)
      expect(filled).toEqual(['claude', 'subtle'])
      expect((await ui.find({ type: 'Button', key: 'open' }))?.props.hotkey).toBe('o')
    } else {
      expect(await ui.find({ type: 'Svg' })).toBeDefined()
      expect((await ui.find({ type: 'Button', key: 'open' }))?.props.label).toBe('Open HQ')
    }
    opened.length = 0
    await ui.press({ key: 'open' })
    expect(opened).toMatchObject([{ id: 'workbench-hq' }])
    await ui.unmount()

    // Narrow: every segment cut or dropped to fit the band's width.
    const narrow = await $.ui.mount({ ...BAND(30), surface })
    const texts = await narrow.findAll({ type: 'Text' })
    for (const t of texts) expect([...t.text].length).toBeLessThanOrEqual(30)
    if (surface === 'terminal') {
      expect(texts.reduce((n, t) => n + [...t.text].length, 0)).toBeLessThanOrEqual(30)
    }
    expect(await shows(narrow, /Phase/)).toBeDefined()
    await narrow.unmount()
  }
})

test('band hidden with no tasks and no agents', async ($, on) => {
  // Stands for what is beneath the plugin's row.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>beneath</Text>
  })
  seed(on, { tasks: [], agents: [], usage: USAGE })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND(120), surface })
    expect((await ui.find({ type: 'Text' }))?.text).toBe('beneath')
    expect(await ui.find({ type: 'Text', text: /Phase/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('band yields to a survey', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>beneath</Text>
  })
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE })
  for (const surface of SURFACES) {
    const band = BAND(120)
    const ui = await $.ui.mount({ ...band, props: { ...band.props, hasSurvey: true }, surface })
    expect((await ui.find({ type: 'Text' }))?.text).toBe('beneath')
    await ui.unmount()
  }
})

test('band draws tasks that are not a list as none, and never throws', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>beneath</Text>
  })
  seed(on, { tasks: { broken: true }, agents: [], usage: USAGE, tab: 'phases' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND(120), surface })
    expect((await ui.find({ type: 'Text' }))?.text).toBe('beneath')
    await ui.unmount()
    // The pane draws it as no tasks, with no clock to read either.
    const pane = await $.ui.mount({ ...PANE(80, 40), surface })
    expect((await pane.find({ type: 'Text', text: /No tasks/ }))?.text).toBe('No tasks yet.')
    await pane.unmount()
  }
})

// --- Pane: phases ------------------------------------------------------------

test('terminal Phases tab: aligned phase rows, the open phase with its tasks', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE, tab: 'phases' })
  const ui = await $.ui.mount({ ...PANE(80, 40), surface: 'terminal' })
  expect(await cell(ui, 'PHASES')).toBeDefined()
  expect(await cell(ui, 'phase 3/5 · 6/13 · 46%')).toBeDefined()
  // Done phases are one row each, in green; the active phase in blue.
  expect((await cell(ui, '✓ 1 Recon'))?.props.color).toBe('success')
  expect((await cell(ui, '2/2'))?.props.color).toBe('success')
  expect((await cell(ui, '◐ 3 Mockups'))?.props.color).toBe('suggestion')
  expect(await cell(ui, '1/4')).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Task 1$/ })).toBeUndefined()
  // The active task in the accent colour, with its agent and time.
  expect((await cell(ui, '  ▸ [■] '))?.props.color).toBe('claude')
  expect((await cell(ui, 'Building desktop pane'))?.props.color).toBe('claude')
  expect(await cell(ui, ' reviewer')).toBeDefined()
  expect(await cell(ui, '1m00s')).toBeDefined()
  expect(await cell(ui, '    [x] ')).toBeDefined()
  expect(await cell(ui, 'Draw agent rows')).toBeDefined()
  // Phases not yet up stay collapsed.
  expect(await cell(ui, '○ 4 Build')).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Task 10/ })).toBeUndefined()
  // No agent rows on the Phases tab.
  expect(await shows(ui, /explorer/)).toBeUndefined()
  // The terminal draws no Svg: it has none.
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  await ui.unmount()
})

test('desktop and VS Code Phases tab: stepper, progress bar and phase cards', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE, tab: 'phases' })
  for (const surface of REMOTE) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    const svgs = await ui.findAll({ type: 'Svg' })
    expect(svgs.some((s) => /^Phases: Recon done/.test(String(s.props.alt)))).toBe(true)
    expect(svgs.some((s) => s.props.alt === '6 of 13 tasks done')).toBe(true)
    expect(await cell(ui, 'Phase 3 of 5 · Mockups')).toBeDefined()
    expect(await cell(ui, 'Next: Draw agent rows, Task 9')).toBeDefined()
    expect(await cell(ui, 'Recon')).toBeDefined()
    expect(await cell(ui, '1/4')).toBeDefined()
    expect(await cell(ui, 'reviewer · 1m00s')).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Task 10/ })).toBeUndefined()
    // Each phase a bordered card.
    const cards = (await ui.findAll({ type: 'Box' })).filter((b) => b.props.borderStyle === 'round')
    expect(cards.length).toBe(5)
    expect(await shows(ui, /explorer/)).toBeUndefined()
    await ui.unmount()
  }
})

// --- Pane: tabs and agents ----------------------------------------------------

test('pressing 2 then 1 switches tabs', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  // The tab is not seeded: it starts as both, stacked.
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    expect(await shows(ui, /Mockups/)).toBeDefined()
    expect(await shows(ui, /explorer/)).toBeDefined()

    // 2: Phases.
    await ui.press({ key: 'tab-phases' })
    expect(await shows(ui, /Mockups/)).toBeDefined()
    expect(await shows(ui, /explorer/)).toBeUndefined()

    // 1: Agents.
    await ui.press({ key: 'tab-agents' })
    expect(await shows(ui, /explorer/)).toBeDefined()
    expect(await shows(ui, /Mockups/)).toBeUndefined()
    expect(await shows(ui, 'opus·xhigh')).toBeDefined()
    expect(await cell(ui, '$4.25')).toBeDefined()
    expect(await cell(ui, 'by model: opus $4.25 · sonnet $0.42 · haiku $0.35')).toBeDefined()

    await ui.press({ key: 'tab-both' })
    await ui.unmount()
  }
})

test('the tab Buttons are Agents 1, Phases 2, Both 3, in that order', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    const tabs = (await ui.findAll({ type: 'Button' })).filter((b) => b.key?.startsWith('tab-'))
    expect(tabs.map((b) => [b.key, b.props.hotkey])).toEqual([
      ['tab-agents', '1'],
      ['tab-phases', '2'],
      ['tab-both', '3'],
    ])
    await ui.unmount()
  }
})

test('terminal agents table: header, columns, colours and totals', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: [], agents: AGENTS, usage: USAGE, tab: 'agents' })
  const ui = await $.ui.mount({ ...PANE(80, 40), surface: 'terminal' })
  for (const title of ['AGENTS', 'model·effort', 'tokens', 'trend', 'cost']) expect(await cell(ui, title)).toBeDefined()
  // The main row: model·effort, context in the trend column, its own cost.
  expect(await cell(ui, 'main')).toBeDefined()
  expect(await cell(ui, 'opus·xhigh')).toBeDefined()
  expect(await cell(ui, 'ctx 25%')).toBeDefined()
  expect(await cell(ui, '$4.25')).toBeDefined()
  // A running agent: blue glyph and sparkline; a finished one green.
  expect(await cell(ui, 'reviewer')).toBeDefined()
  expect(await cell(ui, 'sonnet·high')).toBeDefined()
  expect(await cell(ui, '12.3k')).toBeDefined()
  expect((await ui.findAll({ type: 'Text', text: '●' })).map((t) => t.props.color)).toEqual(['suggestion', 'suggestion'])
  expect((await cell(ui, '✓'))?.props.color).toBe('success')
  expect((await ui.findAll({ type: 'Text', text: '▁▃▅█' })).map((t) => t.props.color)).toEqual([
    'suggestion',
    'suggestion',
    'success',
  ])
  // The doing line: tree glyph, label and (going only) elapsed time.
  expect(await cell(ui, '   ├─ Working on a1 · 1m12s')).toBeDefined()
  expect(await cell(ui, '   └─ Working on a3')).toBeDefined()
  // Totals with a coloured 5h bar, the week, and the key hints.
  expect(await cell(ui, '$5.02')).toBeDefined()
  expect(await cell(ui, ' 34%')).toBeDefined()
  expect(await cell(ui, 'wk 12%')).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'next' }))?.props.hotkey).toBe('j')
  expect((await ui.find({ type: 'Button', key: 'prev' }))?.props.hotkey).toBe('k')
  await ui.unmount()
})

test('desktop and VS Code agents: tiles, rows and an expanded card for the selected agent', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: [], agents: AGENTS, usage: USAGE, tab: 'agents' })
  for (const surface of REMOTE) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    expect(await cell(ui, 'Session cost')).toBeDefined()
    expect(await cell(ui, '5-hour limit')).toBeDefined()
    expect(await cell(ui, 'Weekly limit')).toBeDefined()
    expect(await cell(ui, '$5.02 · 5h 34% · wk 12%')).toBeDefined()
    expect(await cell(ui, 'Main session')).toBeDefined()
    expect((await ui.find({ type: 'Button', key: 'agent-a2' }))?.props.label).toBe('explorer')
    // The first running agent is selected: its card shows what it does,
    // its figures, a sparkline and its actions.
    expect(await cell(ui, 'Working on a1')).toBeDefined()
    expect(await cell(ui, 'sonnet·high · 12.3k tok · 1m12s')).toBeDefined()
    expect((await ui.findAll({ type: 'Svg' })).some((s) => s.props.alt === 'Tokens over time for reviewer')).toBe(true)
    expect(await cell(ui, 'Working on a2')).toBeUndefined()
    await ui.unmount()
  }
})

test('one agent is selected: only it shows Open and Stop, and a press moves it', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: [], agents: AGENTS, usage: USAGE, tab: 'agents' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    const actions = async () =>
      (await ui.findAll({ type: 'Button' })).map((b) => b.key ?? '').filter((k) => /^(open|stop)-/.test(k))
    expect(await actions()).toEqual(['open-a1', 'stop-a1'])
    // A finished agent: Open, no Stop.
    await ui.press({ key: 'agent-a3' })
    expect(await actions()).toEqual(['open-a3'])
    await ui.press({ key: 'agent-a2' })
    expect(await actions()).toEqual(['open-a2', 'stop-a2'])
    if (surface === 'terminal') {
      expect((await ui.find({ type: 'Button', key: 'open-a2' }))?.props.hotkey).toBe('o')
      expect((await ui.find({ type: 'Button', key: 'stop-a2' }))?.props.hotkey).toBe('s')
      // j and k walk the list, round the ends.
      await ui.press({ key: 'next' })
      expect(await actions()).toEqual(['open-a3'])
      await ui.press({ key: 'next' })
      expect(await actions()).toEqual(['open-a1', 'stop-a1'])
      await ui.press({ key: 'prev' })
      expect(await actions()).toEqual(['open-a3'])
      expect((await cell(ui, '▸'))?.props.color).toBe('claude')
    }
    await ui.press({ key: 'agent-a1' })
    await ui.unmount()
  }
})

test('Stop calls TaskStop with the agent id; Open shows its transcript', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  const calls: unknown[] = []
  on('tool.call', (_, e) => {
    calls.push(e)
    return { result: { message: 'stopped' } }
  })
  const views: unknown[] = []
  on('ui.view', (_, e) => {
    views.push(e)
    return { value: {} }
  })
  seed(on, { tasks: [], agents: AGENTS, usage: USAGE, tab: 'agents' })
  for (const surface of SURFACES) {
    calls.length = 0
    views.length = 0
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    await ui.press({ key: 'agent-a2' })
    await ui.press({ key: 'stop-a2' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ tool: 'TaskStop', task_id: 'a2' })
    await ui.press({ key: 'open-a2' })
    expect(views).toEqual([{ agentId: 'a2' }])
    await ui.press({ key: 'agent-a1' })
    await ui.unmount()
  }
})

test('agent rows fit bodyColumns and show +N more', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  // 25 agents, the newest running ones first as agentTree orders them.
  const many = Array.from({ length: 25 }, (_, i) =>
    vm(`agent-${i}`, {
      name: `a-very-long-agent-name-number-${i}`,
      model: 'claude-sonnet-with-a-long-id',
      effort: 'high',
      label: 'Reading every file in the repository to find the config loader',
      costUsd: 1.234,
      status: i < 20 ? 'running' : 'completed',
    }),
  )
  seed(on, { tasks: TASKS, agents: many, usage: USAGE, tab: 'agents' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE(40, 20), surface })
    const texts = await ui.findAll({ type: 'Text' })
    expect(texts.length).toBeGreaterThan(0)
    for (const t of texts) expect([...t.text].length).toBeLessThanOrEqual(40)
    for (const b of await ui.findAll({ type: 'Button' })) expect([...b.text].length).toBeLessThanOrEqual(40)
    // The first agents listed are drawn; the rest are counted.
    expect(await shows(ui, /^a-very-long-agent/)).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'agent-agent-24' })).toBeUndefined()
    const more = await ui.find({ type: 'Text', text: /^\+\d+ more$/ })
    expect(more).toBeDefined()
    const shown = (await ui.findAll({ type: 'Button' })).filter((b) => b.key?.startsWith('agent-'))
    expect(Number(/\d+/.exec(more?.text ?? '')?.[0]) + shown.length).toBe(25)
    await ui.unmount()
  }
})

test('the terminal agents table drops trend, then model, as the pane narrows', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: [], agents: AGENTS, usage: USAGE, tab: 'agents' })
  const wide = await $.ui.mount({ ...PANE(80, 40), surface: 'terminal' })
  expect(await cell(wide, 'trend')).toBeDefined()
  await wide.unmount()
  const mid = await $.ui.mount({ ...PANE(48, 40), surface: 'terminal' })
  expect(await cell(mid, 'trend')).toBeUndefined()
  expect(await cell(mid, 'model·effort')).toBeDefined()
  await mid.unmount()
  const narrow = await $.ui.mount({ ...PANE(30, 40), surface: 'terminal' })
  expect(await cell(narrow, 'model·effort')).toBeUndefined()
  expect(await cell(narrow, '$0.42')).toBeDefined()
  await narrow.unmount()
})

test('Both tab on desktop and VS Code: stepper, agents, then this phase as a checklist', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE })
  for (const surface of REMOTE) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    expect(await cell(ui, 'AGENTS')).toBeDefined()
    expect(await cell(ui, 'THIS PHASE')).toBeDefined()
    expect((await cell(ui, '■'))?.props.color).toBe('suggestion')
    expect((await cell(ui, 'Sketch the band'))?.props.strikethrough).toBe(true)
    expect(await cell(ui, 'Draw agent rows')).toBeDefined()
    await ui.unmount()
  }
})

// --- Command -----------------------------------------------------------------

test('/workbench-hq opens the pane', async ($, on) => {
  const registered: unknown[] = []
  on('command.register', (_, e) => {
    registered.push(e)
    return { value: { command: e.name } }
  })
  const opened: unknown[] = []
  on('ui.open', (_, e) => {
    opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: [] }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1, tokens: 0 }, rateLimits: [], cost: { usd: 0 } } }))
  on('session.model', () => ({ value: 'claude-opus' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(registered).toMatchObject([{ name: 'workbench-hq' }])
  const ran = await $.command.run({
    command: 'workbench-hq',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })
  expect(opened).toMatchObject([{ id: 'workbench-hq' }])
  expect(ran.text).toBeDefined()
})

// --- Demo data -----------------------------------------------------------------

const startSession = async ($: Engine, on: On) => {
  mock.clock(on, { now: 10_000_000 })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: [] }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1, tokens: 0 }, rateLimits: [], cost: { usd: 0 } } }))
  on('session.model', () => ({ value: 'claude-opus' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

test('demo_data on: the session starts with sample phases and agents', { options: { demo_data: true } }, async ($, on) => {
  await startSession($, on)
  const ui = await $.ui.mount({ ...PANE(80, 48), surface: 'terminal' })
  expect(await cell(ui, 'docs-research')).toBeDefined()
  expect(await cell(ui, '✓ 1 Recon')).toBeDefined()
  await ui.unmount()
})

test('demo_data off by default: no sample state', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>beneath</Text>
  })
  await startSession($, on)
  const band = await $.ui.mount({ ...BAND(120), surface: 'terminal' })
  expect((await band.find({ type: 'Text' }))?.text).toBe('beneath')
  await band.unmount()
})

// --- AgentRow ----------------------------------------------------------------

test('AgentRow appends model, tokens, a coloured sparkline and cost to the engine row', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine row</Text>
  })
  const props = {
    ...info('a1', {
      model: 'claude-sonnet',
      effort: 'high',
      tokenCount: 12_300,
      tokenSamples: [0, 5, 10],
      cost: { usd: 0.42 },
    }),
    rowIds: ['a1'],
    isHidden: false,
  }
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AgentRow', requestId: 'a1', props })
    expect((await ui.find({ type: 'Text', text: /engine row/ }))?.text).toBe('engine row')
    expect((await cell(ui, '  sonnet·high'))?.props.color).toBe('inactive')
    expect(await cell(ui, '  12.3k')).toBeDefined()
    expect((await cell(ui, '  $0.42'))?.props.bold).toBe(true)
    // The desktop's row is one line of words: no sparkline there.
    const spark = await cell(ui, '  ▁▅█')
    if (surface === 'desktop') expect(spark).toBeUndefined()
    else expect(spark?.props.color).toBe('suggestion')
    await ui.unmount()
  }
})

test('AgentRow leaves a hidden row alone', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine row</Text>
  })
  const props = { ...info('a1', { model: 'claude-sonnet' }), rowIds: ['a1'], isHidden: true }
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AgentRow', requestId: 'a1', props })
    expect(await ui.find({ type: 'Text', text: /sonnet/ })).toBeUndefined()
    await ui.unmount()
  }
})

// --- Data to drawing ---------------------------------------------------------

test('the pane draws what the task hook recorded', async ($, on) => {
  mock.clock(on, { now: 1_000 })
  on('tool.call', () => ({ result: { task: { id: '7', subject: 'Draft the pane' } }, text: 'Task #7 created' }))
  await $.tool.call({ tool: 'TaskCreate', subject: 'Draft the pane', description: 'd', metadata: { phase: 'Mockups' } })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    expect(await cell(ui, 'Draft the pane')).toBeDefined()
    expect(await shows(ui, /Mockups/)).toBeDefined()
    if (surface === 'terminal') expect(await cell(ui, '○ 1 Mockups')).toBeDefined()
    await ui.unmount()
  }
})
