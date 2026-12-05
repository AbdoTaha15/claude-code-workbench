# workbench (core)

The core plugin of the [workbench marketplace](../../README.md). It keeps Claude Code's always-on context small and gives you seven things: a short guidance paragraph, the `delegate` skill, model routing for built-in subagents, three housekeeping skills, `setup`, `undo` and `doctor`, and `profile`, which exports a machine's setup as a profile and shows what a profile would change.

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
| `/workbench:profile` | Exports this machine's user-wide setup as a profile file (`export`), or shows what a profile would change here (`diff`). It never applies a profile. |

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

These are on PATH while the plugin is enabled (`bin/`): `workbench-docs [--cache-dir <dir>] [--grep <regex>] <page...>`, `workbench-setup <step> [--apply]`, `workbench-undo [--apply]`, `workbench-doctor [--text] [--cache-dir <dir>]`, `workbench-profile <plan|apply|undo|export>` (see [Profiles](#profiles)). `workbench-docs` caches pages only in the folder given with `--cache-dir` (the skills pass the plugin's data folder) or in `$CLAUDE_PLUGIN_DATA/docs`; with neither it fetches and caches nothing. Every script honours `WORKBENCH_HOME` (default: your home folder), prints nothing on stdout when it cannot do its job, and exits 0, except `workbench-profile`, whose exit codes are listed under [Undo a profile](#undo-a-profile).

## Profiles

A profile is one JSON file that describes a user-wide Claude Code setup. The [bootstrap command](../../README.md#set-up-a-new-machine) applies one on a new machine; `workbench-profile` is the program behind it. Every key except `version` is optional, and an unknown key is an error, which catches typos.

```json
{
  "version": 1,
  "node": { "version": "lts" },
  "marketplaces": ["https://github.com/AbdoTaha15/claude-code-workbench.git"],
  "plugins": ["workbench-suite@workbench"],
  "mcpServers": {
    "github": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" } }
  },
  "connectors": [],
  "skills": ["skills/my-skill"],
  "settings": { "model": "opus" },
  "workbench": ["karpathy", "statusline", "deny-rules"],
  "os": { "windows": { "settings": { "model": "sonnet" } } }
}
```

| Key | Meaning |
|---|---|
| `node.version` | `lts` (default) or a major version of 20 or more. |
| `marketplaces` | Marketplace sources, added user-wide. HTTPS URLs only. |
| `plugins` | `name@marketplace` ids, installed user-wide. |
| `mcpServers` | User-scope MCP servers, in the shape Claude Code uses. `${NAME}` in `env` or `headers` is read from the environment. |
| `connectors` | claude.ai connectors, listed as a reminder only. The program never adds one: each shows in the plan as `skip`. Add it yourself in claude.ai Settings → Connectors, then sign in with `/mcp`. |
| `skills` | Folders inside the profile repo, each copied to `~/.claude/skills/<folder name>/`. |
| `settings` | Keys merged into `~/.claude/settings.json`. Objects merge key by key, arrays get missing values added, any other value is set. |
| `workbench` | User-wide setup steps to run: `karpathy`, `statusline`, `deny-rules`, `intel`. `lsp` and `memory-scaffold` are per project and are refused. |
| `os` | Optional sections for `linux` (WSL counts as linux), `macos` and `windows`. The section for the current system is merged over the rest. |

**The default profile.** With no profile given, the bootstrap uses [`profiles/default.json`](profiles/default.json): the workbench marketplace, the official marketplace (as an HTTPS URL, because `workbench-suite` depends on `superpowers@claude-plugins-official`), `workbench-suite@workbench`, and the steps `karpathy`, `statusline` and `deny-rules`. `intel` is left out because it installs outside tools, so ask for it in your own profile.

**Plan first.** `workbench-profile plan --profile <file|folder>` reads the profile and the machine and prints what would change. Each item is `present`, `add`, `update` or `skip` with a reason. An `update` that replaces one of your settings or skill files lists the old and new value, so nothing is replaced unseen. Each run also updates Claude Code, the profile's marketplaces and its plugins; these are listed as update checks, not counted as changes and not undone. A second run right after a first one plans no changes.

**Secrets.** Write a secret as `${NAME}`. If that variable is not set, the MCP server is skipped and the plan names the variable. The server is stored in `~/.claude.json` with the `${NAME}` placeholder, not the value: Claude Code reads the variable each time it starts, so it must be set wherever Claude Code starts (your shell profile, or the Windows user environment), not only when you apply the profile. Secret values are never printed, logged, written to a profile or recorded in a ledger. The JSON for `claude mcp add-json` is passed on stdin, so it is not in the process list either.

**Export.** `/workbench:profile export [file]` (or `workbench-profile export --out <file>`) writes this machine's user-wide setup as a profile. It drops settings and MCP servers that hold a path from this machine and says so, turns MCP `env` and header values into `${NAME}` placeholders, cuts credentials and query strings from MCP server URLs and credentials from marketplace URLs (with a note for each), drops an MCP server whose `args` look like they hold a secret (a value after an option such as `--api-key`, `--token`, `--secret` or `--password`, a `NAME=value` with such a name, or a value starting with `Bearer `), and never exports `env`, `apiKeyHelper`, `hooks`, `statusLine` or `permissions.allow`. Anything else in an MCP server's `command`, `args` and `url` is copied as it is: those checks catch the usual forms, not every secret. Settings a profile applied are exported again; settings a workbench step wrote are not. Skill folders are listed, not copied: copy them into your profile repo yourself. Read the file, the MCP servers above all, before you commit or share it.

**Diff.** `/workbench:profile diff [source]` explains what a profile would change here. With no source it uses the default profile. Run this way, without the bootstrap's flags, the Node item says "not checked here".

**`--json`.** `plan --json` and `apply --dry-run --json` print the plan as JSON. `apply --json` needs `--yes`, because the plan is not printed before the question.

**Applying** is done from a terminal with the bootstrap command, not inside a session.

## Undo a profile

Run this from a terminal, not inside a session. After a bootstrap run, the program is in the folder the bootstrap fetched:

```
node ~/.claude/workbench/bootstrap/workbench/plugins/workbench/bin/workbench-profile undo --dry-run
node ~/.claude/workbench/bootstrap/workbench/plugins/workbench/bin/workbench-profile undo
```

On Windows PowerShell, use `node "$env:USERPROFILE\.claude\workbench\bootstrap\workbench\plugins\workbench\bin\workbench-profile" undo`.

The first line only shows the plan. Undo then runs the inverse of each Claude Code command the run made (newest first) and reverts the file and settings changes it recorded, including those of the workbench steps it ran (they are marked `"origin": "profile"` in the setup ledger), and removes skill folders it created once they are empty. Changes `/workbench:setup` made itself are left alone, even for the same step. CLI changes are in `~/.claude/workbench/profile-ledger.json`; file and settings changes are in `~/.claude/workbench/ledger.json`. Only what the run itself added is recorded: anything that was there before is never removed. These are not undone, and both the apply and the undo report say so: Claude Code and plugin version updates, Node installs, PATH entries, shell lines, global tools, plugins installed as dependencies of a profile plugin (for example the plugins `workbench-suite` pulls in), and an MCP server the profile replaced (the old config is not kept). Exit codes are 0 done or nothing to do, 1 some items failed or were skipped, 2 usage or profile error, 3 a terminal is needed (use `--yes`).

## Tests

`node --test plugins/workbench/test/*.test.mjs` for the scripts; `claude plugin test plugins/workbench` for the routing mod.
