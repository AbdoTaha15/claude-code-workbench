import type { AgentSpawnResult, On, PluginOptions } from 'claude-code'

export type SpawnFacts = {
  subagentType: string
  // The engine's own definition (provider `engine`), not an agent file or plugin of the same name.
  isBuiltin: boolean
  model?: string
  fork: boolean
  isTeammate?: true
  workflow?: unknown
  // Set when the spawn resumes an existing subagent; it keeps the model it started with.
  resume?: unknown
}

export type RoutingConfig = { enabled: boolean; explore: string; general: string; plan: string }

// Built-in subagent types and the config key holding each one's default model.
const BUILT_INS: Readonly<Record<string, 'explore' | 'general' | 'plan'>> = {
  Explore: 'explore',
  'general-purpose': 'general',
  Plan: 'plan',
}

// The model to set on a spawn, or undefined to leave it as the call made it.
export function chooseModel(input: SpawnFacts, cfg: RoutingConfig, forced: boolean): string | undefined {
  if (!cfg.enabled || forced) return undefined
  if (!input.isBuiltin || input.fork || input.isTeammate || input.workflow !== undefined || input.resume) return undefined
  if (input.model) return undefined
  const key = Object.hasOwn(BUILT_INS, input.subagentType) ? BUILT_INS[input.subagentType] : undefined
  return key ? cfg[key] || undefined : undefined
}

const text = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim() : fallback)

export function routingConfig(options: PluginOptions): RoutingConfig {
  return {
    enabled: options.routing_enabled !== false,
    explore: text(options.model_explore, 'haiku'),
    general: text(options.model_general, 'sonnet'),
    plan: text(options.model_plan, 'opus'),
  }
}

const isSet = (v: unknown) => typeof v === 'string' && v.trim() !== ''

type Env = { get: (name: string) => Promise<string | undefined> }
type SettingsReader = { read: (args: { key: string }) => Promise<unknown> }

// True when the session forces one model on every subagent, which outranks a hook.
export async function subagentModelForced($: { env: Env; settings: SettingsReader }): Promise<boolean> {
  if (isSet(await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL'))) return true
  if (isSet(await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL_FORCE'))) return true
  const env = await $.settings.read({ key: 'env' })
  if (!env || typeof env !== 'object') return false
  const vars = env as Record<string, unknown>
  return isSet(vars.CLAUDE_CODE_SUBAGENT_MODEL) || isSet(vars.CLAUDE_CODE_SUBAGENT_MODEL_FORCE)
}

// Sets a default model on built-in subagents spawned without one. A failure
// anywhere passes the spawn on unchanged: routing never blocks a spawn.
export function registerRouting(on: On, options: PluginOptions): void {
  const cfg = routingConfig(options)
  on('agent.spawn', async ($, e, next): Promise<AgentSpawnResult> => {
    const facts = { ...e, isBuiltin: e.provider.plugin === 'engine' }
    if (chooseModel(facts, cfg, false) === undefined) return next(e)
    const model = chooseModel(facts, cfg, await subagentModelForced($))
    return next(model ? { ...e, model } : e)
  }).catch(($, e, next) => next(e))
}
