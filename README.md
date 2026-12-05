# workbench

A public Claude Code plugin marketplace. It gives Claude Code a small, cheap-by-default working environment: subagents that land on the right model, a live panel of tasks and agents, handoff notes between sessions, and an opt-in CodeGraph and Graphify setup. Everything uses the official Claude Code mechanisms (plugins, skills, hooks, permission rules, the status line) and writes nothing outside the plugins without asking first.

Marketplace name: `workbench`. One bundle and four plugins:

| Plugin | What it is | Docs |
|---|---|---|
| `workbench-suite` | The bundle. Installs the three plugins below and `superpowers`. `/workbench:setup` then offers the Karpathy guideline skills. | this page |
| `workbench` | The core: short always-on guidance, the `delegate` skill, model routing for built-in subagents, `setup`, `doctor` and `undo`. | [plugins/workbench](plugins/workbench/README.md) |
| `workbench-hq` | The Session HQ: a band above the prompt, a pane of phases and agents, richer agent rows, and a status-line fallback. | [plugins/workbench-hq](plugins/workbench-hq/README.md) |
| `workbench-memory` | Handoff notes: where the last session stopped, injected at the next start. | [plugins/workbench-memory](plugins/workbench-memory/README.md) |
| `workbench-intel` | CodeGraph and Graphify MCP servers. Not in the bundle, because it needs binaries. | [plugins/workbench-intel](plugins/workbench-intel/README.md) |

## Install

**Terminal** (also the terminal inside JetBrains IDEs and any IDE):

```
/plugin marketplace add AbdoTaha15/claude-code-workbench
/plugin install workbench-suite@workbench
```

The same thing from a shell: `claude plugin marketplace add AbdoTaha15/claude-code-workbench`, then `claude plugin install workbench-suite@workbench`.

**Claude Desktop (Code tab, local session):** click + next to the prompt box, open Plugins (Add plugins, or Browse plugins), add the marketplace `AbdoTaha15/claude-code-workbench`, and install `workbench-suite`. The same two terminal commands also work in a shell.

**VS Code extension:** type `/plugins` in the prompt box, add the marketplace `AbdoTaha15/claude-code-workbench` in the Marketplaces tab, then install `workbench-suite` from the Plugins tab.

**JetBrains:** open the IDE's terminal and use the terminal lines above.

The bundle depends on `superpowers@claude-plugins-official`. Claude Code adds the `claude-plugins-official` marketplace the first time you start an interactive terminal session, unless a managed policy or the environment variable `CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL` blocks it. If it is not registered (for example on a machine or script that never ran an interactive session), the bundle installs its other parts but shows as `failed to load` with `Dependency "superpowers@claude-plugins-official" is not installed`. Add the marketplace once, with `/plugin marketplace add anthropics/claude-plugins-official` or from a shell with `claude plugin marketplace add anthropics/claude-plugins-official`, then install the bundle again.

## Set up a new machine

One command sets up Claude Code, Node.js and the workbench on a new computer. It installs or updates Claude Code, sets up Node 20 or later through a version manager (fnm by default, nvm if you ask), signs you in, and then applies a profile: a JSON file that lists marketplaces, plugins, MCP servers, skills, settings and workbench steps. Everything is user-wide. The script shows a plan first and asks before it changes anything.

**Linux, WSL and macOS** (needs `curl` and `git`; on macOS `git` comes with the Xcode command line tools):

```
curl -fsSL https://raw.githubusercontent.com/AbdoTaha15/claude-code-workbench/main/bootstrap/bootstrap.sh \
  | bash -s -- [--profile <git-url[#ref]|folder|file.json>] [--node-manager fnm|nvm] [--yes] [--dry-run] \
               [--console] [--ref <git ref>]
```

**Windows** (PowerShell 5.1 or 7; it installs Git for Windows with `winget` if Git is missing):

```
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/AbdoTaha15/claude-code-workbench/main/bootstrap/bootstrap.ps1))) `
  [-Profile <git-url[#ref]|folder|file.json>] [-NodeManager fnm|nvm] [-Yes] [-DryRun] [-Console] [-Ref <git ref>]
```

Leave out the brackets and what is inside them to get the defaults. Try `--dry-run` (`-DryRun` on Windows) first: it changes nothing and prints the plan.

| Option | Meaning |
|---|---|
| `--profile` / `-Profile` | The profile to apply: a git URL (HTTPS only, optionally `#ref`), a folder that holds `profile.json`, or a `.json` file. Without it the [default profile](plugins/workbench/profiles/default.json) is used: the workbench and official marketplaces, `workbench-suite`, and the workbench steps `karpathy`, `statusline` and `deny-rules`. |
| `--node-manager` / `-NodeManager` | The manager to install if none is found: `fnm` (default) or `nvm`. An installed fnm is used first, then an installed nvm. |
| `--yes` / `-Yes` | Do not ask. Without it the script asks before installing a Node version and before applying the plan. |
| `--dry-run` / `-DryRun` | Change nothing and show the plan. |
| `--console` / `-Console` | Sign in for API billing (`claude auth login --console`). |
| `--ref` / `-Ref` | The git ref of this repository to fetch (default `main`). |

Exit codes: 0 done, 1 a step failed, 2 usage error, 3 a terminal is needed (run again with `--yes` or in a terminal).

What it writes outside Claude Code: on Windows with fnm it adds fnm's line to the PowerShell `profile.ps1` (Windows PowerShell and PowerShell 7) unless the execution policy blocks profiles, and it appends to the user PATH only, never the machine PATH. On Linux and WSL, and on macOS without Homebrew, it installs fnm into `~/.local/share/fnm` (on macOS with Homebrew, `brew install fnm`; or nvm into `~/.nvm`) and, for fnm, appends a line to `~/.zshrc` (zsh), `~/.bashrc` (bash on Linux and WSL) or `~/.bash_profile` (bash on macOS), unless that file already mentions fnm; with any other shell it prints the line to add by hand. nvm's own installer adds its lines to your shell startup file. Those changes, Node installs and version updates are not undone by `undo`.

**Profile format, secrets and undo.** The profile is one JSON file. Secrets are written as `${NAME}` and read from the environment; the value is never printed or stored in a ledger. An MCP server is stored with the `${NAME}` placeholder, so the variable must be set wherever Claude Code starts, not only when the profile is applied. The full format is in the [workbench README](plugins/workbench/README.md#profiles). To undo what a run added, see [Undo](plugins/workbench/README.md#undo-a-profile) there.

## First run

Run `/workbench:setup`. It walks through a few optional steps (official language-server plugins for your languages, the status-line fallback, permission deny rules, model routing, CodeGraph and Graphify, per-area project memory). Each step shows exactly what it will write and asks yes or no. Every write is recorded in `~/.claude/workbench/ledger.json`.

Then try:

- `/workbench-hq` opens the HQ pane (phases, agents, spend). Ask Claude to create tasks with a `metadata.phase` and the band above the prompt fills in.
- `/workbench:doctor` is a read-only health check: context size, MCP servers and duplicates, missing binaries, stale docs cache.
- `/workbench:delegate` is the skill Claude loads before starting a subagent; it checks the current sub-agent and model docs and greps the parts it needs.
- `/workbench-memory:handoff` writes a handoff note on demand.

## Removing it

**Run `/workbench:undo` before uninstalling.** It shows what setup recorded, asks, and then restores `settings.json` and any files setup created, and removes `~/.claude/workbench/`. Uninstalling without it leaves only inert, visible leftovers: the deny rules in `~/.claude/settings.json`, a `statusLine` entry that points at the shim in `~/.claude/workbench/` (which prints nothing once the status-line plugin is gone), the `~/.claude/workbench/` folder itself, and any files setup scaffolded in a repository. Once the core plugin is uninstalled, neither `/workbench:undo` nor `/workbench:doctor` exists any more, and `doctor` only reports in any case. Either reinstall `workbench` and run `/workbench:undo`, or remove the leftovers by hand: delete the `statusLine` key and the deny rules you do not want from `~/.claude/settings.json`, and delete `~/.claude/workbench/`.

**Dropping one part.** Claude Code does not let you disable a plugin while another enabled plugin depends on it, and the bundle depends on all its parts. To keep, say, `workbench` and `workbench-memory` but not `workbench-hq`: remove the bundle first (`claude plugin uninstall workbench-suite@workbench`), then `claude plugin uninstall workbench-hq@workbench`. The parts the bundle installed for you stay until you run `claude plugin prune`, which removes auto-installed dependencies nothing needs any more; to keep a part through a prune, install it directly (`claude plugin install workbench-memory@workbench`). To remove everything instead, run `claude plugin uninstall workbench-suite@workbench` and then `claude plugin prune`; be aware that prune also removes `superpowers` (it was installed as a dependency), even if you want it. Each plugin is self-contained: none reads another's data.

## Compatibility

| Surface | Session HQ | Fallback |
|---|---|---|
| Terminal CLI (incl. IDE terminals, JetBrains) | pane, band, agent rows | status line if mods are blocked |
| Desktop Code tab, local session | pane, band, one-line agent rows | none |
| VS Code extension 2.1.299+ | pane (docks at 800 px or wider, else inline), band, agent rows in Focus view (2.1.326+) | none |
| Native Windows (terminal, Desktop Code tab, VS Code) | as on the rows above | needs Node 20+ on PATH; Git Bash for the status line and the `bin/` scripts (see [Native Windows](docs/compatibility.md#native-windows)) |
| Desktop WSL session; Desktop SSH session for plugins installed only on your computer | none (plugins don't load) | documented only |
| Managed org blocking user mods | none | status line + classic hooks |
| `claude -p` / SDK | hooks run, nothing drawn | none |

More detail, including what each plugin needs, is in [docs/compatibility.md](docs/compatibility.md).

## Requirements

- Claude Code 2.1.334 or later (every plugin declares `engines: claude-code >=2.1.334`).
- Node.js 20 or later on your PATH for the script-based features: the always-on guidance hook, `workbench-docs`, `setup`, `undo`, `doctor`, handoff injection, and the HQ status-line fallback. A script that runs but cannot do its job prints nothing on stdout and exits 0. If Node is missing, only the status-line shim (a plain `sh` script) stays silent; the hooks that call `node` fail to launch, which Claude Code reports as a non-blocking hook error and the session carries on. The mods (pane, band, routing) run inside Claude Code and need no Node.
- `git` for the memory scaffold and branch names in handoff notes.
- `codegraph` and `graphify-mcp` on PATH for `workbench-intel` (setup offers the install commands). If CodeGraph's own installer already registered its server, Claude Code uses that entry and ignores the plugin's identical one, so you still get one `codegraph` connection.

## Updates

Plugins from a third-party marketplace do not update automatically unless auto-update is on for that marketplace. Turn it on in `/plugin` (Marketplaces tab, choose `workbench`, enable auto-update), or update by hand: Marketplaces tab, choose `workbench`, Update marketplace (or `claude plugin update <plugin>@workbench` per plugin). Each plugin is versioned on its own (`<plugin>--v<semver>` tags); see the [CHANGELOG](CHANGELOG.md).

## What the HQ looks like

The band is one row above the prompt, hidden when nothing is running or planned:

```
Phase 2/3 Build ▓▓▓░░ 6/13 · now: Writing parser tests · ● 2 running ✓ 1 · $5.02 · 5h 34%
```

The pane has an Agents view (session cost and limit tiles, a main-session row, one row per subagent with status, model, effort, what it is doing, a token sparkline and cost, and a spend-by-model line) and a Phases view (tasks grouped by `metadata.phase`, each phase with done/total and a state). On a terminal, `1` shows Agents, `2` Phases and `3` both. On a 80-column terminal or a narrow VS Code pane, rows truncate with an ellipsis instead of wrapping.

## Privacy and trust

- No telemetry and no server. The only network request the plugins make is `workbench-docs`, which fetches `https://code.claude.com/docs/en/<page>.md` and caches it for 24 hours in the core plugin's own data folder. The one model call is the optional Haiku summary that `workbench-memory` writes when a conversation is compacted; the rest of the plugins make none.
- The core's routing hook and the HQ and memory plugins are mods: code that runs with your permissions inside Claude Code. `claude plugin validate plugins/<name>` lists what each one does before you install it. Install mods only from sources you trust.
- Handoff notes are scrubbed for common secret patterns and stored in the plugin's own data folder, never in your project.

## Development

```
npm ci
npm test              # Node tests
npm run typecheck     # runs only with the Claude Code mod types (CLAUDE_CODE_DTS=/path/to/claude-code.d.ts); otherwise prints "skipped"
npm run validate      # claude plugin validate on the marketplace and every plugin
node scripts/privacy-scan.mjs
claude plugin test plugins/<workbench|workbench-hq|workbench-memory>   # mod tests
```

`npm test` uses a glob and needs Node 21 or later; the plugins themselves run on Node 20.

## Licence

MIT. See [LICENSE](LICENSE).
