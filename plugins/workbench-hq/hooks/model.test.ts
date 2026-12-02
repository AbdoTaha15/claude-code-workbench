import { expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, On, SessionUsage } from 'claude-code'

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
    { id: 'todo-1', subject: 'Write tests', activeForm: 'Writing tests', status: 'completed', phase: 'Tasks', endedAt: 100 },
    { id: 'todo-2', subject: 'Implement', activeForm: 'Implementing', status: 'in_progress', phase: 'Tasks', startedAt: 100 },
    { id: 'todo-3', subject: 'Ship', activeForm: 'Shipping', status: 'pending', phase: 'Tasks' },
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
    agentId: 'agent-2',
    now: 300,
  })
  expect(tasks).toEqual([
    kept,
    { id: 'todo-1', subject: 'Implement', activeForm: 'Implementing', status: 'completed', phase: 'Tasks', agentId: 'agent-2', startedAt: 100, endedAt: 300 },
    { id: 'todo-2', subject: 'Ship', activeForm: 'Shipping', status: 'in_progress', phase: 'Tasks', agentId: 'agent-2', startedAt: 300 },
  ])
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
    agent('x', { model: 'claude-haiku', cost: { usd: 0.5 } }),
    agent('y', { model: 'claude-haiku', cost: { usd: 0.25 } }),
    agent('z', { model: 'claude-opus', cost: { usd: 1 } }),
    agent('w', { model: 'claude-sonnet' }),
  ]
  // `main.costUsd` is the session total, which holds the subagents' share:
  // the main loop's own share is what is left of it.
  expect(spendByModel(list, { model: 'claude-opus', costUsd: 3 })).toEqual([
    { model: 'claude-opus', costUsd: 2.25 },
    { model: 'claude-haiku', costUsd: 0.75 },
  ])
  expect(spendByModel([], { model: 'claude-opus', costUsd: 0 })).toEqual([])
  // A total behind the agents' sum (a reset ledger) never goes below zero.
  expect(spendByModel(list, { model: 'claude-fable', costUsd: 1 })).toEqual([
    { model: 'claude-opus', costUsd: 1 },
    { model: 'claude-haiku', costUsd: 0.75 },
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
function poller(on: On, agents: { list: AgentInfo[] | Error }) {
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
  on('session.usage', () => ({ value: usage }))
  on('session.model', () => ({ value: 'claude-opus' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { clock, lists: () => lists }
}

const ids = (w: Write | undefined) => (w?.value as AgentVM[] | undefined)?.map((a) => `${a.id}:${a.status}:${a.elapsedMs}`)

test('the poll writes agents and usage while an agent runs, then goes idle', async ($, on) => {
  const state = writes(on)
  const agents: { list: AgentInfo[] | Error } = { list: [agent('a', { startTime: 99_000 })] }
  const { clock, lists } = poller(on, agents)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(lists()).toBe(0)

  await clock.advance(5_000)
  expect(lists()).toBe(1)
  expect(ids(state.last('agents'))).toEqual(['a:running:6000'])
  const usage: HqUsage = { costUsd: 5.02, fiveHourPct: 34, weekPct: 12.5, model: 'claude-opus', ctxPct: 25 }
  expect(state.last('usage')?.value).toEqual(usage)

  // The agent finished: one more write shows it done, then the poll only looks.
  agents.list = [agent('a', { status: 'completed', startTime: 99_000 })]
  await clock.advance(5_000)
  expect(ids(state.last('agents'))).toEqual(['a:completed:11000'])
  expect(state.of('agents')).toHaveLength(2)

  await clock.advance(5_000)
  await clock.advance(5_000)
  expect(lists()).toBe(4)
  expect(state.of('agents')).toHaveLength(2)
  expect(state.of('usage')).toHaveLength(2)

  // A new agent wakes it.
  agents.list = [agent('b', { startTime: 119_000 }), ...agents.list]
  await clock.advance(5_000)
  expect(ids(state.last('agents'))).toEqual(['b:running:6000', 'a:completed:26000'])
})

test('with no agent the poll writes once, then only looks', async ($, on) => {
  const state = writes(on)
  const { clock, lists } = poller(on, { list: [] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(5_000)
  await clock.advance(5_000)
  await clock.advance(5_000)
  expect(lists()).toBe(3)
  expect(state.of('agents').map((w) => w.value)).toEqual([[]])
  expect(state.of('usage')).toHaveLength(1)
})

test('a failing poll skips the tick and keeps polling', async ($, on) => {
  const state = writes(on)
  const agents: { list: AgentInfo[] | Error } = { list: new Error('agents unavailable') }
  const { clock, lists } = poller(on, agents)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await clock.advance(5_000)
  expect(lists()).toBe(1)
  expect(state.of('agents')).toHaveLength(0)

  agents.list = [agent('a')]
  await clock.advance(5_000)
  expect(lists()).toBe(2)
  expect(state.last('agents')?.value).toMatchObject([{ id: 'a' }])
})
