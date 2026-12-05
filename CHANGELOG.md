# Changelog

Each plugin is versioned on its own and tagged `<plugin>--v<semver>`. All five start at 0.1.0.

## Unreleased

- `workbench-hq`: the band, pane and agent rows are redrawn to match the approved mockups: aligned table columns, theme colours (running blue, done green, waiting amber, the active task in the accent colour), section headers and rules, two-colour bars and sparklines, one selected agent whose actions alone show (`j`/`k`, `o`, `s` in the terminal), and a separate Desktop and VS Code tree with a phase stepper, expandable agent cards, usage tiles and Svg bars. A development-only `demo_data` option (off by default) fills them with sample state.

## 0.3.0 (`workbench`)

### Machine bootstrap

- New one-command starter for a new machine: `bootstrap/bootstrap.sh` (Linux, WSL, macOS) and `bootstrap/bootstrap.ps1` (native Windows). It installs or updates Claude Code, sets up Node 20 or later through fnm (default) or nvm, signs in, fetches this repository over HTTPS and applies a profile. Flags: `--profile`, `--node-manager`, `--yes`, `--dry-run`, `--console`, `--ref` (`-Profile`, `-NodeManager`, `-Yes`, `-DryRun`, `-Console`, `-Ref` on Windows). Exit codes 0 done, 1 a step failed, 2 usage error, 3 a terminal is needed.
- On Windows the script adds fnm's line to the PowerShell `profile.ps1` unless the execution policy blocks profiles, and appends to the user PATH only, keeping `%VAR%` entries unexpanded.
- New `workbench-profile` command (`plan`, `apply`, `undo`, `export`) and a profile format: marketplaces, plugins, MCP servers, connectors (a reminder only: the plan lists each as `skip`, and you add it in claude.ai Settings → Connectors and sign in with `/mcp`), skills, settings, workbench steps and per-OS sections. Secrets are written as `${NAME}` and never printed or recorded; an MCP server is stored with the placeholder, so the variable must be set wherever Claude Code starts. Every run plans first, lists each replaced value, and a second run plans no changes. CLI changes are recorded in `~/.claude/workbench/profile-ledger.json`, so `workbench-profile undo` can reverse them together with the recorded file and settings changes.
- New default profile, `plugins/workbench/profiles/default.json`: the workbench and official marketplaces, `workbench-suite@workbench`, and the steps `karpathy`, `statusline` and `deny-rules`.
- New skill `/workbench:profile`: `export` writes this machine's setup as a profile, `diff` shows what a profile would change. It never applies a profile.
- `/workbench:setup` ledger entries may carry an optional `origin` (`"profile"` when a profile's workbench step wrote them); `workbench-profile undo` reverts only those and its own entries, `/workbench:undo` reverts everything as before.
- New docs: "Set up a new machine" in the README, a Profiles section in the workbench README, bootstrap rows in `docs/compatibility.md` and bootstrap checks in `docs/e2e-checklist.md`.

### Known gaps

- The scripts have only been tested in a sandbox with fake tools. They are not yet verified on a real Linux, WSL, macOS or Windows machine; the [checklist](docs/e2e-checklist.md) lists what to run.

## 0.2.0 (`workbench`, `workbench-suite`)

### Karpathy skills move to a setup step

- The bundle no longer depends on `andrej-karpathy-skills`, and the workbench marketplace no longer lists it (`renames` records the removal). Installing the bundle next to an existing install from the author's marketplace used to add a second copy with the same name, and the bundle needed that copy to stay.
- New `/workbench:setup` step `karpathy`: does nothing when any copy is installed; otherwise adds the author's `karpathy-skills` marketplace by its `https://` address, so no GitHub SSH key is needed, and installs `andrej-karpathy-skills@karpathy-skills`. It replaces a copy left from 0.1.0.
- `/workbench:doctor` `plugin-duplicates` keeps this marketplace's copy only for the workbench plugins; for any other plugin it suggests removing this marketplace's copy.
- Before this change, the 0.1.0 entry was switched from a `github` source to an `https://` URL, because installs from `/plugin` failed with `Permission denied (publickey)` on machines without a GitHub SSH key.

## 0.1.0

First release of the `workbench-suite` bundle and the plugins `workbench`, `workbench-hq`, `workbench-memory` and `workbench-intel`.

### workbench

- Always-on guidance (SessionStart hook, under 1,500 characters).
- `delegate` skill and `workbench-docs`: fetches current Claude Code docs and caches them for 24 hours in the plugin's data folder (`--cache-dir`, or `$CLAUDE_PLUGIN_DATA/docs`; nothing is cached without one). It prints a status line, the cached file's path and the page headings, or with `--grep` the matching lines, never more than 8,000 characters; offline it uses a stale copy or prints an "unavailable" line.
- Routing mod: sets a default model for built-in subagents when none is given; stands down for any explicit model, a resumed agent, or an environment override. Configurable in `userConfig`.
- `setup`, `undo` and `doctor` skills with a recorded ledger in `~/.claude/workbench/`. Undo leaves a setting the user changed after setup alone.
- Declares the network host `code.claude.com`.

### workbench-hq

- Band above the prompt, pane with Phases and Agents views, agent rows, and the `/workbench-hq` command.
- Status-line fallback with classic hooks and a self-silencing shim.

### workbench-memory

- Rolling handoff note, compaction summary, `/workbench-memory:handoff`, and a SessionStart reader (startup only, 1,200 characters, notes under 7 days old). Secrets are scrubbed before a note is cut or stored.

### workbench-intel

- CodeGraph and Graphify MCP servers, opt-in and not in the bundle.

### workbench-suite

- Bundle that depends on `workbench`, `workbench-hq`, `workbench-memory`, `andrej-karpathy-skills` (re-listed here, pinned to a reviewed commit) and `superpowers@claude-plugins-official`.

### Repository

- CI runs the Node tests and the privacy scan; it runs the typecheck only when the Claude Code mod types are available (otherwise it prints "skipped"), and, where Claude Code can be installed, `claude plugin validate` and the mod tests. If Claude Code cannot be installed, CI prints a warning that plugins were not validated and mods were not tested.

### Known gaps

- `/workbench:doctor` does not yet report mod status (loaded, blocked by an org policy, unsupported surface).
- Its context-size check counts CLAUDE.md files and unscoped rule files only, not SessionStart hook output or the active output style.
