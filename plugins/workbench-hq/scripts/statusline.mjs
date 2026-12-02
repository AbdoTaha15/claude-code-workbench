#!/usr/bin/env node
// Status line renderer for workbench-hq. Reads the status-line JSON on stdin and
// the per-session state written by hooks/track.mjs. Prints one line; on any
// failure prints nothing and exits 0.
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SEP = ' │ '
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

export function formatStatusLine(input, state) {
  const i = input ?? {}
  const parts = []

  const model = i.model?.display_name
  if (typeof model === 'string' && model) {
    const effort = i.effort?.level
    parts.push(typeof effort === 'string' && effort ? `${model}·${effort}` : model)
  }
  const ctx = num(i.context_window?.used_percentage)
  if (ctx !== undefined) parts.push(`ctx ${Math.round(ctx)}%`)
  const cost = num(i.cost?.total_cost_usd)
  if (cost !== undefined) parts.push(`$${cost.toFixed(2)}`)
  const five = num(i.rate_limits?.five_hour?.used_percentage)
  const week = num(i.rate_limits?.seven_day?.used_percentage)
  const limits = [five !== undefined && `5h ${Math.round(five)}%`, week !== undefined && `wk ${Math.round(week)}%`].filter(Boolean)
  if (limits.length) parts.push(limits.join(' · '))

  if (state && typeof state === 'object') {
    if (num(state.agentsRunning) > 0) parts.push(`agents ${state.agentsRunning}●`)
    const phases = Array.isArray(state.phases) ? state.phases : []
    const idx = phases.findIndex((p) => p && p.done < p.total)
    if (idx >= 0) {
      const p = phases[idx]
      parts.push(`P${idx + 1}/${phases.length} ${p.name} ${p.done}/${p.total}`)
    }
  }
  return parts.join(SEP)
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

// The status line runs from settings, not as a plugin, so CLAUDE_PLUGIN_DATA is
// normally unset: look in the plugin data folders under the home instead
// (~/.claude/plugins/data/<plugin>-<marketplace>/).
function loadState(sid) {
  if (typeof sid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sid)) return null
  const name = `state-${sid}.json`
  if (process.env.CLAUDE_PLUGIN_DATA) return readJson(join(process.env.CLAUDE_PLUGIN_DATA, name))
  const base = join(process.env.WORKBENCH_HOME || homedir(), '.claude', 'plugins', 'data')
  try {
    for (const d of readdirSync(base).filter((n) => n.startsWith('workbench-hq')).sort()) {
      const s = readJson(join(base, d, name))
      if (s) return s
    }
  } catch {}
  return null
}

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const line = formatStatusLine(input, loadState(input?.session_id))
  if (line) process.stdout.write(line + '\n')
}

let direct = false
try {
  direct = realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
} catch {}
if (direct) {
  try {
    main()
  } catch (err) {
    process.stderr.write(`workbench-hq statusline: ${err?.message ?? err}\n`)
  }
}
