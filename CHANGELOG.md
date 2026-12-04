# Changelog

Each plugin is versioned on its own and tagged `<plugin>--v<semver>`. All five start at 0.1.0.

## Unreleased

### Marketplace

- `andrej-karpathy-skills` is now listed with an `https://` git URL instead of a `github` source, still pinned to the same commit. Installing the bundle from `/plugin` no longer fails with `Permission denied (publickey)` on machines without a GitHub SSH key.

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
