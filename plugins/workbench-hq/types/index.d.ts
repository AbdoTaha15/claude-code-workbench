// The HQ mod's data model and its state contract. The pane and band draw from these.

export type TaskStatus = 'pending' | 'in_progress' | 'completed'

export type Task = {
  id: string
  subject: string
  activeForm?: string
  status: TaskStatus
  // `metadata.phase` from the task call; "Tasks" when it gave none.
  phase: string
  // The subagent that last created or updated the task; absent for the main loop.
  agentId?: string
  // When the task was first seen in progress, and when it was completed (ms).
  startedAt?: number
  endedAt?: number
}

export type Phase = {
  name: string
  done: number
  total: number
  state: 'done' | 'active' | 'pending'
  tasks: Task[]
}

export type AgentVM = {
  id: string
  // 0 for an agent the main loop spawned, one more per parent below that.
  depth: number
  name: string
  status: string
  model?: string
  effort?: string
  // The first line of the agent's latest progress summary.
  label: string
  tokens: number
  spark: string
  // An estimate (SessionCost), not the bill.
  costUsd?: number
  ctxPct?: number
  elapsedMs: number
}

export type HqTab = 'phases' | 'agents' | 'both'

export type HqUsage = {
  // The session's total cost so far, subagents included: an estimate, not the bill.
  costUsd: number
  fiveHourPct?: number
  weekPct?: number
  model?: string
  effort?: string
  ctxPct?: number
}

declare module 'claude-code' {
  interface PluginState {
    'workbench-hq': {
      tasks: Shaped<Task[]>
      tab: HqTab
      agents: AgentVM[]
      usage: HqUsage
      // The agent the pane has selected (its id); "" for none yet.
      selected: string
    }
  }
}
