# Compatibility

What works where, and what each part needs. The summary table is also in the [README](../README.md#compatibility).

## Session HQ by surface

| Surface | Session HQ | Fallback |
|---|---|---|
| Terminal CLI (incl. IDE terminals, JetBrains) | pane, band, agent rows | status line if mods are blocked |
| Desktop Code tab, local session | pane, band, one-line agent rows | none |
| VS Code extension 2.1.299+ | pane (docks at 800 px or wider, else inline), band, agent rows in Focus view (2.1.326+) | none |
| Native Windows (terminal, Desktop Code tab, VS Code) | as on the rows above | needs Node 20+ on PATH; Git Bash for the status line and the `bin/` scripts (see [Native Windows](#native-windows)) |
| Desktop WSL session; Desktop SSH session for plugins installed only on your computer | none (plugins don't load) | documented only |
| Managed org blocking user mods | none | status line + classic hooks |
| `claude -p` / SDK | hooks run, nothing drawn | none |

"Mods" are the hook modules `workbench-hq`, `workbench-memory` and `workbench` (routing) ship. The mod API is early access and changes between Claude Code releases; the plugins declare `engines: claude-code >=2.1.334`, the build they were tested on. Team and Enterprise organisations may block user mods.

## By plugin

| Plugin | Needs | Without mods |
|---|---|---|
| `workbench` | Node.js 20 or later for its scripts | Guidance, `delegate`, `setup`, `undo`, `doctor` are classic hooks and skills and work; the routing hook (a mod) does not, so subagents keep whatever model they would have had. `delegate` still tells Claude to pass `model` on every call. |
| `workbench-hq` | Node.js 20 or later for the fallback | Band, pane and agent rows are not drawn. The classic hooks keep tracking, and `/workbench:setup` can install the status line. |
| `workbench-memory` | Node.js 20 or later for the reader | The rolling note and the compaction summary are written by the mod, so they stop. `/workbench-memory:handoff` and the SessionStart reader still work. |
| `workbench-intel` | `codegraph`, `graphify-mcp` on PATH | Not affected: MCP servers do not depend on mods. |

## Native Windows

Plugins and mods load on native Windows in `claude` in a terminal, the Desktop app's Code tab (local sessions) and the VS Code extension, the same as on macOS and Linux ([Where mods run](https://code.claude.com/docs/en/plugins/mods/overview.md#where-mods-run)). The mods (band, pane, agent rows, routing) run inside Claude Code and need nothing else. The script-based parts have these needs:

- **Hooks need Node.js 20 or later on PATH.** Every classic hook is in exec form, `node <script>` (`command: "node"` with the script in `args`), so it does not go through a shell; `node` must resolve from Claude Code's PATH.
- **The status-line fallback needs Git Bash.** `plugins/workbench-hq/assets/statusline.sh`, which `/workbench:setup` copies to `~/.claude/workbench/statusline.sh` and sets as your `statusLine`, is a POSIX `sh` script. Install [Git for Windows](https://git-scm.com/downloads/win); if Claude Code cannot find Git Bash, set `CLAUDE_CODE_GIT_BASH_PATH` in the `env` block of `settings.json` ([native Windows setup](https://code.claude.com/docs/en/setup.md#install-on-native-windows)). The status line is only a fallback for when mods are blocked, so most Windows users never need it.
- **The `bin/` scripts need the Bash tool.** `workbench-docs`, `workbench-setup`, `workbench-doctor`, `workbench-undo` and `workbench-handoff` start with a `#!/usr/bin/env node` shebang and have no file extension. Git Bash honours the shebang, so they run from Claude Code's Bash tool. They do not run from its PowerShell tool, which is what Claude Code uses when Git for Windows is not installed. Without Git Bash, `/workbench:setup`, `/workbench:doctor`, `/workbench:undo`, `/workbench:delegate`'s doc fetching and `/workbench-memory:handoff` do not work; the guidance hook, the handoff reader and the mods still do. When both tools are available, Claude has to choose Bash for these commands.
- **Not tested on Windows yet.** The automated tests run on Linux, and the checks above come from reading the code and the Claude Code docs. Paths the scripts build with `os.homedir()` and `path.join` should resolve on Windows; the [live-session checklist](e2e-checklist.md#native-windows) has the check to run.

## Machine bootstrap by system

The one-command starter for a new machine ([README](../README.md#set-up-a-new-machine)). It is separate from the plugins: it runs in a terminal, before any session.

| System | Starter | Needs | Tested |
|---|---|---|---|
| Linux | `bootstrap/bootstrap.sh` | `curl` and `git`; `unzip` too when it has to install fnm | Not tested on a real machine yet. Only run in a sandbox with fake tools. |
| WSL | `bootstrap/bootstrap.sh`, run inside the distro | The same as Linux. A Desktop WSL session still does not load plugins (see Notes). | Not tested on a real machine yet. Only run in a sandbox with fake tools. |
| macOS | `bootstrap/bootstrap.sh` | `git` (it starts `xcode-select --install` if missing); Homebrew is optional for fnm | Not tested on a real machine yet. Only run in a sandbox with fake tools; not yet run under the system bash 3.2 or `shellcheck`. |
| Windows | `bootstrap/bootstrap.ps1` in PowerShell 5.1 or 7 | `winget` to install Git for Windows when it is missing; fnm through `winget`; with `-NodeManager nvm` it installs nvm-windows through `winget` too | Not tested on a real machine yet. Only run in a sandbox with fake tools; the first real `-DryRun` is still to do. See the [checklist](e2e-checklist.md#native-windows-bootstrap). |

On Windows the script adds fnm's line to the PowerShell `profile.ps1` unless the execution policy blocks profiles, and appends to the user PATH only. With nvm-windows, `nvm use` may need an elevated window.

## Notes

- **Where plugins don't load.** The Desktop app's WSL sessions do not load plugins at all ([Desktop in WSL](https://code.claude.com/docs/en/desktop-wsl.md)). In a Desktop SSH session, a plugin installed only on your computer does not run, because Desktop does not copy its hooks to the remote machine ([Where mods run](https://code.claude.com/docs/en/plugins/mods/overview.md#where-mods-run)). Nothing is worked around. Plugins do load on native Windows; see below.
- **Cowork and claude.ai.** Plugins that ship `bin/` scripts (`workbench`, `workbench-memory`) are not available there, and the HQ's pane, band and status line need the CLI, Desktop or VS Code surfaces. Use the CLI, Desktop Code tab or VS Code.
- **Node.js.** Every script is ESM, has no dependencies and targets Node 20 or later. A script that runs but cannot do its job prints nothing on stdout and exits 0. If Node is missing, only the status-line shim (a plain `sh` script) stays silent; the hooks that call `node` fail to launch, which Claude Code reports as a non-blocking hook error, so the session is not blocked. `npm test` in this repository uses a glob that needs Node 21 or later.
- **Third-party marketplace updates.** Updates are not automatic unless auto-update is on for the `workbench` marketplace (`/plugin`, Marketplaces tab).
- **Official marketplace.** The bundle depends on `superpowers@claude-plugins-official`. Claude Code registers `claude-plugins-official` the first time you start an interactive terminal session, unless a managed policy or `CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL` blocks it. If it is not registered, the bundle installs its other parts but shows as `failed to load` (dependency `superpowers@claude-plugins-official` not installed) until you run `/plugin marketplace add anthropics/claude-plugins-official` or, from a shell, `claude plugin marketplace add anthropics/claude-plugins-official`.
- **Karpathy skills.** Since 0.2.0 the bundle no longer installs `andrej-karpathy-skills`, and this marketplace no longer lists it. `/workbench:setup` (step `karpathy`) installs it from its author's marketplace only when no copy is installed, so an existing install is kept as it is. If a 0.1.0 copy (`@workbench`) sits next to the author's, `/workbench:doctor` gives the command to remove the `@workbench` one.
