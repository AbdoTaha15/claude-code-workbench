# Live-session checklist for workbench v0.1.0

The automated tests (`npm test`, `claude plugin test`, `claude plugin validate`) cover what can run without a model. Each line below is one check that needs a real, logged-in Claude Code session. Items marked *unverified* rely on behaviour the tests could not observe.

Setup for all checks: use a scratch folder that is a git repo. If you don't want to touch your real settings, launch with a throwaway config (`CLAUDE_CONFIG_DIR=$(mktemp -d)` plus `claude`, then log in), or test the plugins in a dev session with `claude --plugin-dir /path/to/claude-code-workbench/plugins/<name>` (repeat the flag per plugin).

## Install and load

- [ ] Fresh interactive first run: `/plugin marketplace add AbdoTaha15/claude-code-workbench`, then `/plugin install workbench-suite@workbench`. Check that `superpowers@claude-plugins-official` installs too. A non-interactive temp HOME did not have `claude-plugins-official` registered, so the bundle failed to load ("Dependency superpowers@claude-plugins-official is not installed"). Confirm the first interactive run adds that marketplace by itself; if it does not, the README's "add the official marketplace first" step is required, not optional.
- [ ] `/plugin` shows `workbench`, `workbench-hq`, `workbench-memory` and `superpowers` enabled and no load errors; the Errors tab is empty.
- [ ] Mods are loaded: start a session and check the plugin's entry in `/plugin` shows the workbench, workbench-hq and workbench-memory modules as loaded (not blocked, not unsupported). Doctor does not report mod status in 0.1 (see CHANGELOG, Known gaps).
- [ ] Existing Karpathy install: on a machine that already has `andrej-karpathy-skills@karpathy-skills`, install the bundle: no second copy appears. `/workbench:setup` step `karpathy` says it is already installed and asks nothing.
- [ ] No Karpathy install, no GitHub SSH key: `/workbench:setup` step `karpathy` adds the `karpathy-skills` marketplace by its https address and installs `andrej-karpathy-skills@karpathy-skills` without a `publickey` error.
- [ ] Upgrade from 0.1.0: with `andrej-karpathy-skills@workbench` installed, update the `workbench` marketplace. The `renames` entry removes it from your settings ("Removed from the workbench marketplace"), and step `karpathy` installs the author's copy.

## Guidance, routing, delegate (workbench)

- [ ] At session start the guidance text ("Workbench guidance (always on)") is in context: ask Claude "what does your workbench guidance say about subagents?" or run with `--debug` and look at the SessionStart hook output (about 970 characters).
- [ ] Routing: ask Claude to run an Explore subagent without naming a model; the agent row or pane should show `haiku`. Then ask for one with an explicit `model: sonnet`: it must stay `sonnet`. Set `CLAUDE_CODE_SUBAGENT_MODEL=opus` and confirm the hook stands down.
- [ ] `/plugin` -> workbench -> configure shows the four `userConfig` fields (`routing_enabled`, `model_explore`, `model_general`, `model_plan`) and a change takes effect for the next spawn.
- [ ] `/workbench:delegate` runs `workbench-docs --cache-dir "${CLAUDE_PLUGIN_DATA}/docs" sub-agents model-config` with the variable substituted to `~/.claude/plugins/data/workbench-workbench/docs` (needs `code.claude.com`), then greps the part it needs (`--grep`) or reads the cached file. With the network off it shows the cached copy marked STALE or an "unavailable" note. Nothing appears under `~/.cache/`.
- [ ] Delegate output size: the Bash result of each `workbench-docs` call is under 8,000 characters and shown inline (not saved to a file for being too long); the headings list and a `--grep effort` call give Claude what it needs without reading whole pages.

## setup, doctor, undo (workbench)

- [ ] `/workbench:setup`: each step shows its plan and asks before applying. Say yes to `statusline` and `deny-rules`, no to the others. Check `~/.claude/settings.json` gained `statusLine` and `permissions.deny` only, and `~/.claude/workbench/` holds `ledger.json`, `statusline.sh` (and `hq-root` after the next session start). On a first run the `statusline` step finds workbench-hq by itself (no `--hq-root`) and says the line appears from the next session; it does.
- [ ] With an existing `statusLine` in settings: setup shows it and asks before replacing it; on "no" the file is unchanged.
- [ ] `/workbench:doctor` runs, prints one summary line and explains every warning without applying a fix. Check that `engines` reports ok with `claude` on PATH.
- [ ] `/workbench:undo` shows the plan, asks, and `--apply` leaves `settings.json` semantically identical to its state before setup (compare with a copy: `diff <(jq -S . before.json) <(jq -S . ~/.claude/settings.json)`). An indented file comes back byte-identical (`cmp`); a compact one-line file comes back pretty-printed, which is expected. Then `~/.claude/workbench/` is gone.
- [ ] Change the `statusLine` by hand after setup, then undo: your line stays and undo lists it as skipped, "changed since setup".
- [ ] Uninstall without undo: `claude plugin uninstall workbench-hq@workbench`, start a session: the status line is simply empty, no error is shown.

## workbench-hq: band, pane, rows

Do these on each surface: terminal (also an 80-column terminal), Desktop Code tab (local session; `CLAUDE_CODE_PLUGIN_DIRS` for a dev copy), VS Code extension 2.1.299+ (docked at 800 px or wider, and inline when narrower).

- [ ] Ask Claude to create three tasks with `metadata.phase` ("Mockups" twice, "Build" once) and start two background subagents. The band appears above the prompt: `Phase 1/2 Mockups ... now: <activeForm> ... running ... $ ... 5h %`. It is hidden when there are no tasks and no agents.
- [ ] The band's `Button` with `Text` children looks right on Desktop and VS Code (it uses the plain Button look).
- [ ] `/workbench-hq` opens the pane (mod commands are not namespaced). Clicking the band opens it too.
- [ ] Terminal hotkeys: `1` Agents, `2` Phases, `3` both; tab buttons are ordered Agents, Phases, Both.
- [ ] Phases tab: phases in first-seen order, done/total per phase, the active task highlighted, tasks without a phase under "Tasks", done phases collapsed.
- [ ] Agents tab: main-session row (model, effort, cost), subagent rows with status, model, effort, label, sparkline, tokens, cost; a "by model" line; totals tiles with 5-hour and weekly limits. The main-row effort fills in after the first turn.
- [ ] Narrow surfaces: VS Code inline pane under 800 px and an 80-column terminal: rows truncate with an ellipsis, nothing wraps mid-row; the `[ Open transcript ] [ Stop ]` Buttons row does not wrap or clip below about 28 columns.
- [ ] With 20 or more subagents: newest running agents first and a "+N more" line (the pane scrolls; the cap uses viewport rows, so the inline pane may overshoot).
- [ ] `Stop` on a running local subagent works: TaskStop accepts the id from `$.agent.list()` for local agents (*unverified*; the tests only check the tool call). `Open transcript` opens the agent's transcript.
- [ ] AgentRow: terminal and VS Code Focus view (2.1.326+) show `model·effort tokens sparkline cost` appended to Claude Code's own agent rows; Desktop shows the one-line text without the sparkline.
- [ ] `$.state` with `lasts: "transcript"`: after `/clear`, `/resume` and `/compact`, tasks and phases come back as expected (host behaviour across `/clear` *unverified*).
- [ ] The text fallback `#(\d+)` (task id taken from tool-result text) works when a TaskCreate result carries no structured id (*unverified*).
- [ ] Tasks the mod did not see created: resume a session that predates the install, run `TaskUpdate` on an old id, use a `TodoWrite`-only session, create tasks with no `metadata.phase`: all show under "Tasks", nothing throws.
- [ ] Polling: with no subagent running the pane does not poll every 5 s (check CPU or `--debug` logs); polling starts with a spawn or SendMessage and stops when nothing runs. An agent started by a path no observer sees (for example a teammate) shows up by the next spawn or usage update.

## workbench-hq: classic-hook fallback and status line

- [ ] Run `claude --debug` and create a task, update it, use TodoWrite: confirm the real PostToolUse `tool_response` payloads match the shapes the parser expects (TaskCreate `{task:{id,subject}}`, TaskUpdate `{success,taskId,updatedFields}`, TodoWrite `{oldTodos,newTodos}`). These were taken from the type definitions, not a live capture.
- [ ] Find the state file: `ls ~/.claude/plugins/data/*/state-*.json` is where `workbench-hq` wrote it, and the status line (after `/workbench:setup statusline`) prints `... │ agents N● │ P1/2 Mockups k/n` in a session with tasks. The data folder name must start with `workbench-hq-`, since the renderer finds it by that prefix.
- [ ] Status line with `CLAUDE_CONFIG_DIR` set: the shim and renderer read `<home>/.claude/...`, which ignores `CLAUDE_CONFIG_DIR`. Check the line still works, or record that it does not.
- [ ] Status line with a managed org blocking user mods (or a `claude -p` host that shows a status line): the fallback line still shows model, context, cost and the phase.
- [ ] Parallel task creation: ask Claude to create 10 tasks in one turn; the state file and status line count all of them (the state file is written under a short lock).

## workbench-memory

- [ ] After a few turns, check `${CLAUDE_PLUGIN_DATA}/handoff/<slug>/latest.md` exists (`ls ~/.claude/plugins/data/workbench-memory-*/handoff/*/`), and holds the last prompt, open tasks, files edited and branch.
- [ ] Start a new session in the same folder (`startup`): the previous note is injected (at most 1,200 characters, less than 7 days old). Resume with `/resume` and `/clear`: nothing is injected.
- [ ] Symlinked launch directory: `ln -s repo repo-link; cd repo-link; claude`. The note written by the mod and read by `inject.mjs` must land in the same `<slug>` folder (both key on `CLAUDE_PROJECT_DIR`).
- [ ] Desktop worktree session: `CLAUDE_PROJECT_DIR` may point at the main checkout while `cwd` is the worktree; confirm a note written in one session is found by the next.
- [ ] `/compact` writes a Haiku summary note within the session-end time budget; if the model call fails, the rolling note stands.
- [ ] A `claude -p` run with workbench-memory enabled (for example `claude -p "list the files here"` in the scratch repo): it finishes normally, no hook error is printed, the rolling note is written under the plugin's data folder, and a following interactive `startup` session gets it injected.
- [ ] `/workbench-memory:handoff`: the model writes the note through `workbench-handoff` with a heredoc. Confirm `allowed-tools: Bash(workbench-handoff *)` matches that command without a permission prompt (*unverified*), and that a secret in the note comes back `[redacted]`.
- [ ] Cowork or claude.ai install: plugins with a `bin/` folder are not allowed there. Decide whether that matters; the README says CLI, Desktop and VS Code only.

## workbench-intel

- [ ] With `codegraph` and `graphify-mcp` on PATH (graphify installed with `uv tool install "graphifyy[mcp]"`), `/plugin install workbench-intel@workbench`, then `/mcp` lists `codegraph` and `graphify` as connected.
- [ ] `${CLAUDE_PROJECT_DIR}` in `.mcp.json` is substituted in a real session: with `graphify-out/graph.json` present, `graphify` answers a query; without it, it fails clearly (*unverified*).
- [ ] CodeGraph already registered by its own `codegraph install`: setup's `intel` plan notes that Claude Code uses that entry and ignores the plugin's duplicate. After installing `workbench-intel`, `/mcp` shows exactly one `codegraph` server (connected) plus `graphify`.
- [ ] A graphify install without the `mcp` extra crashes at start with ImportError. Confirm the `intel` step's plan installs `graphifyy[mcp]` (doctor does not detect this case).

## Native Windows

Do these on Windows itself (not WSL), with Node.js 20+ on PATH, in a PowerShell terminal running `claude`, then in the Desktop Code tab with a local (not WSL) session, then in VS Code. See [compatibility.md](compatibility.md#native-windows).

- [ ] Plugins load: `/plugin` shows `workbench`, `workbench-hq`, `workbench-memory` enabled with an empty Errors tab, and the mods show as loaded. The band and `/workbench-hq` pane appear as on the other surfaces.
- [ ] Hooks run in exec form: the guidance text is in context at session start, and tasks Claude creates are written by the classic hook to the state file under `%USERPROFILE%\.claude\plugins\data\workbench-hq-*\`. Then take `node` off PATH and start a session: Claude Code reports a non-blocking hook error and the session carries on.
- [ ] With Git for Windows installed: Claude runs `workbench-doctor` through the Bash tool (`/workbench:doctor`) without a "command not found" or "not recognized" error, and `/workbench:setup` completes. If the PowerShell tool is also on, check whether Claude picks Bash for these commands by itself (*unverified*).
- [ ] Without Git for Windows (PowerShell tool only): `/workbench:doctor` cannot run `workbench-doctor`. Record the exact error so the README can quote it (*unverified*).
- [ ] Status line: after `/workbench:setup` step `statusline`, the `statusLine` command `~/.claude/workbench/statusline.sh` prints the fallback line (needs Git Bash; set `CLAUDE_CODE_GIT_BASH_PATH` if Claude Code does not find it). `hq-root` holds a Windows path (`C:\...`) written by `write-root.mjs`: record whether `~` expands in the command and whether the shim's `[ -f "$root/scripts/statusline.mjs" ]` test accepts that path, or the line stays empty (*unverified*).
- [ ] `/workbench-memory:handoff` writes a note through `workbench-handoff`, and the next `startup` session injects it; the `<slug>` folder name is valid on Windows (`projectSlug` replaces `\`, `/` and `:`, so `C:\repo` becomes `C--repo`), and the reader finds the note the writer wrote (*unverified*).

## Machine bootstrap

These check the one-command starter from the README ("Set up a new machine"). Run each section on a clean machine or a throwaway account, with a terminal and a real sign-in. The scripts were only tested in a sandbox with fake tools, so every line here is *unverified* until you run it. Use a small test profile for the "with a profile" lines: one marketplace, one plugin, one MCP server with a `${NAME}` secret, one skill folder and one `settings` key, held in a git repo or a folder.

### Fresh WSL distro

Use a new Ubuntu distro (`wsl --install -d Ubuntu`, or `wsl --import` of a clean one) with nothing installed except `curl` and `git`.

- [ ] No profile, first the dry run: `curl -fsSL .../bootstrap/bootstrap.sh | bash -s -- --dry-run`. It prints one `==>` line per step and the plan for the default profile, changes nothing, and leaves no folder in `/tmp` behind.
- [ ] No profile: the same command without `--dry-run`. Claude Code is installed, fnm is installed and its line is in `~/.bashrc` (or `~/.zshrc`), Node 20 or later is the fnm default, sign-in runs in the terminal, and the default profile applies. `/plugin` shows `workbench-suite` enabled in a new shell.
- [ ] Without `unzip` the script stops before installing anything and says so.
- [ ] With a profile: `--profile <git-url>` (HTTPS), then `--profile <folder>` and `--profile <file.json>`. The plan lists every section; an unset `${NAME}` makes that MCP server `skip` with the variable's name; after you set it, the server is added; no secret value shows in the output, in either ledger or in `~/.claude.json` (it holds the `${NAME}` placeholder).
- [ ] The placeholder works: with the variable set in the shell Claude Code starts from, start a session and check `/mcp` shows the profile's server connected (for an HTTP server with `${NAME}` in a header, it authenticates). Without the variable, record what `/mcp` says. If it does not connect with the variable set, set `STORE_RESOLVED_SECRETS` in `lib/profile/plan.mjs` to `true` and say so in the READMEs.
- [ ] `claude mcp add-json <name> - -s user` with the JSON on stdin adds the server at user scope (`claude mcp get <name>`), and a second run plans the server as `present`.
- [ ] A profile with `"node": { "version": "22" }` on the fresh distro: the Node item applies (fnm is found by the hand-over although the new shell line is not loaded yet).
- [ ] With a profile that replaces one of your own settings values: the plan shows the old and new value, marked "replaces your value".
- [ ] Piped with no terminal and no `--yes` (for example inside `ssh host '...'` with no `-t`): exit code 3 and nothing changed. With `--yes` it runs.
- [ ] `--node-manager nvm` on a distro with no manager installs nvm instead; with nvm already there and no fnm, nvm is used and the script warns that hooks only see Node in shells where nvm has loaded.
- [ ] Second run: the same command again. The plan has no changes, only update checks, and the exit code is 0.
- [ ] Undo: run `node ~/.claude/workbench/bootstrap/workbench/plugins/workbench/bin/workbench-profile undo --dry-run`, then `node ~/.claude/workbench/bootstrap/workbench/plugins/workbench/bin/workbench-profile undo` (see the workbench README, "Undo a profile"). The plugins, marketplaces, MCP servers, skill folders and settings keys the run added are gone, and your own values are back. Claude Code, Node, the fnm line and version updates stay, and the report says so. A second `undo` says there is nothing to undo.

### Native Windows bootstrap

Use a clean Windows 11 user account or VM, once with Windows PowerShell 5.1 and once with PowerShell 7. Do not use WSL.

- [ ] Without `-Yes`, the question appears in the window and `y` applies (the prompt opens the console as `\\.\CONIN$` and `\\.\CONOUT$`); `n` changes nothing. The same for `workbench-profile undo` without `--yes`.
- [ ] With `claude` installed through npm (a `claude.cmd` shim), a profile with an MCP server: it is added; change the server in the profile and run again: the `update` replaces it, and the report never says the old server was lost. With both a native `claude.exe` and a later `claude.cmd` on PATH, the first one on PATH is used.
- [ ] The first real `-DryRun` on a real machine: the one-line command with `-DryRun`. It prints the steps and the plan, changes nothing (no PATH change, no profile file, no folder left in `%TEMP%`). On a machine with no `winget`, record what it says.
- [ ] No profile: the command without `-DryRun`. Git for Windows is installed when missing, Claude Code is installed, fnm is installed, Node 20 or later is the default, and sign-in runs. A new terminal finds `claude` and `node`, and `/plugin` shows `workbench-suite`.
- [ ] The fnm line is in the PowerShell profile (`profile.ps1` for 5.1 and for 7). With an execution policy that blocks profiles (`Restricted`), the script leaves the file alone and prints the line to add by hand. Running the command twice adds the line once.
- [ ] The user PATH keeps its `%VAR%` entries unexpanded: check with `reg query HKCU\Environment /v Path` before and after, because it shows the type and the unexpanded entries (`(Get-ItemProperty HKCU:\Environment).Path` and `[Environment]::GetEnvironmentVariable('Path','User')` expand `%VAR%`, so do not use them). The type stays `REG_EXPAND_SZ` and only the fnm entry was appended. The machine PATH is untouched.
- [ ] With nvm-windows already installed and no fnm: nvm is used. `nvm use` may need an elevated window; record whether it does, and what the script says if it fails.
- [ ] With a profile: `-Profile <git-url>`, then `-Profile <folder>` and `-Profile <file.json>`. Same checks as on WSL, including the unset secret and the replaced settings value. Paths in the profile's `os.windows` section apply, the Linux ones do not.
- [ ] Run as a script block (the README command) from a window that is then still open: the exit code is in `$LASTEXITCODE` and the window does not close on a failure. Run it from `cmd` with `powershell -Command "...; exit $LASTEXITCODE"`: the exit code reaches `cmd`.
- [ ] Second run: no changes, only update checks, exit code 0, and the fnm line and PATH entry are not duplicated.
- [ ] Undo: `node "$env:USERPROFILE\.claude\workbench\bootstrap\workbench\plugins\workbench\bin\workbench-profile" undo`. Same result as on WSL. The fnm line, the PATH entry, Node and Git for Windows stay.

### macOS

Use a Mac with no Homebrew, then one with Homebrew. Default shell is zsh.

- [ ] On a Mac without the command line tools (`xcode-select -p` fails, although `/usr/bin/git` exists), the script starts `xcode-select --install` and stops.
- [ ] Before the release, run `shellcheck bootstrap/bootstrap.sh` (it must be clean), and run the script under the system bash 3.2 (`/bin/bash --version` shows 3.2): `/bin/bash bootstrap/bootstrap.sh --dry-run` must not fail on a bash 4 feature.
- [ ] No profile, first the dry run, then the real run. With no `git`, the script starts `xcode-select --install`, says so and stops; run it again after the installer finishes.
- [ ] fnm without Homebrew: fnm's install script runs (it needs `unzip`, which macOS has), fnm's line is added to `~/.zshrc`, and Node 20 or later is the default. With Homebrew, `brew install fnm` is used instead.
- [ ] With a profile: `--profile <git-url>`, `<folder>`, `<file.json>`; the unset-secret and replaced-value checks as on WSL. The `os.macos` section applies.
- [ ] Desktop app: with Claude Code started from the Dock, hooks still find `node` (fnm's line is in `~/.zshrc`, which covers terminals; record whether Desktop sees it).
- [ ] Second run: no changes, only update checks, exit code 0.
- [ ] Undo: `node ~/.claude/workbench/bootstrap/workbench/plugins/workbench/bin/workbench-profile undo --dry-run`, then the same command without `--dry-run`, with the same result as on WSL.

## Languages and misc

- [ ] `/workbench:setup` in a Python or TypeScript repo (5+ source files): the `lsp` plan suggests `claude plugin install <x>-lsp@claude-plugins-official`; run it and check `/plugin` shows the LSP plugin enabled. In a Dart repo nothing is suggested.
- [ ] `/workbench:setup` `memory-scaffold --areas a,b` in a real repo creates `.claude/memory/<area>/MEMORY.md` and `.claude/rules/memory-<area>.md`; a rerun skips existing files; `/workbench:undo` removes them (empty folders remain).
- [ ] Desktop WSL session, and a Desktop SSH session with the plugins installed only on your computer: plugins do not load, as the README says.
- [ ] Update path: bump a version in a throwaway marketplace copy, run `/plugin marketplace update workbench`, confirm hooks use the new `${CLAUDE_PLUGIN_ROOT}` and `hq-root` is rewritten at the next session start.

## Before publishing

- [ ] Before tagging `workbench--v0.3.0`: `shellcheck bootstrap/bootstrap.sh` is clean, and `Invoke-ScriptAnalyzer -Path bootstrap/bootstrap.ps1` (PSScriptAnalyzer) reports no errors; record any warning you keep and why.
- [ ] Add `author` and an icon to the plugin manifests if wanted.
