import { expect, mock, test } from 'claude-code/testing'
import type { AgentSpawnInput, On } from 'claude-code'

import { chooseModel } from './routing'

const DEFAULTS = { enabled: true, explore: 'haiku', general: 'sonnet', plan: 'opus' }
const spawn = (subagentType: string, extra: Partial<Parameters<typeof chooseModel>[0]> = {}) => ({
  subagentType,
  isBuiltin: true,
  fork: false,
  ...extra,
})

test('fills a missing model for Explore, general-purpose and Plan', () => {
  expect(chooseModel(spawn('Explore'), DEFAULTS, false)).toBe('haiku')
  expect(chooseModel(spawn('general-purpose'), DEFAULTS, false)).toBe('sonnet')
  expect(chooseModel(spawn('Plan'), DEFAULTS, false)).toBe('opus')
})

test('uses the configured models', () => {
  const cfg = { enabled: true, explore: 'sonnet', general: 'opus', plan: 'fable' }
  expect(chooseModel(spawn('Explore'), cfg, false)).toBe('sonnet')
  expect(chooseModel(spawn('general-purpose'), cfg, false)).toBe('opus')
  expect(chooseModel(spawn('Plan'), cfg, false)).toBe('fable')
})

test('never overrides an explicit model', () => {
  expect(chooseModel(spawn('Explore', { model: 'opus' }), DEFAULTS, false)).toBe(undefined)
  expect(chooseModel(spawn('Plan', { model: 'haiku' }), DEFAULTS, false)).toBe(undefined)
})

test('leaves plugin and custom agents alone', () => {
  expect(chooseModel(spawn('superpowers:code-reviewer'), DEFAULTS, false)).toBe(undefined)
  expect(chooseModel(spawn('my-agent'), DEFAULTS, false)).toBe(undefined)
})

test('leaves an agent file named like a built-in alone', () => {
  expect(chooseModel(spawn('Explore', { isBuiltin: false }), DEFAULTS, false)).toBe(undefined)
  expect(chooseModel(spawn('Plan', { isBuiltin: false }), DEFAULTS, false)).toBe(undefined)
  expect(chooseModel(spawn('general-purpose', { isBuiltin: false }), DEFAULTS, false)).toBe(undefined)
})

test('skips forks, teammates and workflow agents', () => {
  expect(chooseModel(spawn('fork', { fork: true }), DEFAULTS, false)).toBe(undefined)
  expect(chooseModel(spawn('general-purpose', { fork: true }), DEFAULTS, false)).toBe(undefined)
  expect(chooseModel(spawn('general-purpose', { isTeammate: true }), DEFAULTS, false)).toBe(undefined)
  expect(chooseModel(spawn('general-purpose', { workflow: { runId: 'wf_1' } }), DEFAULTS, false)).toBe(undefined)
})

test('skips a resumed agent', () => {
  expect(chooseModel(spawn('general-purpose', { resume: { agentId: 'a1' } }), DEFAULTS, false)).toBe(undefined)
})

test('stands down when the subagent model is forced', () => {
  expect(chooseModel(spawn('Explore'), DEFAULTS, true)).toBe(undefined)
})

test('respects the off switch', () => {
  expect(chooseModel(spawn('Explore'), { ...DEFAULTS, enabled: false }, false)).toBe(undefined)
})

// The engine beneath the plugin: env and settings answered from memory, and the
// bottom of the agent.spawn chain records what reached it.
function engine(on: On, env: Record<string, string> = {}, settings: Record<string, unknown> = {}) {
  const seen: AgentSpawnInput[] = []
  mock.env(on, env)
  on('settings.read', () => ({ value: settings }))
  on('agent.spawn', (_, e) => {
    seen.push(e)
    return { model: e.model ?? e.parentModel }
  })
  return seen
}

// An Agent tool call's spawn, whole, as the engine raises it.
const raised = (subagentType: string, extra: Partial<AgentSpawnInput> = {}): AgentSpawnInput => ({
  tool_use_id: 'toolu_1',
  prompt: 'Find the config loader.',
  description: 'Find config loader',
  subagentType,
  provider: { plugin: 'engine', tier: 'core' },
  parentModel: 'parent-model',
  background: false,
  fork: false,
  ...extra,
})

test('hook rewrites the spawn', async ($, on) => {
  const seen = engine(on)
  await $.agent.spawn(raised('Explore'))
  expect(seen.length).toBe(1)
  expect(seen[0]?.model).toBe('haiku')
})

test('hook reads the configured model from options', { options: { model_plan: 'fable' } }, async ($, on) => {
  const seen = engine(on)
  await $.agent.spawn(raised('Plan'))
  expect(seen[0]?.model).toBe('fable')
})

test('hook passes an explicit model through', async ($, on) => {
  const seen = engine(on)
  await $.agent.spawn(raised('Explore', { model: 'opus' }))
  expect(seen[0]?.model).toBe('opus')
})

test('hook leaves plugin agents, forks and teammates alone', async ($, on) => {
  const seen = engine(on)
  await $.agent.spawn(raised('superpowers:code-reviewer', { provider: { plugin: 'superpowers', tier: 'user' } }))
  await $.agent.spawn(raised('fork', { fork: true }))
  await $.agent.spawn(raised('general-purpose', { isTeammate: true }))
  expect(seen.map((e) => e.model)).toEqual([undefined, undefined, undefined])
})

test('hook leaves a resumed subagent alone', async ($, on) => {
  const seen = engine(on)
  await $.agent.spawn(raised('Explore', { resume: { agentId: 'agent_1' }, prompt: 'Carry on.' }))
  expect(seen.length).toBe(1)
  expect(seen[0]?.model).toBe(undefined)
})

test('hook leaves a project or user agent named Explore alone', async ($, on) => {
  const seen = engine(on)
  // What a session raises for .claude/agents/Explore.md: provider project/user, not engine/core.
  await $.agent.spawn(raised('Explore', { provider: { plugin: 'project', tier: 'user' } }))
  await $.agent.spawn(raised('Plan', { provider: { plugin: 'user', tier: 'user' } }))
  expect(seen.map((e) => e.model)).toEqual([undefined, undefined])
})

test('hook does nothing when routing is off', { options: { routing_enabled: false } }, async ($, on) => {
  const seen = engine(on)
  await $.agent.spawn(raised('Explore'))
  expect(seen[0]?.model).toBe(undefined)
})

test('hook stands down when the environment forces a subagent model', async ($, on) => {
  const seen = engine(on, { CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' })
  await $.agent.spawn(raised('Explore'))
  expect(seen[0]?.model).toBe(undefined)
})

test('hook stands down when settings force a subagent model', async ($, on) => {
  const seen = engine(on, {}, { env: { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' } })
  await $.agent.spawn(raised('Explore'))
  expect(seen[0]?.model).toBe(undefined)
})

test('a failing check never blocks the spawn', async ($, on) => {
  const seen: AgentSpawnInput[] = []
  on('env.get', () => {
    throw new Error('env unavailable')
  })
  on('agent.spawn', (_, e) => {
    seen.push(e)
    return { model: e.model ?? e.parentModel }
  })
  const result = await $.agent.spawn(raised('Explore'))
  expect(result.deny).toBe(undefined)
  expect(seen.length).toBe(1)
})
