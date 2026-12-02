# Workbench: a user-wide Claude Code environment, as a plugin marketplace

Date: 2026-12-03 · Status: draft for approval (v2, after builder review) · Target: Claude Code v2.1.334 (the build this was researched on)

## 1. Intent

The owner wants a public, installable Claude Code environment that anyone can add with one line and that works the same in the terminal CLI, the VS Code extension, the Desktop app's Code tab and JetBrains (through its terminal). It packages what the owner has already proven in their own repos (area-filed project memory, model/effort routing for subagents, live-docs lookups, CodeGraph and Graphify) into something general, and adds two things nobody ships well yet: a live view of what every agent in the session is doing and costing, and a live phase/task checklist.

Why: today this setup lives in one person's `~/.claude` and in per-repo `.claude/` folders, copied by hand. Every new machine or repo starts from zero, and the expensive mistakes (Opus doing Haiku's work, lost context between sessions, not knowing what background agents are doing) repeat.

Success looks like: one install line; a pane that answers "what is running, on which model, at what cost, and what is left" at a glance; subagents that land on the right model without the user writing it in every prompt; a new session that knows where the last one stopped; and an environment that costs little context on every turn.

## 2. Principles (decided with the owner)

1. **Official first.** Where Claude Code has an official tool or mechanism, use it and don't rebuild it: official LSP plugins from `claude-plugins-official` (no custom LSP entries, none for Dart: Dart code intelligence comes from CodeGraph and Graphify); official auto memory for durable facts; official permission rules for safety; official status line; official `/resume`, `/context`, `/tasks`, `/doctor`.
2. **Small parts, one bundle.** A marketplace of small plugins plus a bundle plugin that depends on them.
3. **Nothing written outside the plugins without consent.** Plugins can't ship settings, rules or `CLAUDE.md`, so `/workbench:setup` writes the few things that need settings, asks per step, records everything it writes, and `/workbench:undo` reverses it.
4. **Cheap by default.** Always-on context stays small; procedures live in skills; MCP servers are opt-in.
5. **Degrades, never breaks.** Every mod feature has a non-mod fallback for builds, orgs or sessions where mods don't run.

## 3. Goals, non-goals, anti-goals

Goals
- One-line install of the whole environment, and per-part install.
- Session HQ mod: agent monitor + phase tracker, on terminal (incl. JetBrains), Desktop and VS Code.
- Subagent routing: model defaults for built-in agent types, explicit model/effort guidance backed by live docs.
- Cross-session continuity: handoff notes on top of official auto memory.
- Opt-in setup of CodeGraph and Graphify MCP servers, and suggestions of the official LSP plugins for detected languages.
- Pulls in superpowers and andrej-karpathy-skills.
- An audit command that reports context cost, duplicates and missing binaries.

Non-goals (v1)
- A predefined `agents/` folder or persona roster. Behaviour only.
- A web dashboard, a local server, or OpenTelemetry export.
- Parsing plan files into phases (phases come from task metadata, §6.3).
- Agent teams support beyond showing teammates in the monitor.
- Desktop WSL/SSH sessions and native Windows (plugins don't load there; documented, not worked around).
- Automatic revert of setup on uninstall (§6.7).

Anti-goals (would make it a failure even if it works)
- Context bloat: recurring always-on text over ~1,500 characters, or MCP servers enabled by default.
- Silently overriding a model the user or an agent definition chose.
- Writing to the user's settings or home folder without asking.
- Shipping anything personal or private: the owner's email, repo names, org details or settings must never appear in the public repo.
- Rebuilding something Claude Code already does officially.

## 4. Constraints from the official docs and the v2.1.334 types

- A plugin can ship: skills, commands, hooks (`hooks/hooks.json`), mods (`hooks.json` `modules`), MCP servers (`.mcp.json`), LSP servers, output styles, monitors, `bin/`, `userConfig`, `dependencies`, `engines`. It **cannot** ship settings, permissions, `env`, `statusLine`, rules, or a loaded `CLAUDE.md`, and it cannot register a marketplace.
- Plugin names can't start with `claude-`, `anthropic-` or `cc-plugin-`. A plugin's skills are namespaced by that plugin's own name (`/<plugin>:<skill>`).
- Each plugin has its own `${CLAUDE_PLUGIN_ROOT}` (changes on every update), `${CLAUDE_PLUGIN_DATA}` (survives updates, deleted on uninstall) and `userConfig`.
- Cross-marketplace `dependencies` install only if the root marketplace lists the other marketplace in `allowCrossMarketplaceDependenciesOn` and that marketplace is registered on the user's machine (`claude-plugins-official` is auto-added on the first interactive terminal run).
- A part can't be disabled while an enabled plugin depends on it: dropping a part means removing the bundle first, then installing the wanted parts directly.
- SessionStart hook `additionalContext` is capped at 10,000 characters and is paid every session.
- All `session.end` mod hooks together get ~1.5 s wall clock; a plugin can't raise it.
- Mods run in: terminal CLI (including IDE terminals and JetBrains), Desktop Code tab (local sessions), VS Code extension (2.1.299+). Not drawn under `claude -p`. Team/Enterprise orgs may block user mods. The API is early-access and changes between releases.
- Mod facts relied on: `$.agent.list()` lists **subagents and teammates only** (not the main session), each with `status`, `label`, `model`, `effort`, `tokenCount`, `tokenSamples` (16 readings ~5 s apart), `usage`, `cost`, `parentId`, `startTime`; `$.session.usage()` gives the session's `cost`, `context` and `rateLimits`; `agent.spawn` can set `model` (not effort), and a model set there outranks an agent definition's model and `CLAUDE_CODE_SUBAGENT_MODEL`; `turn.step` carries `agentId` and a rewritable `effort`; `TaskCreate` takes `metadata`; there is no `$.agent.stop` (stopping goes through the `TaskStop` tool); render sites `Pane`, `AbovePrompt`, `AgentRow` (terminal and VS Code Focus view, v2.1.326+; a one-line row on Desktop), `StatusLine`.
- The classic `TaskCreated` hook input has no `metadata`, and there is no task-updated hook event; `PostToolUse` on the task tools sees full inputs.
- There is no official Dart/Flutter LSP plugin. Per principle 1, none is added.

## 5. Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | One plugin with everything | Simplest install; all-or-nothing, heavy, every user pays for every part | Rejected |
| **B** | **One marketplace repo of small plugins + a bundle plugin that depends on them** | **One-line install and per-part choice; more release bookkeeping; parts share a small folder** | **Picked by the owner** |
| C | Install script that writes straight into `~/.claude` | Full control; not updatable via `/plugin`, invasive, hard to remove | Rejected |

## 6. The design

### 6.1 Repository, names and ownership

Public GitHub repo `claude-code-workbench` (name: builder-proposed, owner may rename). It is itself the marketplace, named `workbench`.

```
.claude-plugin/marketplace.json        # marketplace "workbench"
plugins/
  workbench-suite/                     # bundle: manifest = name + dependencies only
  workbench/                           # core: guidance, delegate, routing mod, setup/doctor/undo
  workbench-hq/                        # Session HQ mod + its own fallback hooks + status-line script
  workbench-memory/                    # handoff mod + its SessionStart reader + /handoff skill
  workbench-intel/                     # CodeGraph + Graphify MCP entries
docs/                                  # README, per-plugin docs, this spec
.github/workflows/validate.yml         # claude plugin validate + tests on every PR
```

The core plugin is named `workbench` so its commands read `/workbench:setup`, `/workbench:doctor`, `/workbench:undo`. The bundle is `workbench-suite`.

**Each plugin owns its own data and works on its own.** No plugin reads another plugin's `${CLAUDE_PLUGIN_DATA}`. The only shared location is `~/.claude/workbench/`, which exists only after `/workbench:setup` created it with consent; plugins write there only if it exists:
- `ledger.json` — everything setup wrote (§6.7);
- `statusline.sh` — the stable status-line shim;
- `hq-root` — written by workbench-hq's own SessionStart hook (no context output) with its current `${CLAUDE_PLUGIN_ROOT}`, so the shim survives updates.

`marketplace.json`:
- lists the four local plugins and the bundle (`"source": "./plugins/<name>"`);
- lists `andrej-karpathy-skills` with `{"source":"github","repo":"forrestchang/andrej-karpathy-skills"}`. It is re-listed rather than depended on from its own marketplace, because a new user who hasn't added that marketplace would get a bundle that fails to load. Users who already have it from `karpathy-skills` get a duplicate, which `/workbench:doctor` flags with the one-line uninstall of the other copy;
- sets `"allowCrossMarketplaceDependenciesOn": ["claude-plugins-official"]` so the bundle can depend on `superpowers@claude-plugins-official`.

Bundle `workbench-suite` dependencies: `workbench`, `workbench-hq`, `workbench-memory`, `andrej-karpathy-skills`, `superpowers@claude-plugins-official`. `workbench-intel` is **not** in the bundle (it needs binaries); `/workbench:setup` offers it.

Install lines for the README: `/plugin marketplace add <owner>/claude-code-workbench`, then `/plugin install workbench-suite@workbench`; Desktop: + → Plugins → Add marketplace; VS Code: `/plugins`; JetBrains: the terminal lines in the IDE terminal.

All plugins declare `engines: {"claude-code": ">=2.1.334"}` until tested on older builds.

### 6.2 workbench (core)

**Always-on guidance** — a SessionStart command hook (matchers `startup|resume|clear|compact`) prints at most ~1,500 characters, every session:
- delegation in one paragraph: give subagents self-contained briefs; pass `model` and `effort` on every Agent call; pick the cheapest model that can reliably do the task; load the `delegate` skill for current docs;
- phase tagging: when you create tasks, set `metadata.phase` (a short phase name) and work phases in order (feeds §6.3).

**Skills**
- `delegate` — how to start a subagent with model, effort and settings. It runs `workbench-docs sub-agents model-config` (a `bin/` script) which fetches `https://code.claude.com/docs/en/<page>.md`, caches it in `${CLAUDE_PLUGIN_DATA}/docs/` for 24 h, and prints the cached copy when offline. The skill tells Claude to trust the fetched page over its own memory, and carries the routing table (§6.5) with the user's `userConfig` overrides.
- `setup`, `doctor`, `undo` — §6.7.

**Routing mod** — the core plugin also holds a small hooks module with one `agent.spawn` hook (§6.5). Routing config (`userConfig`) and both its consumers (skill and hook) live in this one plugin.

**No guard hooks.** Safety goes through official permission deny rules, which setup offers (§6.7).

### 6.3 workbench-hq — the Session HQ mod

One mod, one pane with two views, plus compact always-on pieces. Direction from the mockups (canvas "Agent Monitor + Phase Tracker — UI options"): **C1 band above the prompt + docked pane (A on Desktop/VS Code, B in the terminal) + C4 enriched agent rows.** BesidePrompt (C3) is not in v1.

**Band (`AbovePrompt`)** — one row, collapsible: `Phase 3/5 Mockups ▓▓▓░░ 6/13 · now: <activeForm> · ● 2 running ✓ 1 · $5.02 · 5h 34%`. Pressing it, or `/workbench-hq:hq`, opens the pane. Hidden when there are no tasks and no subagents.

**Pane (`$.ui.open`)** — tabs `Phases` and `Agents` (terminal: keys `1` agents, `2` phases, `3` both stacked).
- *Phases*: tasks grouped by `metadata.phase`, phases in first-seen order; each phase shows done/total and a state (done, active, not started); tasks show their state (pending, in progress, completed), the agent running it when known, and elapsed time; the active task is highlighted. Tasks without a phase go under "Tasks". Phases collapse; done phases collapse by default.
- *Agents*: totals tiles (session cost, 5-hour and weekly limits from `$.session.usage()`); a main-session row built from `$.session.usage()` (model, effort, context share, cost; no sparkline or label, which the API doesn't give for main); then each subagent/teammate from `$.agent.list()`, indented under its `parentId`: status, name, model, effort, elapsed, `label` (what it's doing now), a sparkline from `tokenSamples`, tokens, cost, context share. Actions: open transcript (`$.ui.view({agentId})`) and stop (a `TaskStop` tool call with the agent's id). A "by model" line shows spend per model.

**Agent rows (`AgentRow`)** — append `model·effort  tokens  sparkline  cost` to Claude Code's own agent rows where that site exists (terminal, VS Code Focus view; Desktop's one-line row gets the text without the sparkline).

**Data**
- Agents: poll `$.agent.list()` and `$.session.usage()` every 5 s while anything runs (`$.clock.every`); stop when idle.
- Tasks: hook `tool.call` on `TaskCreate`, `TaskUpdate` and `TodoWrite` (observe the result, never change it); keep the list in `$.state` with `lasts: "transcript"` so resume, rewind and compaction keep it. Subagents' task calls are included.
- Values the drawing reads are declared in the mod's `types/index.d.ts` contract.

**Fallback: status line** — workbench-hq also ships classic command hooks: `PostToolUse` on `TaskCreate|TaskUpdate|TodoWrite` and `SubagentStart|SubagentStop`, writing a compact `${CLAUDE_PLUGIN_DATA}/state-<session_id>.json` (phase names from `metadata.phase`, counts, in-progress task, running agents). `statusline.sh` (in the plugin) reads the official status-line JSON on stdin plus that state file and prints one line: `model·effort │ ctx % │ $ │ 5h % · wk % │ agents N● │ P3 Mockups 6/13`. The shim `~/.claude/workbench/statusline.sh` execs it via `hq-root`, and prints nothing (exit 0) when the target is missing, so an uninstall never leaves a broken status line. This is what users see where mods don't run (managed orgs that block them, pre-mod builds, `claude -p` hosts that show a status line).

### 6.4 workbench-memory

Official auto memory stays the store for durable facts. Workbench adds **handoff notes** — "where I stopped, what's next, what's open" — per project, in `${CLAUDE_PLUGIN_DATA}/handoff/<project-slug>/`, keeping the last 10.

Writing (its own small mod, no model call on the hot path):
- **Rolling note, free:** on every `turn.complete` of the main loop, rewrite `latest.md` deterministically from what the mod observed: the last user prompt (first 300 chars), open tasks with phases (it watches the task tools itself), files edited this session, git branch, timestamp. Cheap file write, well inside any budget; nothing is lost at exit or `/clear`.
- **Summary, paid, on compaction:** on `session.compact`, one Haiku `$.model.complete` turns the recent messages plus the rolling note into a ≤ 1,200-character note (secrets pattern-scrubbed). If it fails or times out, the rolling note stands.
- **Manual:** `/workbench-memory:handoff` writes a summarised note with the main model; also the fallback when mods don't run.

Reading: its own SessionStart hook (`startup` only; `/resume` already restores the conversation) injects the newest note for the current project if under 7 days old, capped at 1,200 characters. This is separate from core's 1,500-character recurring budget: worst case at startup ~2,700 characters, typical sessions 1,500.

Project shared memory: `/workbench:setup` can scaffold the owner's proven pattern in a repo on request (`.claude/memory/<area>/MEMORY.md` indexes plus path-scoped `.claude/rules/memory-<area>.md` reminders). Off unless asked.

### 6.5 Routing defaults

| Agent type / work | Model | Effort (skill guidance) |
|---|---|---|
| `Explore`; search, read, summarise, collect | haiku | low–medium |
| `general-purpose`; implementation, tests, docs | sonnet | medium–high |
| `Plan`; hard debugging, multi-file refactors, design/security review | opus | high |
| lead session | untouched | untouched |

The `agent.spawn` hook sets **only the model**, and only when all of these hold: the agent type is one of the built-ins `Explore`, `general-purpose`, `Plan`; the call gave no `model`; it is not a fork, teammate or workflow agent; and neither `CLAUDE_CODE_SUBAGENT_MODEL` nor `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is set (process env or settings `env`). Plugin and custom agents are never touched, so their definitions keep their models. A `userConfig` switch turns the hook off; the per-type models are `userConfig` fields. Effort stays explicit, per the skill.

### 6.6 workbench-intel

- `.mcp.json` with `codegraph` (`codegraph serve --mcp`) and `graphify` (`graphify-mcp`). Not in the bundle; setup installs and enables it only after the binaries are on PATH.
- Setup installs binaries with consent using each tool's official installer: CodeGraph via its install script or `npm i -g @colbymchenry/codegraph`; Graphify via `uv tool install "graphifyy[mcp]"` (or `pipx`). It never runs `codegraph init` or builds a graph: indexing stays the user's per-project decision.
- If CodeGraph's own `codegraph install` already registered a server (`~/.claude.json`), setup doesn't enable a second one; doctor flags duplicates.
- Dart/Flutter repos rely on CodeGraph and Graphify for code intelligence.

### 6.7 setup, doctor, undo

`/workbench:setup` walks these steps; each shows exactly what it will write and asks yes/no. The first yes creates `~/.claude/workbench/`.
1. Detect languages in the current folder; suggest the matching **official** LSP plugins (`claude plugin install <x>-lsp@claude-plugins-official`) whose binaries are on PATH; name the binary for those that aren't.
2. Status-line shim + `statusLine` setting (§6.3). If a `statusLine` already exists, show it and ask before replacing.
3. Permission deny rules in `~/.claude/settings.json`: `Read(**/.env)`, `Read(**/*.pem)`, `Edit(**/.env)`, and destructive git (`git reset --hard`, `git clean -f`, `git checkout -- .`, `git push --force`).
4. Routing overrides (the `userConfig` prompt).
5. workbench-intel binaries and enable.
6. Project shared memory scaffold (inside a repo, only if asked).

Every write is recorded in `~/.claude/workbench/ledger.json` (file, key, previous value) — outside any plugin's data folder, so it survives an uninstall. Setup is idempotent.

`/workbench:undo` restores exactly what the ledger recorded, then removes `~/.claude/workbench/`. The README says to run it before uninstalling. Uninstalling without it leaves only inert, visible settings (deny rules, `statusLine` pointing at a shim that prints nothing, `pluginConfigs`); doctor in a later install, or the README's manual steps, clears them. No automatic revert on unload, because disabling and uninstalling can't be told apart there.

`/workbench:doctor` reports without changing anything: recurring always-on context size (CLAUDE.md files, rules, SessionStart output, output style), MCP server count and duplicates, duplicate plugin copies (e.g. karpathy from two marketplaces), LSP plugins whose binary is missing, mod status (loaded, blocked by org, unsupported surface), engines mismatch, stale docs cache, leftover ledger entries. It suggests fixes; it never applies them.

### 6.8 Compatibility

| Surface | Session HQ | Fallback |
|---|---|---|
| Terminal CLI (incl. IDE terminals, JetBrains) | pane, band, agent rows | status line if mods are blocked |
| Desktop Code tab, local session | pane, band, one-line agent rows | — |
| VS Code extension 2.1.299+ | pane (docks ≥ 800 px, else inline), band, agent rows in Focus view (2.1.326+) | — |
| Desktop WSL / SSH session, native Windows | none (plugins don't load) | documented only |
| Managed org blocking user mods | none | status line + classic hooks |
| `claude -p` / SDK | hooks run, nothing drawn | — |

### 6.9 Testing and release

- `claude plugin validate` on every plugin in CI; `claude plugin test` for each mod, UI tests looped over `['terminal','desktop']`; tests for the routing hook's stand-down conditions; shell tests for `statusline.sh` (incl. missing target), `workbench-docs`, and a setup → undo round-trip on a temp `HOME`.
- Versions per plugin, git tags `<plugin>--v<semver>`; the README says third-party marketplaces need `autoUpdate` on to update automatically.
- Secret and privacy scan before each push; MIT licence.

## 7. Decided by the owner

- Approach B; Session HQ direction C1 + docked pane + C4; official tools first, including official LSP plugins only and none for Dart (Dart uses CodeGraph and Graphify); no predefined agents folder; work happens in a new public repo.

## 8. Builder-proposed calls (owner may override)

- Names: repo `claude-code-workbench`, marketplace `workbench`, core plugin `workbench`, bundle `workbench-suite`.
- Each plugin self-contained; one shared folder `~/.claude/workbench/` created only by setup.
- Handoff: free rolling note every turn, Haiku summary only on compaction, manual `/handoff`; note budget separate from the 1,500-char recurring budget.
- Routing hook touches built-in agent types only and stands down for any explicit model or env override.
- Karpathy re-listed in this marketplace; doctor flags the duplicate for existing users.
- Uninstall: undo-first, with a self-silencing shim instead of automatic revert.

## 9. Left to the builder

- Exact copy of the guidance and skills, within the budgets above.
- Whether per-agent effort defaults can be applied safely at `turn.step` (it exposes `agentId` and a rewritable `effort`) without hurting the prompt cache; if yes, add it behind a `userConfig` switch, default off.
- Pane layout details per surface within the mockups; key bindings; colours from the surface theme.
- The secrets-scrub patterns for handoff notes.
- Whether `session.compact` has a time budget that fits one Haiku call; if not, drop the compaction summary and keep the rolling note.
- Lowering `engines` after testing on older builds.
