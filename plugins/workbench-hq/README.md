# workbench-hq (Session HQ)

A live panel for the question "what is running, on which model, at what cost, and what is left". Part of the [workbench marketplace](../../README.md); install with `/plugin install workbench-hq@workbench` (the bundle `workbench-suite` includes it). It works on its own and needs Claude Code 2.1.334 or later.

It is a mod, which means code that runs inside Claude Code with your permissions. Run `claude plugin validate plugins/workbench-hq` on a checkout to list what it does before installing. It makes no network requests and makes no model calls.

## What you see

**Band above the prompt.** One row, hidden when there are no tasks and no subagents:

```
Phase 2/3 Build ▓▓▓░░ 6/13 · now: Writing parser tests · ● 2 running ✓ 1 · $5.02 · 5h 34%
```

Press it, or type `/workbench-hq`, to open the pane.

**Pane** with an Agents view and a Phases view. On a terminal, `1` shows Agents, `2` Phases and `3` both.

- Phases: tasks grouped by their `metadata.phase`, phases in the order first seen, each with done/total and a state (done, active, not started). Tasks show their state and elapsed time; the active task is highlighted. Tasks without a phase go under "Tasks"; done phases collapse.
- Agents: totals (session cost, 5-hour and weekly limits), a main-session row (model, effort, cost), then each subagent or teammate under its parent with status, name, model, effort, elapsed time, what it is doing now, a token sparkline, tokens and cost, and a "by model" spend line. Actions: open the agent's transcript, and stop it (through the `TaskStop` tool).

**Agent rows.** Where Claude Code draws its own agent rows (terminal, VS Code Focus view from 2.1.326), the plugin appends `model·effort  tokens  sparkline  cost`. Desktop shows the same without the sparkline.

Crowded and narrow surfaces: rows are cut with an ellipsis to the pane width, the agent list shows the newest running agents first with a "+N more" line, and nothing wraps mid-row.

## Feeding it phases

Phases come from task metadata. The always-on guidance from the `workbench` plugin tells Claude to set `metadata.phase` (a short phase name) when it creates tasks. If you use `workbench-hq` without `workbench`, ask Claude to do the same. Tasks it did not see being created (a session resumed before install, a `TodoWrite`-only session) appear under "Tasks".

## Status-line fallback

Where mods do not run (a managed org that blocks them, `claude -p` hosts that show a status line), the plugin's classic command hooks still track tasks and subagents (`PostToolUse` on `TaskCreate|TaskUpdate|TodoWrite`, `SubagentStart`, `SubagentStop`) in a small file in the plugin's data folder. `/workbench:setup` (step `statusline`) installs a shim at `~/.claude/workbench/statusline.sh` and sets it as your `statusLine`. The line looks like:

```
Opus·high │ ctx 34% │ $5.02 │ 5h 34% · wk 12% │ agents 1● │ P1/2 Mockups 1/2
```

The shim finds the plugin through `~/.claude/workbench/hq-root`, which the plugin refreshes at each session start (only if that folder already exists), so the line appears from the session after setup. It runs the renderer `scripts/statusline.mjs` inside the plugin (not a command on your PATH). If the plugin is gone, the target is missing, `node` is not on PATH or the renderer fails, the shim (a plain `sh` script) prints nothing and exits 0, so an uninstall never leaves a broken status line. The scripts need Node.js 20 or later.

## Where it works

See the [compatibility table](../../docs/compatibility.md). Mods do not run in the Desktop app's WSL sessions, nor in its SSH sessions when the plugin is installed only on your computer, and they draw nothing under `claude -p`. They do run on native Windows; the status-line fallback there needs Git Bash (see [Native Windows](../../docs/compatibility.md#native-windows)).

## Tests

`claude plugin test plugins/workbench-hq` for the mod; `node --test plugins/workbench-hq/test/*.test.mjs` for the status-line script and hooks.
