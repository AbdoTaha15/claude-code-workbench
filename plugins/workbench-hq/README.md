# workbench-hq (Session HQ)

A live panel for the question "what is running, on which model, at what cost, and what is left". Part of the [workbench marketplace](../../README.md); install with `/plugin install workbench-hq@workbench` (the bundle `workbench-suite` includes it). It works on its own and needs Claude Code 2.1.334 or later.

It is a mod, which means code that runs inside Claude Code with your permissions. Run `claude plugin validate plugins/workbench-hq` on a checkout to list what it does before installing. It makes no network requests and makes no model calls.

## What you see

**Band above the prompt.** One row, hidden when there are no tasks and no subagents (and while a survey holds the band):

```
Phase 3/5 Mockups  ██████░░░░░░ 6/13  now: Building desktop pane      ● 2  ✓ 1  $5.02  5h 34%  o: open
```

The phase is bold, the bar is drawn in two colours (done in the accent colour, the rest in a dim track), running agents are blue, waiting ones amber, finished ones green, failed ones red, and the 5-hour figure turns amber, then red, near its limit. On a narrow terminal the least needed parts drop first. Desktop and VS Code draw the same row with an Svg bar and an "Open HQ" button. Press `o` while the band has the focus, click the button, or type `/workbench-hq` to open the pane.

**Pane** with Agents, Phases and Both tabs (`1`, `2`, `3` while the pane has the focus).

- Terminal: a dense, monospaced table. AGENTS lists the main session and each subagent or teammate under its parent in aligned columns (name, model·effort, tokens, a coloured token sparkline, cost), with a dim "doing" line under each (what it is doing now, and how long it has run). A totals row shows the session cost, a 5-hour usage bar and the weekly figure, then a "by model" spend line. PHASES lists each phase as `✓`, `◐` or `○` with done/total flush right; the phase under way lists its tasks as `[x]`, `[■]` (highlighted, with its agent and time) and `[ ]`.
- Desktop and VS Code: a phase stepper (dots joined by lines), "Phase 3 of 5 · Mockups", "Now" and "Next"; agent rows you click to expand into a card with what the agent is doing, its figures, an Svg sparkline and its actions; usage tiles on the Agents tab; phase cards on the Phases tab; "This phase" as a checklist on Both.
- One agent is selected at a time, and only it shows its actions: open its transcript, and stop it (through the `TaskStop` tool). In the terminal, `j`/`k` move the selection among the agents shown, `o` opens the transcript and `s` stops the agent; click or Enter on a name selects it, and again on the selected one opens its transcript. On Desktop and VS Code a click on an agent opens its card, and a second click closes it.

**Agent rows.** Where Claude Code draws its own agent rows (terminal, VS Code Focus view from 2.1.326), the plugin appends `model·effort  tokens  sparkline  cost`, the sparkline in the agent's status colour. Desktop shows the same without the sparkline.

Crowded and narrow surfaces: rows are cut with an ellipsis to the pane width, the terminal table drops its trend, then model, then token columns as the pane narrows, the agent list shows the newest running agents first with a "+N more" line, and nothing wraps mid-row. Colours are theme keys, so light and dark themes both read.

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

## Development option: demo data

The plugin declares one `userConfig` option for development, `demo_data` (default off). When it is on, each session start fills the band and the pane with sample phases, tasks, agents and usage (like the design mockups) instead of the session's own, so the drawing can be checked without running real subagents; the sample is not written to the transcript. Turn it on only in a scratch session, for example:

```
claude --plugin-dir plugins/workbench-hq --settings '{"pluginConfigs":{"workbench-hq@inline":{"options":{"demo_data":true}}}}'
```

For an installed copy the key is `workbench-hq@workbench`, or use the plugin's row in the config menu. Leave it off for normal use.

## Tests

`claude plugin test plugins/workbench-hq` for the mod; `node --test plugins/workbench-hq/test/*.test.mjs` for the status-line script and hooks.
