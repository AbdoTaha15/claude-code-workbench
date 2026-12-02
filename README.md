# workbench

A public Claude Code plugin marketplace. It gives Claude Code a small, cheap-by-default working environment: subagents that land on the right model, a live panel of tasks and agents, handoff notes between sessions, and an opt-in CodeGraph and Graphify setup. Everything uses the official Claude Code mechanisms (plugins, skills, hooks, permission rules, the status line) and writes nothing outside the plugins without asking first.

Marketplace name: `workbench`. One bundle and four plugins:

| Plugin | What it is | Docs |
|---|---|---|
| `workbench-suite` | The bundle. Installs the three plugins below, `andrej-karpathy-skills` and `superpowers`. | this page |
| `workbench` | The core: short always-on guidance, the `delegate` skill, model routing for built-in subagents, `setup`, `doctor` and `undo`. | [plugins/workbench](plugins/workbench/README.md) |
| `workbench-hq` | The Session HQ: a band above the prompt, a pane of phases and agents, richer agent rows, and a status-line fallback. | [plugins/workbench-hq](plugins/workbench-hq/README.md) |
| `workbench-memory` | Handoff notes: where the last session stopped, injected at the next start. | [plugins/workbench-memory](plugins/workbench-memory/README.md) |
| `workbench-intel` | CodeGraph and Graphify MCP servers. Not in the bundle, because it needs binaries. | [plugins/workbench-intel](plugins/workbench-intel/README.md) |

## Install

Replace `<owner>` with the account that hosts the repository.

**Terminal** (also the terminal inside JetBrains IDEs and any IDE):

```
/plugin marketplace add <owner>/claude-code-workbench
/plugin install workbench-suite@workbench
```

The same thing from a shell: `claude plugin marketplace add <owner>/claude-code-workbench`, then `claude plugin install workbench-suite@workbench`.

**Claude Desktop (Code tab, local session):** click + next to the prompt box, open Plugins (Add plugins, or Browse plugins), add the marketplace `<owner>/claude-code-workbench`, and install `workbench-suite`. The same two terminal commands also work in a shell.

**VS Code extension:** type `/plugins` in the prompt box, add the marketplace `<owner>/claude-code-workbench` in the Marketplaces tab, then install `workbench-suite` from the Plugins tab.

**JetBrains:** open the IDE's terminal and use the terminal lines above.

The bundle depends on `superpowers@claude-plugins-official`. Claude Code adds the `claude-plugins-official` marketplace on the first interactive terminal run. If the bundle reports that dependency as missing (for example in a fresh, non-interactive environment), add it once with `/plugin marketplace add anthropics/claude-plugins-official` and install the bundle again.

## First run

Run `/workbench:setup`. It walks through a few optional steps (official language-server plugins for your languages, the status-line fallback, permission deny rules, model routing, CodeGraph and Graphify, per-area project memory). Each step shows exactly what it will write and asks yes or no. Every write is recorded in `~/.claude/workbench/ledger.json`.

Then try:

- `/workbench-hq` opens the HQ pane (phases, agents, spend). Ask Claude to create tasks with a `metadata.phase` and the band above the prompt fills in.
- `/workbench:doctor` is a read-only health check: context size, MCP servers and duplicates, missing binaries, stale docs cache.
- `/workbench:delegate` is the skill Claude loads before starting a subagent; it fetches the current sub-agent and model docs.
- `/workbench-memory:handoff` writes a handoff note on demand.

## Removing it

**Run `/workbench:undo` before uninstalling.** It shows what setup recorded, asks, and then restores `settings.json` and any files setup created, and removes `~/.claude/workbench/`. Uninstalling without it leaves only inert, visible leftovers: deny rules, a `statusLine` entry that points at a shim which prints nothing once the plugin is gone, and plugin config values. The next `/workbench:doctor` (or editing `~/.claude/settings.json` by hand) clears them.

**Dropping one part.** Claude Code does not let you disable or remove a plugin while another enabled plugin depends on it, and the bundle depends on all its parts. To keep, say, `workbench` and `workbench-memory` but not `workbench-hq`: remove the bundle first (`claude plugin uninstall workbench-suite@workbench`), then `claude plugin uninstall workbench-hq@workbench`. The parts the bundle installed for you stay until you run `claude plugin prune`, which removes auto-installed dependencies nothing needs any more; to keep a part through a prune, install it directly (`claude plugin install workbench-memory@workbench`). Each plugin is self-contained: none reads another's data.

## Compatibility

| Surface | Session HQ | Fallback |
|---|---|---|
| Terminal CLI (incl. IDE terminals, JetBrains) | pane, band, agent rows | status line if mods are blocked |
| Desktop Code tab, local session | pane, band, one-line agent rows | none |
| VS Code extension 2.1.299+ | pane (docks at 800 px or wider, else inline), band, agent rows in Focus view (2.1.326+) | none |
| Desktop WSL / SSH session, native Windows | none (plugins don't load) | documented only |
| Managed org blocking user mods | none | status line + classic hooks |
| `claude -p` / SDK | hooks run, nothing drawn | none |

More detail, including what each plugin needs, is in [docs/compatibility.md](docs/compatibility.md).

## Requirements

- Claude Code 2.1.334 or later (every plugin declares `engines: claude-code >=2.1.334`).
- Node.js 20 or later on your PATH for the script-based features: the always-on guidance hook, `workbench-docs`, `setup`, `undo`, `doctor`, handoff injection, and the HQ status-line fallback. Without Node those scripts print nothing and exit 0; they never break a session. The mods (pane, band, routing) run inside Claude Code and need no Node.
- `git` for the memory scaffold and branch names in handoff notes.
- `codegraph` and `graphify-mcp` on PATH for `workbench-intel` (setup offers the install commands).

## Updates

Plugins from a third-party marketplace do not update automatically unless auto-update is on for that marketplace. Turn it on in `/plugin` (Marketplaces tab, choose `workbench`, enable auto-update), or update by hand: Marketplaces tab, choose `workbench`, Update marketplace (or `claude plugin update <plugin>@workbench` per plugin). Each plugin is versioned on its own (`<plugin>--v<semver>` tags); see the [CHANGELOG](CHANGELOG.md).

## What the HQ looks like

The band is one row above the prompt, hidden when nothing is running or planned:

```
Phase 2/3 Build ▓▓▓░░ 6/13 · now: Writing parser tests · ● 2 running ✓ 1 · $5.02 · 5h 34%
```

The pane has an Agents view (session cost and limit tiles, a main-session row, one row per subagent with status, model, effort, what it is doing, a token sparkline and cost, and a spend-by-model line) and a Phases view (tasks grouped by `metadata.phase`, each phase with done/total and a state). On a terminal, `1` shows Agents, `2` Phases and `3` both. On a 80-column terminal or a narrow VS Code pane, rows truncate with an ellipsis instead of wrapping.

## Privacy and trust

- No telemetry, no server, no network calls except `workbench-docs`, which fetches `https://code.claude.com/docs/en/<page>.md` and caches it for 24 hours.
- The HQ and memory plugins are mods: code that runs with your permissions inside Claude Code. `claude plugin validate plugins/<name>` lists what each one does before you install it. Install mods only from sources you trust.
- Handoff notes are scrubbed for common secret patterns and stored in the plugin's own data folder, never in your project.

## Development

```
npm ci
npm test              # Node tests
npm run typecheck     # needs the Claude Code mod types: CLAUDE_CODE_DTS=/path/to/claude-code.d.ts
npm run validate      # claude plugin validate on the marketplace and every plugin
node scripts/privacy-scan.mjs
claude plugin test plugins/<workbench|workbench-hq|workbench-memory>   # mod tests
```

`npm test` uses a glob and needs Node 21 or later; the plugins themselves run on Node 20.

## Licence

MIT. See [LICENSE](LICENSE).
