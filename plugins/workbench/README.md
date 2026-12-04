# workbench (core)

The core plugin of the [workbench marketplace](../../README.md). It keeps Claude Code's always-on context small and gives you six things: a short guidance paragraph, the `delegate` skill, model routing for built-in subagents, and three housekeeping skills, `setup`, `undo` and `doctor`.

Install: `/plugin install workbench@workbench` (the bundle `workbench-suite` includes it). It works on its own and needs Claude Code 2.1.334 or later and Node.js 20 or later for its scripts.

## What it adds

**Always-on guidance.** A SessionStart hook (matcher `startup|resume|clear|compact`) prints about 1,000 characters, never more than 1,500: brief subagents as if they knew nothing, pass `model` and `effort` when starting a built-in subagent (leave `model` off for plugin and custom agents unless you ask), pick the cheapest model that can do the job, and set `metadata.phase` when creating tasks (so the HQ panel can group them). Nothing else is injected.

**Skills**

| Skill | What it does |
|---|---|
| `/workbench:delegate` | Claude loads it before starting a subagent. It runs `workbench-docs --cache-dir "${CLAUDE_PLUGIN_DATA}/docs" sub-agents model-config`, which fetches the current docs from `https://code.claude.com/docs/en/<page>.md`, caches them for 24 hours in the plugin's data folder and prints a status line, the cached file's path and the page headings (never the whole page; at most 8,000 characters). Claude then greps for the parameter it needs (`--grep <regex>`, matching lines with 2 lines of context) or reads the cached file. Offline it falls back to the cached copy (marked STALE) or an "unavailable" line. Then it gives the routing table and the rules for a self-contained brief. |
| `/workbench:setup` | Optional, consented setup steps, each shown first and recorded in a ledger (see below). |
| `/workbench:undo` | Restores exactly what setup recorded. |
| `/workbench:doctor` | A read-only health check that never applies a fix. |

**Routing hook.** A small mod with one `agent.spawn` hook sets only the model, and only when the agent type is a built-in (`Explore`, `general-purpose`, `Plan`), the call gave no `model`, it is not a fork, teammate, workflow agent or resumed agent, and neither `CLAUDE_CODE_SUBAGENT_MODEL` nor `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is set. Plugin and custom agents are never touched. Effort is never set automatically.

| Agent type / work | Default model | Effort (skill guidance) |
|---|---|---|
| `Explore`; search, read, summarise, collect | haiku | low to medium |
| `general-purpose`; implementation, tests, docs | sonnet | medium to high |
| `Plan`; hard debugging, multi-file refactors, design or security review | opus | high |
| lead session | untouched | untouched |

## Settings

Change them in `/plugin`, then `workbench`, then configure (the gear in the VS Code extension):

| Key | Default | Meaning |
|---|---|---|
| `routing_enabled` | on | Turns the routing hook off when false. |
| `model_explore` | `haiku` | Model for Explore subagents. |
| `model_general` | `sonnet` | Model for general-purpose subagents. |
| `model_plan` | `opus` | Model for Plan subagents. |

The plugin declares one network host, `code.claude.com`, for `workbench-docs`.

## `/workbench:setup`

Every step shows what it will write and asks yes or no. The first yes creates `~/.claude/workbench/`. Setup is idempotent.

1. `lsp`: detects languages in the current folder and suggests the matching official language-server plugin from `claude-plugins-official` (`claude plugin install <x>-lsp@claude-plugins-official`) when its binary is on PATH; otherwise it names the binary to install. No custom language-server entries and none for Dart: Dart code intelligence comes from CodeGraph and Graphify.
2. `karpathy`: installs the Karpathy coding-guidelines skills (`andrej-karpathy-skills`) from their author's marketplace, `karpathy-skills`. If any copy is already installed it does nothing. Otherwise it adds that marketplace by its `https://` address (so no GitHub SSH key is needed) and installs from it. A copy left from workbench 0.1.0 (`andrej-karpathy-skills@workbench`) is replaced by the author's.
3. `statusline`: copies the status-line shim to `~/.claude/workbench/statusline.sh` and sets `statusLine` in `~/.claude/settings.json`. If a `statusLine` already exists it is shown and replaced only if you say so. Needs `workbench-hq`, which it finds in Claude Code's list of installed plugins (`--hq-root <dir>` overrides). The line appears from the next session.
4. `deny-rules`: appends permission deny rules to `~/.claude/settings.json`: `Read(**/.env)`, `Read(**/*.pem)`, `Edit(**/.env)`, `git reset --hard`, `git clean` with `-f` in any flag group, `git checkout -- .`, and `git push` with `--force` or `-f` before or after the remote. Bash rules match the command as written, so the same command written another way (`git -C . push --force`, or wrapped in `sh -c`) is not caught: they are a safety net, not a sandbox. Existing rules are kept.
5. Routing overrides: shows the current models and points at the plugin's configure screen. Setup does not edit these itself.
6. `intel`: prints the install commands for CodeGraph and Graphify and for `workbench-intel`; it runs a command only after you agree and never runs `codegraph init` or builds a graph. Binary installs are listed only for binaries not already on PATH. If CodeGraph's own installer already registered a server, setup notes it: Claude Code uses that entry and ignores the identical `codegraph` server in `workbench-intel`, so there is one connection and nothing to remove (see the workbench-intel README).
7. `memory-scaffold` (only when you ask, inside a git repo, with `--areas a,b`): creates `.claude/memory/<area>/MEMORY.md` and a path-scoped `.claude/rules/memory-<area>.md` reminder per area. Existing files are never overwritten.

Every write goes into `~/.claude/workbench/ledger.json` (file, key, previous value, and a checksum for files it created). That folder sits outside any plugin's data folder, so it survives an uninstall.

## `/workbench:undo`

Shows the recorded changes newest first, asks, and with your yes restores the settings keys and deletes the files setup created, then removes `~/.claude/workbench/`. A file you edited after setup, or a setting such as `statusLine` you changed after setup, is left alone and reported as skipped. `settings.json` comes back semantically identical to how it was before setup. Run it before uninstalling the plugins; uninstalling without it leaves only inert, visible leftovers.

## `/workbench:doctor`

Runs `workbench-doctor --text` and explains every warning. Checks: recurring always-on context size (CLAUDE.md files and unscoped rules, warns above 8,000 characters), enabled MCP server count (warns above 4) and duplicates, the same plugin installed from two marketplaces (for example the Karpathy skills from two sources, with the one-line uninstall of the extra copy; for the workbench plugins it keeps this marketplace's copy, for anything else it removes this marketplace's copy), LSP plugins whose binary is missing, Node 20 or later, the Claude Code version against `engines`, the docs cache age, and leftover ledger entries. It changes nothing.

## Command line helpers

These are on PATH while the plugin is enabled (`bin/`): `workbench-docs [--cache-dir <dir>] [--grep <regex>] <page...>`, `workbench-setup <step> [--apply]`, `workbench-undo [--apply]`, `workbench-doctor [--text] [--cache-dir <dir>]`. `workbench-docs` caches pages only in the folder given with `--cache-dir` (the skills pass the plugin's data folder) or in `$CLAUDE_PLUGIN_DATA/docs`; with neither it fetches and caches nothing. Every script honours `WORKBENCH_HOME` (default: your home folder), prints nothing on stdout when it cannot do its job, and exits 0.

## Tests

`node --test plugins/workbench/test/*.test.mjs` for the scripts; `claude plugin test plugins/workbench` for the routing mod.
