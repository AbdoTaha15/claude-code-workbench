// Sample state for the `demo_data` development option: phases, tasks, agents
// and usage like the design mockups, so the drawing can be checked without
// spending on real subagents. Off by default; never written to the transcript.
import type { AgentVM, HqUsage, Task } from '../types'

const MIN = 60_000

export function demoState(now: number): { tasks: Task[]; agents: AgentVM[]; usage: HqUsage } {
  const t = (id: string, phase: string, subject: string, status: Task['status'], extra: Partial<Task> = {}): Task => ({
    id,
    subject,
    status,
    phase,
    ...extra,
  })
  const done = (mins: number, took: number) => ({ startedAt: now - mins * MIN, endedAt: now - mins * MIN + took })
  const tasks: Task[] = [
    t('1', 'Recon', 'Load brainstorming and mod guidance', 'completed', done(18, MIN)),
    t('2', 'Recon', 'Skim repos and the user setup', 'completed', done(17, 3 * MIN)),
    t('3', 'Recon', 'Read mod API types', 'completed', done(14, 2 * MIN)),
    t('4', 'Research', 'Official Claude Code docs', 'in_progress', {
      activeForm: 'Reading the official docs',
      agentId: 'demo-docs',
      startedAt: now - 6 * MIN,
    }),
    t('5', 'Research', 'Community plugins and monitors', 'in_progress', {
      activeForm: 'Surveying community plugins',
      agentId: 'demo-community',
      startedAt: now - 6 * MIN,
    }),
    t('6', 'Research', 'Language survey for LSP picks', 'completed', { ...done(9, 41_000), agentId: 'demo-scan' }),
    t('7', 'Mockups', 'Desktop pane', 'in_progress', { activeForm: 'Building the desktop pane', startedAt: now - 2 * MIN }),
    t('8', 'Mockups', 'Terminal pane', 'pending'),
    t('9', 'Mockups', 'Compact band and status line', 'pending'),
    t('10', 'Mockups', 'VS Code pane', 'pending'),
    t('11', 'Decide together', 'Recommend environment', 'pending'),
    t('12', 'Decide together', 'Pick mod UI direction', 'pending'),
    t('13', 'Spec and plan', 'Write design doc', 'pending'),
  ]
  const agents: AgentVM[] = [
    {
      id: 'demo-docs',
      depth: 0,
      name: 'docs-research',
      status: 'running',
      model: 'claude-sonnet-5-5',
      effort: 'high',
      label: 'Reading /en/plugins-reference',
      tokens: 61_000,
      spark: '▁▂▃▃▄▅▆█',
      costUsd: 0.48,
      ctxPct: 31,
      elapsedMs: 6 * MIN + 12_000,
    },
    {
      id: 'demo-community',
      depth: 0,
      name: 'community',
      status: 'running',
      model: 'claude-sonnet-5-5',
      effort: 'high',
      label: 'Comparing plugin repositories',
      tokens: 47_000,
      spark: '▁▂▂▃▄▅▆█',
      costUsd: 0.39,
      ctxPct: 24,
      elapsedMs: 6 * MIN + 9_000,
    },
    {
      id: 'demo-scan',
      depth: 0,
      name: 'lang-scan',
      status: 'completed',
      model: 'claude-haiku-5-5',
      effort: 'low',
      label: 'Reported: TS/JS, Python, Dart',
      tokens: 9_000,
      spark: '▁▃▆█████',
      costUsd: 0.01,
      ctxPct: 5,
      elapsedMs: 41_000,
    },
  ]
  const usage: HqUsage = {
    costUsd: 5.02,
    fiveHourPct: 34,
    weekPct: 12,
    model: 'claude-opus-5-5',
    effort: 'high',
    ctxPct: 14,
  }
  return { tasks, agents, usage }
}
