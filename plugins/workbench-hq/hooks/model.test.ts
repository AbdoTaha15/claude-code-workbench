import { expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, AgentSpawnInput, On, SessionUsage } from 'claude-code'

import type { AgentVM, HqUsage, Task } from '../types'
import { agentTree, applyTaskCall, groupPhases, sparkline, spendByModel } from './model'

// TaskCreate's result as the tool output type in claude-code.d.ts gives it:
// `{ task: { id, subject } }`. Its id is read from there.
const created = (id: string, subject: string) => ({ task: { id, subject } })

test('applyTaskCall creates, updates and completes tasks with phases', () => {
  const empty: Task[] = []
  let tasks = applyTaskCall(empty, {
    tool: 'TaskCreate',
    input: { subject: 'Scan repo', description: 'List the files', activeForm: 'Scanning repo', metadata: { phase: 'Recon' } },
    result: created('1', 'Scan repo'),
    now: 100,
  })
  expect(empty).toEqual([])
  expect(tasks).toEqual([{ id: '1', subject: 'Scan repo', activeForm: 'Scanning repo', status: 'pending', phase: 'Recon' }])

  tasks = applyTaskCall(tasks, {
    tool: 'TaskUpdate',
    input: { taskId: '1', status: 'in_progress' },
    result: { success: true, taskId: '1', updatedFields: ['status'] },
    agentId: 'agent-1',
    now: 200,
  })
  expect(tasks[0]).toEqual({
    id: '1', subject: 'Scan repo', activeForm: 'Scanning repo', status: 'in_progress', phase: 'Recon', agentId: 'agent-1', startedAt: 200,
  })

  tasks = applyTaskCall(tasks, { tool: 'TaskUpdate', input: { taskId: '1', status: 'completed' }, now: 500 })
  expect(tasks[0]?.status).toBe('completed')
  expect(tasks[0]?.startedAt).toBe(200)
  expect(tasks[0]?.endedAt).toBe(500)

  // With no result object, the id comes from the result text.
  tasks = applyTaskCall(tasks, {
    tool: 'TaskCreate',
    input: { subject: 'Read docs', description: '', metadata: { phase: 'Research' } },
    resultText: 'Task #2 created successfully: Read docs',
    now: 600,
  })
  expect(tasks.map((t) => [t.id, t.phase])).toEqual([['1', 'Recon'], ['2', 'Research']])

  // A rename and a phase move; an update the tool refused changes nothing.
  tasks = applyTaskCall(tasks, { tool: 'TaskUpdate', input: { taskId: '2', subject: 'Read the docs', metadata: { phase: 'Recon' } }, now: 650 })
  expect(tasks[1]).toMatchObject({ subject: 'Read the docs', phase: 'Recon', status: 'pending' })
  const refused = applyTaskCall(tasks, {
    tool: 'TaskUpdate',
    input: { taskId: '2', status: 'completed' },
    result: { success: false, taskId: '2', updatedFields: [], error: 'Task not found' },
    now: 700,
  })
  expect(refused).toEqual(tasks)

  // Reopening a completed task clears its end; deleting removes it.
  tasks = applyTaskCall(tasks, { tool: 'TaskUpdate', input: { taskId: '1', status: 'in_progress' }, now: 800 })
  expect(tasks[0]?.endedAt).toBe(undefined)
  expect(tasks[0]?.startedAt).toBe(200)
  tasks = applyTaskCall(tasks, { tool: 'TaskUpdate', input: { taskId: '2', status: 'deleted' }, now: 900 })
  expect(tasks.map((t) => t.id)).toEqual(['1'])
})

test('missing phase and unknown update ids land in Tasks', () => {
  let tasks: Task[] = []
  tasks = applyTaskCall(tasks, { tool: 'TaskCreate', input: { subject: 'No meta', description: '' }, result: created('1', 'No meta'), now: 1 })
  tasks = applyTaskCall(tasks, { tool: 'TaskCreate', input: { subject: 'Blank', description: '', metadata: { phase: '  ' } }, result: created('2', 'Blank'), now: 2 })
  tasks = applyTaskCall(tasks, { tool: 'TaskCreate', input: { subject: 'Number', description: '', metadata: { phase: 42 } }, result: created('3', 'Number'), now: 3 })
  expect(tasks.map((t) => t.phase)).toEqual(['Tasks', 'Tasks', 'Tasks'])

  // A task created before the mod was loaded (a resumed session).
  tasks = applyTaskCall(tasks, { tool: 'TaskUpdate', input: { taskId: '9', status: 'in_progress' }, now: 10 })
  expect(tasks[3]).toEqual({ id: '9', subject: 'Task 9', status: 'in_progress', phase: 'Tasks', startedAt: 10 })

  // `metadata.phase: null` deletes the key, so the task goes back to Tasks.
  tasks = applyTaskCall(tasks, { tool: 'TaskUpdate', input: { taskId: '9', metadata: { phase: 'Build' } }, now: 11 })
  expect(tasks[3]?.phase).toBe('Build')
  tasks = applyTaskCall(tasks, { tool: 'TaskUpdate', input: { taskId: '9', metadata: { phase: null } }, now: 12 })
  expect(tasks[3]?.phase).toBe('Tasks')

  // Nothing throws on input the tools never send; nothing changes either.
  const before = tasks
  for (const input of [null, undefined, 'text', 7, {}, { taskId: '  ' }, { taskId: {} }, { todos: 'no' }]) {
    for (const tool of ['TaskCreate', 'TaskUpdate', 'TodoWrite'] as const) {
      expect(applyTaskCall(before, { tool, input, result: input, resultText: 'no id here', now: 20 })).toEqual(before)
    }
  }
})

test('TodoWrite maps todos to tasks in phase Tasks', () => {
  const kept: Task = { id: '1', subject: 'From TaskCreate', status: 'pending', phase: 'Recon' }
  let tasks = applyTaskCall([kept], {
    tool: 'TodoWrite',
    input: {
      todos: [
        { content: 'Write tests', status: 'completed', activeForm: 'Writing tests' },
        { content: 'Implement', status: 'in_progress', activeForm: 'Implementing' },
        { content: 'Ship', status: 'pending', activeForm: 'Shipping' },
      ],
    },
    now: 100,
  })
  expect(tasks).toEqual([
    kept,
    { id: 'todo-main-1', subject: 'Write tests', activeForm: 'Writing tests', status: 'completed', phase: 'Tasks', endedAt: 100 },
    { id: 'todo-main-2', subject: 'Implement', activeForm: 'Implementing', status: 'in_progress', phase: 'Tasks', startedAt: 100 },
    { id: 'todo-main-3', subject: 'Ship', activeForm: 'Shipping', status: 'pending', phase: 'Tasks' },
  ])

  // The next write replaces the todos; a todo keeps its times by its text.
  // The result's `newTodos` is what the tool kept, and wins over the input.
  tasks = applyTaskCall(tasks, {
    tool: 'TodoWrite',
    input: { todos: [] },
    result: {
      oldTodos: [],
      newTodos: [
        { content: 'Implement', status: 'completed', activeForm: 'Implementing' },
        { content: 'Ship', status: 'in_progress', activeForm: 'Shipping' },
      ],
    },
    now: 300,
  })
  expect(tasks).toEqual([
    kept,
    { id: 'todo-main-1', subject: 'Implement', activeForm: 'Implementing', status: 'completed', phase: 'Tasks', startedAt: 100, endedAt: 300 },
    { id: 'todo-main-2', subject: 'Ship', activeForm: 'Shipping', status: 'in_progress', phase: 'Tasks', startedAt: 300 },
  ])
})

test('TodoWrite keeps one todo list per loop', () => {
  const todos = (...names: string[]) => ({ todos: names.map((content) => ({ content, status: 'pending', activeForm: content })) })
  let tasks = applyTaskCall([], { tool: 'TodoWrite', input: todos('Plan', 'Build'), now: 1 })
  tasks = applyTaskCall(tasks, { tool: 'TodoWrite', input: todos('Search', 'Report'), agentId: 'agent-7', now: 2 })
  expect(tasks.map((t) => `${t.id}:${t.subject}:${t.agentId ?? 'main'}`)).toEqual([
    'todo-main-1:Plan:main',
    'todo-main-2:Build:main',
    'todo-agent-7-1:Search:agent-7',
    'todo-agent-7-2:Report:agent-7',
  ])

  // Each loop's next write replaces its own list alone.
  tasks = applyTaskCall(tasks, {
    tool: 'TodoWrite',
    input: { todos: [{ content: 'Plan', status: 'in_progress', activeForm: 'Planning' }] },
    now: 3,
  })
  tasks = applyTaskCall(tasks, { tool: 'TodoWrite', input: todos('Report'), agentId: 'agent-7', now: 4 })
  expect(tasks.map((t) => `${t.id}:${t.subject}:${t.status}`)).toEqual([
    'todo-main-1:Plan:in_progress',
    'todo-agent-7-1:Report:pending',
  ])
  // A subagent writing the same text as main never takes main's task over.
  tasks = applyTaskCall(tasks, { tool: 'TodoWrite', input: todos('Plan'), agentId: 'agent-8', now: 5 })
  expect(tasks.find((t) => t.id === 'todo-main-1')).toMatchObject({ status: 'in_progress', startedAt: 3 })
  expect(tasks.find((t) => t.id === 'todo-agent-8-1')).toMatchObject({ status: 'pending', agentId: 'agent-8' })
  expect(tasks.find((t) => t.id === 'todo-agent-8-1')?.startedAt).toBe(undefined)
})

const task = (id: string, phase: string, status: Task['status']): Task => ({ id, subject: `Task ${id}`, status, phase })

test('groupPhases keeps first-seen order and states', () => {
  const tasks = [
    task('1', 'Recon', 'completed'),
    task('2', 'Research', 'completed'),
    task('3', 'Recon', 'completed'),
    task('4', 'Mockups', 'pending'),
    task('5', 'Research', 'pending'),
    task('6', 'Recon', 'completed'),
    task('7', 'Mockups', 'pending'),
    task('8', 'Research', 'pending'),
    task('9', 'Mockups', 'pending'),
    task('10', 'Mockups', 'pending'),
  ]
  const phases = groupPhases(tasks)
  expect(phases.map((p) => `${p.name} ${p.state} ${p.done}/${p.total}`)).toEqual([
    'Recon done 3/3',
    'Research active 1/3',
    'Mockups pending 0/4',
  ])
  expect(phases[1]?.tasks.map((t) => t.id)).toEqual(['2', '5', '8'])

  // A task in progress makes its phase active, with nothing done yet.
  expect(groupPhases([task('1', 'Build', 'in_progress'), task('2', 'Build', 'pending')])[0]?.state).toBe('active')
  expect(groupPhases([])).toEqual([])
})

test('sparkline scales to max', () => {
  const line = sparkline([0, 4, 8])
  expect(line).toBe('▁▅█')
  expect(line).toHaveLength(3)
  // The last `width` readings, oldest first.
  expect(sparkline([8, 8, 8, 0, 1, 2, 3, 4, 5, 6, 7], 8)).toBe('▁▂▃▄▅▆▇█')
  expect(sparkline([1, 2, 3], 2)).toBe('▆█')
  expect(sparkline([0, 0, 0])).toBe('▁▁▁')
  expect(sparkline([])).toBe('')
  expect(sparkline([Number.NaN, -3, 4])).toBe('▁▁█')
})

const agent = (id: string, extra: Partial<AgentInfo> = {}): AgentInfo => ({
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

test('agentTree nests children under parentId and puts running first', () => {
  const list = [
    agent('a', { status: 'completed', startTime: 3_000 }),
    agent('b', { startTime: 2_000 }),
    agent('c', { parentId: 'a', startTime: 4_000 }),
    agent('d', { parentId: 'b', status: 'completed', startTime: 5_000 }),
    agent('e', { parentId: 'b', startTime: 6_000 }),
    agent('f', { parentId: 'gone', startTime: 1_000 }),
  ]
  const tree = agentTree(list, 10_000)
  expect(tree.map((a) => `${a.id}:${a.depth}`)).toEqual(['b:0', 'e:1', 'd:1', 'f:0', 'a:0', 'c:1'])

  const [vm] = agentTree(
    [
      agent('x', {
        name: 'reviewer',
        model: 'claude-sonnet',
        effort: 'high',
        label: 'Reading the diff\nand more',
        tokenCount: 50_000,
        tokenSamples: [0, 25_000, 50_000],
        contextWindowSize: 200_000,
        cost: { usd: 0.42 },
        startTime: 4_000,
      }),
    ],
    10_000,
  )
  const expected: AgentVM = {
    id: 'x',
    depth: 0,
    name: 'reviewer',
    status: 'running',
    model: 'claude-sonnet',
    effort: 'high',
    label: 'Reading the diff',
    tokens: 50_000,
    spark: '▁▅█',
    costUsd: 0.42,
    ctxPct: 25,
    elapsedMs: 6_000,
  }
  expect(vm).toEqual(expected)

  // No name: the description; a numeric effort as text; nothing unknown is made up.
  const [bare] = agentTree([agent('y', { effort: 3 })], 500)
  expect(bare).toEqual({
    id: 'y', depth: 0, name: 'Task y', status: 'running', effort: '3', label: 'Working on y', tokens: 0, spark: '', elapsedMs: 0,
  })
})

test('spendByModel sums subagent cost per model plus main', () => {
  const list = [
    { model: 'claude-haiku', costUsd: 0.5 },
    { model: 'claude-haiku', costUsd: 0.25 },
    { model: 'claude-opus', costUsd: 1 },
    { model: 'claude-sonnet' },
  ]
  // `main.sessionUsd` is the session total, which holds the subagents' share:
  // the main loop's own share is what is left of it.
  expect(spendByModel(list, { model: 'claude-opus', sessionUsd: 3 })).toEqual([
    { model: 'claude-opus', costUsd: 2.25 },
    { model: 'claude-haiku', costUsd: 0.75 },
  ])
  expect(spendByModel([], { model: 'claude-opus', sessionUsd: 0 })).toEqual([])
  // A total behind the agents' sum (a reset ledger) never goes below zero.
  expect(spendByModel(list, { model: 'claude-fable', sessionUsd: 1 })).toEqual([
    { model: 'claude-opus', costUsd: 1 },
    { model: 'claude-haiku', costUsd: 0.75 },
  ])
  // The rows the poll keeps fit as they are.
  const rows = agentTree([agent('x', { model: 'claude-sonnet', cost: { usd: 0.4 } })], 2_000)
  expect(spendByModel(rows, { model: 'claude-opus', sessionUsd: 1 })).toEqual([
    { model: 'claude-opus', costUsd: 0.6 },
    { model: 'claude-sonnet', costUsd: 0.4 },
  ])
})

// --- Hooks, through the engine ---------------------------------------------

// The kit holds `$.state` beneath every hook; the test's own `state.set` hook
// sees each write the plugin makes on its way there.
type Write = { key: string; value: unknown; lasts?: string }
function writes(on: On) {
  const log: Write[] = []
  on('state.set', (_, e, next) => {
    if (e.plugin === 'workbench-hq') log.push({ key: e.key, value: e.value, ...(e.lasts ? { lasts: e.lasts } : {}) })
    return next(e)
  })
  return {
    of: (key: string) => log.filter((w) => w.key === key),
    last: (key: string) => log.filter((w) => w.key === key).at(-1),
  }
}

test('tool.call hook records the task and returns the tool result unchanged', async ($, on) => {
  const state = writes(on)
  mock.clock(on, { now: 1_000 })
  const answered = {
    result: { task: { id: '7', subject: 'Draft the pane' } },
    text: 'Task #7 created successfully: Draft the pane',
  }
  const seen: unknown[] = []
  on('tool.call', (_, e) => {
    seen.push(e)
    return answered
  })

  const ran = await $.tool.call({
    tool: 'TaskCreate',
    subject: 'Draft the pane',
    description: 'Lay out the phases pane',
    metadata: { phase: 'Mockups' },
  })

  expect(ran).toEqual(answered)
  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatchObject({ tool: 'TaskCreate', subject: 'Draft the pane', metadata: { phase: 'Mockups' } })
  expect(state.of('tasks')).toHaveLength(1)
  expect(state.last('tasks')).toMatchObject({
    lasts: 'transcript',
    value: { value: [{ id: '7', subject: 'Draft the pane', status: 'pending', phase: 'Mockups' }] },
  })
})

test('tool.call hook leaves a refused task call alone', async ($, on) => {
  const state = writes(on)
  on('tool.call', () => ({ isError: true, result: undefined, text: 'Task tools are off' }))
  const ran = await $.tool.call({ tool: 'TaskUpdate', taskId: '3', status: 'completed' })
  expect(ran).toEqual({ isError: true, result: undefined, text: 'Task tools are off' })
  expect(state.of('tasks')).toHaveLength(0)
})

// The engine beneath the plugin for the poll: its agents and usage answered
// from memory, the clock moved only by the test.
function poller(on: On, agents: { list: AgentInfo[] | Error }, hold: { usage?: Promise<void> } = {}) {
  const clock = mock.clock(on, { now: 100_000 })
  const usage: SessionUsage = {
    startedAt: 0,
    context: { window: 200_000, tokens: 50_000, percent: 25 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 34 },
      { kind: 'seven_day', percentUsed: 12.5 },
    ],
    cost: { usd: 5.02 },
  }
  let lists = 0
  on('agent.list', () => {
    lists++
    if (agents.list instanceof Error) throw agents.list
    return { value: agents.list }
  })
  on('session.usage', async () => {
    await hold.usage
    return { value: usage }
  })
  on('session.model', () => ({ value: 'claude-opus' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { clock, lists: () => lists }
}

const ids = (w: Write | undefined) => (w?.value as AgentVM[] | undefined)?.map((a) => `${a.id}:${a.status}:${a.elapsedMs}`)

// What an Agent tool call raises, whole, and the engine beneath that answers it.
const spawn = (): AgentSpawnInput => ({
  tool_use_id: 'toolu_1',
  prompt: 'Find the config loader.',
  description: 'Find config loader',
  subagentType: 'Explore',
  provider: { plugin: 'engine', tier: 'core' },
  parentModel: 'parent-model',
  background: false,
  fork: false,
})
const start = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const USAGE: HqUsage = { costUsd: 5.02, fiveHourPct: 34, weekPct: 12.5, model: 'claude-opus', ctxPct: 25 }

test('with no agent running nothing polls', async ($, on) => {
  const state = writes(on)
  const { clock, lists } = poller(on, { list: [] })
  await $.session.start(start)
  // One look at session.start, for agents a resumed session already runs.
  expect(lists()).toBe(1)
  await clock.advance(5_000)
  await clock.advance(5_000)
  await clock.advance(5_000)
  expect(lists()).toBe(1)
  expect(state.of('agents')).toHaveLength(0)
  // The usage tiles get one reading at start; session.measure keeps them fresh.
  expect(state.of('usage').map((w) => w.value)).toEqual([USAGE])
})

test('a spawn starts the poll and it stops once the agents finish', async ($, on) => {
  const state = writes(on)
  const agents: { list: AgentInfo[] | Error } = { list: [] }
  const { clock, lists } = poller(on, agents)
  on('agent.spawn', (_, e) => ({ model: e.model ?? e.parentModel, agentId: 'a' }))
  await $.session.start(start)
  await clock.advance(10_000)
  expect(lists()).toBe(1)

  agents.list = [agent('a', { startTime: 109_000 })]
  const spawned = await $.agent.spawn(spawn())
  expect(spawned).toEqual({ model: 'parent-model', agentId: 'a' })
  // A second spawn while the poll runs starts no second timer.
  await $.agent.spawn(spawn())
  await clock.advance(5_000)
  expect(lists()).toBe(2)
  expect(ids(state.last('agents'))).toEqual(['a:running:6000'])
  expect(state.last('usage')?.value).toEqual(USAGE)

  // The agent finished: one last write shows it done, and the timer stops.
  agents.list = [agent('a', { status: 'completed', startTime: 109_000 })]
  await clock.advance(5_000)
  expect(lists()).toBe(3)
  expect(ids(state.last('agents'))).toEqual(['a:completed:11000'])
  await clock.advance(5_000)
  await clock.advance(5_000)
  expect(lists()).toBe(3)
  expect(state.of('agents')).toHaveLength(2)
})

test('a spawn during the last poll keeps the poll going', async ($, on) => {
  const state = writes(on)
  const agents: { list: AgentInfo[] | Error } = { list: [] }
  const hold: { usage?: Promise<void> } = {}
  const { clock, lists } = poller(on, agents, hold)
  on('agent.spawn', (_, e) => ({ model: e.model ?? e.parentModel, agentId: 'b' }))
  await $.session.start(start)
  await $.agent.spawn(spawn())

  // The tick lists no agent running, then waits on the usage reading.
  let release = () => {}
  hold.usage = new Promise<void>((resolve) => (release = resolve))
  await clock.advance(5_000)
  expect(lists()).toBe(2)

  // An agent spawns inside that window, before the tick decides to stop.
  agents.list = [agent('b', { startTime: 105_000 })]
  await $.agent.spawn(spawn())
  release()
  await clock.settle()
  expect(state.last('agents')?.value).toEqual([])

  // The poll did not stop: the next tick sees the new agent.
  await clock.advance(5_000)
  expect(lists()).toBe(3)
  expect(ids(state.last('agents'))).toEqual(['b:running:5000'])
})

test('SendMessage to an agent starts the poll again', async ($, on) => {
  const state = writes(on)
  const agents: { list: AgentInfo[] | Error } = { list: [] }
  const { clock, lists } = poller(on, agents)
  const answered = { result: { success: true }, text: 'Message sent.' }
  on('tool.call', () => answered)
  await $.session.start(start)
  await clock.advance(5_000)
  expect(lists()).toBe(1)

  agents.list = [agent('a', { status: 'running', startTime: 100_000 })]
  const ran = await $.tool.call({ tool: 'SendMessage', to: 'a', message: 'Carry on with the tests.' })
  expect(ran).toEqual(answered)
  await clock.advance(5_000)
  expect(lists()).toBe(2)
  expect(ids(state.last('agents'))).toEqual(['a:running:10000'])
})

test('an agent already running at session.start is polled', async ($, on) => {
  const state = writes(on)
  const { clock, lists } = poller(on, { list: [agent('a', { startTime: 90_000 })] })
  await $.session.start(start)
  await clock.advance(5_000)
  expect(lists()).toBe(2)
  expect(ids(state.last('agents'))).toEqual(['a:running:15000'])
})

test('session.measure writes usage with no agent running', async ($, on) => {
  const state = writes(on)
  const { lists } = poller(on, { list: [] })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  const measured = await $.session.measure({
    context: { window: 200_000, tokens: 100_000, percent: 50 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 40 }],
    cost: { usd: 7.5 },
    changed: ['context', 'cost'],
  })
  expect(measured).toEqual({ changed: ['context', 'cost'] })
  const usage: HqUsage = { costUsd: 7.5, fiveHourPct: 40, model: 'claude-opus', ctxPct: 50 }
  expect(state.of('usage').map((w) => w.value)).toEqual([usage])
  expect(lists()).toBe(0)
})

test('a failing poll skips the tick and keeps polling', async ($, on) => {
  const state = writes(on)
  const agents: { list: AgentInfo[] | Error } = { list: [] }
  const { clock, lists } = poller(on, agents)
  on('agent.spawn', (_, e) => ({ model: e.model ?? e.parentModel, agentId: 'a' }))
  await $.session.start(start)
  agents.list = new Error('agents unavailable')
  await $.agent.spawn(spawn())

  await clock.advance(5_000)
  expect(lists()).toBe(2)
  expect(state.of('agents')).toHaveLength(0)

  agents.list = [agent('a')]
  await clock.advance(5_000)
  expect(lists()).toBe(3)
  expect(state.last('agents')?.value).toMatchObject([{ id: 'a' }])
})

// What a model step answers beneath the plugin, whole.
const STEP = { turnId: 't1', index: 0, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: null } as const

test('turn.step on the main loop records its effort and passes the step on unchanged', async ($, on) => {
  const state = writes(on)
  const clock = mock.clock(on, { now: 0 })
  const seen: unknown[] = []
  on('turn.step', async function* (_, e) {
    seen.push(e)
    yield { kind: 'text', index: 0, text: 'ok' } as const
    return STEP
  })
  const step = { turnId: 't1', index: 0, model: 'claude-opus', effort: 'high', messageCount: 3 } as const

  const stream = $.turn.step(step)
  const chunks: unknown[] = []
  let r = await stream.next()
  for (; !r.done; r = await stream.next()) chunks.push(r.value)
  // The step's result, as returned at the stream's end, is what was beneath.
  expect(r.value).toEqual(STEP)
  expect(chunks).toEqual([{ kind: 'text', index: 0, text: 'ok' }])
  expect(seen).toEqual([step])
  await clock.settle()
  expect(state.last('usage')?.value).toMatchObject({ effort: 'high' })

  // A subagent's step leaves the main row alone.
  const sub = $.turn.step({ ...step, effort: 'low', agentId: 'a1' })
  for await (const _ of sub) void _
  await clock.settle()
  expect(state.of('usage')).toHaveLength(1)
})

test('usage writes keep the effort turn.step recorded', async ($, on) => {
  const state = writes(on)
  const { clock } = poller(on, { list: [] })
  on('turn.step', async function* () {
    return STEP
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus', effort: 'max', messageCount: 1 })) void _
  await clock.settle()
  await $.session.measure({
    context: { window: 200_000, tokens: 100_000, percent: 50 },
    rateLimits: [],
    cost: { usd: 7.5 },
    changed: ['cost'],
  })
  expect(state.last('usage')?.value).toEqual({ costUsd: 7.5, model: 'claude-opus', ctxPct: 50, effort: 'max' })
})

// /clear, /resume and /branch put every $.state value back to its default and
// raise no session.start: the stored value, not a module copy, decides a write.
test('turn.step writes the effort again after the state is reset', async ($, on) => {
  const state = writes(on)
  const clock = mock.clock(on, { now: 0 })
  const reset = { isOn: false }
  // After the reset, usage reads as its default (no effort), at the store's own version.
  on('state.get', async (_, e, next) => {
    const stored = await next(e)
    if (!reset.isOn || e.plugin !== 'workbench-hq' || e.key !== 'usage' || stored.deny !== undefined) return stored
    return { value: { value: { costUsd: 0 }, version: stored.value.version } }
  })
  on('turn.step', async function* () {
    return STEP
  })
  const step = { turnId: 't1', index: 0, model: 'claude-opus', effort: 'high', messageCount: 1 } as const
  const run = async () => {
    for await (const _ of $.turn.step(step)) void _
    await clock.settle()
  }

  await run()
  expect(state.of('usage')).toHaveLength(1)

  // The reset: usage reads as its default, with no effort.
  reset.isOn = true
  await run()
  expect(state.of('usage')).toHaveLength(2)
  expect(state.last('usage')?.value).toEqual({ costUsd: 0, effort: 'high' })
})

test('turn.step writes nothing when the stored effort already matches', async ($, on) => {
  const state = writes(on)
  const clock = mock.clock(on, { now: 0 })
  on('state.get', (_, e, next) =>
    e.plugin === 'workbench-hq' && e.key === 'usage' ? { value: { value: { costUsd: 1, effort: 'high' }, version: 3 } } : next(e),
  )
  on('turn.step', async function* (_, e) {
    return { ...STEP, index: e.index }
  })
  for (const index of [0, 1]) {
    for await (const _ of $.turn.step({ turnId: 't1', index, model: 'claude-opus', effort: 'high', messageCount: 1 })) void _
  }
  await clock.settle()
  expect(state.of('usage')).toHaveLength(0)
})
