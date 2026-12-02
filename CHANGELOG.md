# Changelog

Each plugin is versioned on its own and tagged `<plugin>--v<semver>`. All five start at 0.1.0.

## 0.1.0

First release of the `workbench-suite` bundle and the plugins `workbench`, `workbench-hq`, `workbench-memory` and `workbench-intel`.

### workbench

- Always-on guidance (SessionStart hook, under 1,500 characters).
- `delegate` skill and `workbench-docs`: fetches and caches current Claude Code docs for 24 hours, prints a stale copy or an "unavailable" line when offline.
- Routing mod: sets a default model for built-in subagents when none is given; stands down for any explicit model or environment override. Configurable in `userConfig`.
- `setup`, `undo` and `doctor` skills with a recorded ledger in `~/.claude/workbench/`.
- Declares the network host `code.claude.com`.

### workbench-hq

- Band above the prompt, pane with Phases and Agents views, agent rows, and the `/workbench-hq` command.
- Status-line fallback with classic hooks and a self-silencing shim.

### workbench-memory

- Rolling handoff note, compaction summary, `/workbench-memory:handoff`, and a SessionStart reader (startup only, 1,200 characters, notes under 7 days old). Secrets are scrubbed before a note is cut or stored.

### workbench-intel

- CodeGraph and Graphify MCP servers, opt-in and not in the bundle.

### workbench-suite

- Bundle that depends on `workbench`, `workbench-hq`, `workbench-memory`, `andrej-karpathy-skills` and `superpowers@claude-plugins-official`.

### Repository

- CI runs the Node tests and the privacy scan; it runs the typecheck only when the Claude Code mod types are available (otherwise it prints "skipped"), and, where Claude Code can be installed, `claude plugin validate` and the mod tests. If Claude Code cannot be installed, CI prints a warning that plugins were not validated and mods were not tested.
