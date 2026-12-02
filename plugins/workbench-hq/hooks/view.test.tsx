import { expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'

import type { AgentVM, HqTab, HqUsage, Task } from '../types'
import { groupPhases } from './model'
import { bandText } from './view'

const SURFACES = ['terminal', 'desktop', 'vscode'] as const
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
// beneath the plugin. A key not seeded (the tab, in the test that presses)
// falls through to the kit's own store, which the press writes to.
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

test('band shows phase, progress, agents and cost', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND(120), surface })
    const row = await ui.find({ type: 'Text', text: /Phase 3\/5 Mockups/ })
    expect(row?.text).toBe('Phase 3/5 Mockups ▓▓▓░░ 6/13 · now: Building desktop pane · ● 2 running ✓ 1 · $5.02 · 5h 34%')
    await ui.unmount()

    // Narrow: cut to the band's width with an ellipsis.
    const narrow = await $.ui.mount({ ...BAND(30), surface })
    const cut = await narrow.find({ type: 'Text', text: /Phase 3\/5/ })
    expect(cut?.text.length).toBe(30)
    expect(cut?.text.endsWith('…')).toBe(true)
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

// --- Pane --------------------------------------------------------------------

test('pane Phases tab lists phases and the active task', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE, tab: 'phases' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    // Done phases are one line each; the active phase lists its tasks.
    expect((await ui.find({ type: 'Text', text: /Recon/ }))?.text).toBe('✓ Recon 2/2')
    expect((await ui.find({ type: 'Text', text: /Mockups/ }))?.text).toBe('▾ Mockups 1/4 · active')
    expect(await ui.find({ type: 'Text', text: /Task 1$/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /Building desktop pane/ }))?.text).toBe(
      '  ● Building desktop pane · reviewer · 1m00s',
    )
    expect((await ui.find({ type: 'Text', text: /Draw agent rows/ }))?.text).toBe('  ○ Draw agent rows')
    expect((await ui.find({ type: 'Text', text: /Build 0\/2/ }))?.text).toBe('○ Build 0/2')
    // No agent rows on the Phases tab.
    expect(await ui.find({ type: 'Text', text: /explorer/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('pressing 2 then 1 switches tabs', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  // The tab is not seeded: it starts as both, stacked.
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    expect(await ui.find({ type: 'Text', text: /Mockups/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /explorer/ })).toBeDefined()

    // 2: Phases.
    await ui.press({ key: 'tab-phases' })
    expect(await ui.find({ type: 'Text', text: /Mockups/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /explorer/ })).toBeUndefined()

    // 1: Agents.
    await ui.press({ key: 'tab-agents' })
    expect(await ui.find({ type: 'Text', text: /explorer/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Mockups/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /^\$5\.02 session/ }))?.text).toBe('$5.02 session · 5h 34% · wk 12%')
    expect((await ui.find({ type: 'Text', text: /^◆ main/ }))?.text).toBe('◆ main  opus·xhigh  ctx 25%  $4.25')
    expect((await ui.find({ type: 'Text', text: /^by model/ }))?.text).toBe(
      'by model: opus $4.25 · sonnet $0.42 · haiku $0.35',
    )

    await ui.press({ key: 'tab-both' })
    await ui.unmount()
  }
})

test('the tab Buttons are Agents 1, Phases 2, Both 3, in that order', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: TASKS, agents: AGENTS, usage: USAGE })
  const ui = await $.ui.mount({ ...PANE(80, 40), surface: 'terminal' })
  const tabs = (await ui.findAll({ type: 'Button' })).filter((b) => b.key?.startsWith('tab-'))
  expect(tabs.map((b) => [b.key, b.props.hotkey])).toEqual([
    ['tab-agents', '1'],
    ['tab-phases', '2'],
    ['tab-both', '3'],
  ])
  await ui.unmount()
})

test('agent rows truncate to bodyColumns and show +N more', async ($, on) => {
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
    for (const t of texts) expect(t.text.length).toBeLessThanOrEqual(40)
    // The first agents listed are drawn; the rest are counted.
    expect(await ui.find({ type: 'Text', text: /a-very-long-agent-name-number-0/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /a-very-long-agent-name-number-24/ })).toBeUndefined()
    const more = await ui.find({ type: 'Text', text: /^\+\d+ more$/ })
    expect(more).toBeDefined()
    const shown = (await ui.findAll({ type: 'Button' })).filter((b) => b.key?.startsWith('open-'))
    expect(Number(/\d+/.exec(more?.text ?? '')?.[0]) + shown.length).toBe(25)
    await ui.unmount()
  }
})

test('finished agents show no elapsed time and no Stop', async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on, { tasks: [], agents: AGENTS, usage: USAGE, tab: 'agents' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE(80, 40), surface })
    expect((await ui.find({ type: 'Text', text: /reviewer/ }))?.text).toBe(
      '● reviewer  sonnet·high  1m12s  ▁▃▅█  12.3k  $0.42',
    )
    expect((await ui.find({ type: 'Text', text: /planner/ }))?.text).toBe('✓ planner  haiku  ▁▃▅█  12.3k  $0.25')
    expect(await ui.find({ type: 'Button', key: 'stop-a1' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'stop-a3' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'open-a3' })).toBeDefined()
    await ui.unmount()
  }
})

test('Stop calls TaskStop with the agent id', async ($, on) => {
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
    await ui.press({ key: 'stop-a2' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ tool: 'TaskStop', task_id: 'a2' })
    await ui.press({ key: 'open-a1' })
    expect(views).toEqual([{ agentId: 'a1' }])
    await ui.unmount()
  }
})

// --- Command -----------------------------------------------------------------

test('/workbench-hq:hq opens the pane', async ($, on) => {
  const registered: unknown[] = []
  on('command.register', (_, e) => {
    registered.push(e)
    return { value: { command: `workbench-hq:${e.name}` } }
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
  expect(registered).toMatchObject([{ name: 'hq' }])
  const ran = await $.command.run({
    command: 'hq',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })
  expect(opened).toMatchObject([{ id: 'workbench-hq' }])
  expect(ran.text).toBeDefined()
})

// --- AgentRow ----------------------------------------------------------------

test('AgentRow appends model and cost to the engine row', async ($, on) => {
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
    const extra = await ui.find({ type: 'Text', text: /sonnet·high/ })
    expect(extra?.text).toBe(surface === 'desktop' ? '  sonnet·high  12.3k  $0.42' : '  sonnet·high  12.3k  ▁▅█  $0.42')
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
    expect((await ui.find({ type: 'Text', text: /Draft the pane/ }))?.text).toBe('  ○ Draft the pane')
    expect((await ui.find({ type: 'Text', text: /Mockups/ }))?.text).toBe('○ Mockups 0/1')
    await ui.unmount()
  }
})
