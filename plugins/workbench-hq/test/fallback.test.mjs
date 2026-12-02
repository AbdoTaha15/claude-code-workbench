import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, copyFileSync, utimesSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = join(here, '..')
const trackScript = join(pluginRoot, 'hooks', 'track.mjs')
const writeRootScript = join(pluginRoot, 'hooks', 'write-root.mjs')
const statuslineScript = join(pluginRoot, 'scripts', 'statusline.mjs')
const shimScript = join(pluginRoot, 'assets', 'statusline.sh')

const tmp = () => mkdtempSync(join(tmpdir(), 'wb-hq-'))
const SID = 'sess-1'

function env(extra = {}) {
  const home = tmp()
  return { PATH: process.env.PATH, HOME: home, WORKBENCH_HOME: home, ...extra }
}

function track(data, payload) {
  const e = env({ CLAUDE_PLUGIN_DATA: data })
  const r = spawnSync(process.execPath, [trackScript], { input: JSON.stringify(payload), env: e, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, '')
  return r
}

const readState = (data, sid = SID) => JSON.parse(readFileSync(join(data, `state-${sid}.json`), 'utf8'))

// Fixtures follow the PostToolUse envelope (hooks.md) and the tool output types in claude-code.d.ts.
const envelope = (tool_name, tool_input, tool_response) => ({
  session_id: SID,
  hook_event_name: 'PostToolUse',
  tool_name,
  tool_input,
  tool_response,
})
const taskCreate = (id, subject, metadata) =>
  envelope('TaskCreate', { subject, description: 'd', ...(metadata ? { metadata } : {}) }, { task: { id, subject } })
const taskUpdate = (taskId, input) =>
  envelope('TaskUpdate', { taskId, ...input }, { success: true, taskId, updatedFields: Object.keys(input) })

test('TaskCreate with metadata.phase creates a phased task', () => {
  const data = tmp()
  track(data, taskCreate('1', 'Read docs', { phase: 'Research' }))
  const s = readState(data)
  assert.deepEqual(s.phases, [{ name: 'Research', done: 0, total: 1 }])
  assert.deepEqual(s.tasks, [{ id: '1', subject: 'Read docs', status: 'pending', phase: 'Research' }])
  assert.equal(s.current, null)
  assert.equal(s.agentsRunning, 0)
  assert.equal(typeof s.updatedAt, 'number')
})

test('TaskCreate without metadata.phase goes under Tasks', () => {
  const data = tmp()
  track(data, taskCreate('1', 'Plain'))
  assert.deepEqual(readState(data).phases, [{ name: 'Tasks', done: 0, total: 1 }])
})

test('TaskUpdate to completed counts done; unknown id is added under Tasks', () => {
  const data = tmp()
  track(data, taskCreate('1', 'Read docs', { phase: 'Research' }))
  track(data, taskUpdate('1', { status: 'in_progress' }))
  let s = readState(data)
  assert.deepEqual(s.current, { subject: 'Read docs', phase: 'Research' })
  track(data, taskUpdate('1', { status: 'completed' }))
  s = readState(data)
  assert.deepEqual(s.phases, [{ name: 'Research', done: 1, total: 1 }])
  assert.equal(s.current, null)
  // a task this hook never saw created
  track(data, taskUpdate('9', { status: 'in_progress', subject: 'Surprise', activeForm: 'Surprising' }))
  s = readState(data)
  assert.deepEqual(s.phases, [
    { name: 'Research', done: 1, total: 1 },
    { name: 'Tasks', done: 0, total: 1 },
  ])
  assert.deepEqual(s.current, { subject: 'Surprise', activeForm: 'Surprising', phase: 'Tasks' })
  // an update to an unknown id with no subject still does not throw
  track(data, taskUpdate('42', { status: 'completed' }))
  assert.equal(readState(data).tasks.find((t) => t.id === '42').status, 'completed')
  // deleted removes
  track(data, taskUpdate('9', { status: 'deleted' }))
  assert.equal(readState(data).tasks.some((t) => t.id === '9'), false)
})

test('TodoWrite replaces the list, phase Tasks', () => {
  const data = tmp()
  track(data, taskCreate('1', 'Old', { phase: 'Research' }))
  const todos = [
    { content: 'A', status: 'completed', activeForm: 'Doing A' },
    { content: 'B', status: 'in_progress', activeForm: 'Doing B' },
    { content: 'C', status: 'pending', activeForm: 'Doing C' },
  ]
  track(data, envelope('TodoWrite', { todos }, { oldTodos: [], newTodos: todos }))
  const s = readState(data)
  assert.deepEqual(s.phases, [{ name: 'Tasks', done: 1, total: 3 }])
  assert.equal(s.tasks.length, 3)
  assert.deepEqual(s.current, { subject: 'B', activeForm: 'Doing B', phase: 'Tasks' })
})

test('SubagentStart/Stop adjusts agentsRunning, never below 0', () => {
  const data = tmp()
  const ev = (hook_event_name, agent_id) => ({ session_id: SID, hook_event_name, agent_id, agent_type: 'Explore' })
  track(data, ev('SubagentStop', 'a0'))
  assert.equal(readState(data).agentsRunning, 0)
  track(data, ev('SubagentStart', 'a1'))
  track(data, ev('SubagentStart', 'a2'))
  assert.equal(readState(data).agentsRunning, 2)
  track(data, ev('SubagentStop', 'a1'))
  assert.equal(readState(data).agentsRunning, 1)
  track(data, ev('SubagentStop', 'a2'))
  track(data, ev('SubagentStop', 'a3'))
  assert.equal(readState(data).agentsRunning, 0)
})

test('track exits 0 silently on bad input or missing CLAUDE_PLUGIN_DATA', () => {
  const data = tmp()
  for (const input of ['', 'not json', '{}', JSON.stringify({ session_id: '../x', hook_event_name: 'SubagentStart' })]) {
    const r = spawnSync(process.execPath, [trackScript], { input, env: env({ CLAUDE_PLUGIN_DATA: data }), encoding: 'utf8' })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
  }
  assert.deepEqual(readdirSync(data), [])
  const r = spawnSync(process.execPath, [trackScript], { input: JSON.stringify(taskCreate('1', 'x')), env: env(), encoding: 'utf8' })
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
})

test('state is written atomically and files older than 7 days are removed', () => {
  const data = tmp()
  const old = join(data, 'state-old.json')
  const fresh = join(data, 'state-fresh.json')
  writeFileSync(old, '{}')
  writeFileSync(fresh, '{}')
  const eightDays = (Date.now() - 8 * 86400_000) / 1000
  utimesSync(old, eightDays, eightDays)
  track(data, taskCreate('1', 'x'))
  const names = readdirSync(data).sort()
  assert.deepEqual(names, ['state-fresh.json', `state-${SID}.json`].sort())
})

const FULL_INPUT = {
  model: { display_name: 'Opus' },
  effort: { level: 'high' },
  context_window: { used_percentage: 8 },
  cost: { total_cost_usd: 0.01234 },
  rate_limits: { five_hour: { used_percentage: 23.5 }, seven_day: { used_percentage: 41.2 } },
}
const FULL_STATE = {
  phases: [
    { name: 'Research', done: 0, total: 1 },
    { name: 'Build', done: 0, total: 2 },
  ],
  current: null,
  agentsRunning: 2,
  tasks: [],
  updatedAt: 1,
}

test('formatStatusLine full and minimal inputs', async () => {
  const { formatStatusLine } = await import(statuslineScript)
  assert.equal(
    formatStatusLine(FULL_INPUT, FULL_STATE),
    'Opus·high │ ctx 8% │ $0.01 │ 5h 24% · wk 41% │ agents 2● │ P1/2 Research 0/1',
  )
  assert.equal(formatStatusLine({ model: { display_name: 'Opus' } }, null), 'Opus')
  assert.equal(formatStatusLine({}, null), '')
  // first not-done phase, index counted over all phases; agents hidden at 0
  const s = { ...FULL_STATE, agentsRunning: 0, phases: [{ name: 'A', done: 1, total: 1 }, { name: 'B', done: 1, total: 3 }] }
  assert.equal(formatStatusLine({}, s), 'P2/2 B 1/3')
  // all phases done: no phase segment
  assert.equal(formatStatusLine({}, { ...s, phases: [{ name: 'A', done: 1, total: 1 }] }), '')
  // only one rate limit window present
  assert.equal(formatStatusLine({ rate_limits: { five_hour: { used_percentage: 10 } } }, null), '5h 10%')
})

test('statusline.mjs reads state-<session_id>.json from CLAUDE_PLUGIN_DATA and prints one line', () => {
  const data = tmp()
  writeFileSync(join(data, `state-${SID}.json`), JSON.stringify(FULL_STATE))
  const r = spawnSync(process.execPath, [statuslineScript], {
    input: JSON.stringify({ ...FULL_INPUT, session_id: SID }),
    env: env({ CLAUDE_PLUGIN_DATA: data }),
    encoding: 'utf8',
  })
  assert.equal(r.status, 0)
  assert.equal(r.stdout, 'Opus·high │ ctx 8% │ $0.01 │ 5h 24% · wk 41% │ agents 2● │ P1/2 Research 0/1\n')
})

test('statusline.mjs finds the plugin data folder under the home when CLAUDE_PLUGIN_DATA is unset', () => {
  const e = env()
  const data = join(e.WORKBENCH_HOME, '.claude', 'plugins', 'data', 'workbench-hq-workbench')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, `state-${SID}.json`), JSON.stringify(FULL_STATE))
  const r = spawnSync(process.execPath, [statuslineScript], {
    input: JSON.stringify({ session_id: SID }),
    env: e,
    encoding: 'utf8',
  })
  assert.equal(r.stdout, 'agents 2● │ P1/2 Research 0/1\n')
})

test('statusline.mjs survives garbage input and a corrupt state file', () => {
  const data = tmp()
  writeFileSync(join(data, `state-${SID}.json`), '{nope')
  const r = spawnSync(process.execPath, [statuslineScript], {
    input: JSON.stringify({ model: { display_name: 'Opus' }, session_id: SID }),
    env: env({ CLAUDE_PLUGIN_DATA: data }),
    encoding: 'utf8',
  })
  assert.equal(r.status, 0)
  assert.equal(r.stdout, 'Opus\n')
  const g = spawnSync(process.execPath, [statuslineScript], { input: 'garbage', env: env(), encoding: 'utf8' })
  assert.equal(g.status, 0)
  assert.equal(g.stdout, '')
})

function shimSetup(rootPath) {
  const home = tmp()
  mkdirSync(join(home, '.claude', 'workbench'), { recursive: true })
  if (rootPath !== undefined) writeFileSync(join(home, '.claude', 'workbench', 'hq-root'), rootPath + '\n')
  // the installed copy lives in the shared folder, away from the plugin
  const copy = join(home, '.claude', 'workbench', 'statusline.sh')
  copyFileSync(shimScript, copy)
  return { home, copy }
}

function runShim(copy, home, path, extraEnv = {}) {
  return spawnSync('/bin/sh', [copy], { input: '{"session_id":"s"}', env: { PATH: path, HOME: home, ...extraEnv }, encoding: 'utf8' })
}

test('shim prints nothing when the target is missing', () => {
  const nodeDir = dirname(process.execPath)
  // hq-root points at a removed folder
  const gone = join(tmp(), 'removed')
  let { home, copy } = shimSetup(gone)
  let r = runShim(copy, home, nodeDir)
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
  // no hq-root at all
  ;({ home, copy } = shimSetup(undefined))
  r = runShim(copy, home, nodeDir)
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
  // empty hq-root
  ;({ home, copy } = shimSetup(''))
  r = runShim(copy, home, nodeDir)
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
})

test('shim prints nothing when node is not on PATH', () => {
  const root = tmp()
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', 'statusline.mjs'), 'console.log("ran")')
  const { home, copy } = shimSetup(root)
  const r = runShim(copy, home, tmp())
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
})

test('shim runs node on the plugin script, passing stdin through, from any location', () => {
  const root = tmp()
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', 'statusline.mjs'), 'let b="";process.stdin.on("data",d=>b+=d).on("end",()=>console.log("got "+b))')
  const { home, copy } = shimSetup(root)
  const r = runShim(copy, home, dirname(process.execPath))
  assert.equal(r.stdout, 'got {"session_id":"s"}\n')
  // WORKBENCH_HOME wins over HOME
  const other = tmp()
  mkdirSync(join(other, '.claude', 'workbench'), { recursive: true })
  writeFileSync(join(other, '.claude', 'workbench', 'hq-root'), root)
  const r2 = runShim(copy, tmp(), dirname(process.execPath), { WORKBENCH_HOME: other })
  assert.equal(r2.stdout, 'got {"session_id":"s"}\n')
})

test('shim prints nothing and exits 0 when the renderer fails', () => {
  const root = tmp()
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', 'statusline.mjs'), 'console.error("boom"); process.exit(3)')
  const { home, copy } = shimSetup(root)
  const r = runShim(copy, home, dirname(process.execPath))
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
  assert.equal(r.stderr, '')
})

test('the renderer is not a user command: no bin/ folder, the shim runs scripts/statusline.mjs without exec', () => {
  assert.equal(existsSync(join(pluginRoot, 'bin')), false)
  const shim = readFileSync(shimScript, 'utf8')
  assert.match(shim, /^node "\$root\/scripts\/statusline\.mjs" 2>\/dev\/null \|\| exit 0$/m)
  assert.doesNotMatch(shim, /\bexec\b/)
})

test('write-root writes only when the workbench folder exists', () => {
  const home = tmp()
  const run = () =>
    spawnSync(process.execPath, [writeRootScript], {
      input: '{}',
      env: { PATH: process.env.PATH, HOME: home, WORKBENCH_HOME: home, CLAUDE_PLUGIN_ROOT: '/some/plugin/root' },
      encoding: 'utf8',
    })
  let r = run()
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
  assert.equal(existsSync(join(home, '.claude')), false)
  mkdirSync(join(home, '.claude', 'workbench'), { recursive: true })
  r = run()
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
  assert.equal(readFileSync(join(home, '.claude', 'workbench', 'hq-root'), 'utf8').trim(), '/some/plugin/root')
  assert.deepEqual(readdirSync(join(home, '.claude', 'workbench')), ['hq-root'])
  rmSync(home, { recursive: true, force: true })
})

// ---- fix round 1: locking and agent_id tracking ----
const trackAsync = (data, payload) =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, [trackScript], { env: env({ CLAUDE_PLUGIN_DATA: data }), stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    c.stdout.on('data', (d) => (out += d))
    c.on('close', (code) => resolve({ code, out }))
    c.stdin.end(JSON.stringify(payload))
  })

test('parallel hooks lose no updates', async () => {
  const data = tmp()
  const n = 12
  const creates = await Promise.all(Array.from({ length: n }, (_, i) => trackAsync(data, taskCreate(String(i + 1), `T${i + 1}`))))
  assert.ok(creates.every((r) => r.code === 0 && r.out === ''))
  assert.equal(readState(data).tasks.length, n)
  const starts = await Promise.all(
    Array.from({ length: n }, (_, i) => trackAsync(data, { session_id: SID, hook_event_name: 'SubagentStart', agent_id: `a${i}`, agent_type: 'Explore' })),
  )
  assert.ok(starts.every((r) => r.code === 0))
  let s = readState(data)
  assert.equal(s.agentsRunning, n)
  assert.equal(s.tasks.length, n)
  // duplicate start does not double count; stop by id removes that agent only
  await trackAsync(data, { session_id: SID, hook_event_name: 'SubagentStart', agent_id: 'a0' })
  assert.equal(readState(data).agentsRunning, n)
  await Promise.all(
    Array.from({ length: 5 }, (_, i) => trackAsync(data, { session_id: SID, hook_event_name: 'SubagentStop', agent_id: `a${i}` })),
  )
  s = readState(data)
  assert.equal(s.agentsRunning, n - 5)
  assert.deepEqual(readdirSync(data).sort(), [`state-${SID}.json`])
})

test('subagent events without agent_id fall back to a counter, never below 0', () => {
  const data = tmp()
  const ev = (hook_event_name) => ({ session_id: SID, hook_event_name })
  track(data, ev('SubagentStop'))
  track(data, ev('SubagentStart'))
  track(data, ev('SubagentStart'))
  assert.equal(readState(data).agentsRunning, 2)
  track(data, ev('SubagentStop'))
  track(data, ev('SubagentStop'))
  track(data, ev('SubagentStop'))
  assert.equal(readState(data).agentsRunning, 0)
})

test('a stale lock is broken; a live lock makes the hook give up silently', () => {
  const data = tmp()
  const lock = join(data, `state-${SID}.json.lock`)
  mkdirSync(lock)
  const old = (Date.now() - 10_000) / 1000
  utimesSync(lock, old, old)
  track(data, taskCreate('1', 'x'))
  assert.equal(readState(data).tasks.length, 1)
  assert.equal(existsSync(lock), false)
  // a fresh lock held by someone else: bounded wait, then exit 0 with nothing written
  const data2 = tmp()
  mkdirSync(join(data2, `state-${SID}.json.lock`))
  const t0 = Date.now()
  const r = spawnSync(process.execPath, [trackScript], { input: JSON.stringify(taskCreate('1', 'x')), env: env({ CLAUDE_PLUGIN_DATA: data2 }), encoding: 'utf8' })
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
  assert.ok(Date.now() - t0 < 5000)
  assert.equal(existsSync(join(data2, `state-${SID}.json`)), false)
  assert.ok(existsSync(join(data2, `state-${SID}.json.lock`)))
})
