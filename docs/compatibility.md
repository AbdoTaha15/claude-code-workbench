# Compatibility

What works where, and what each part needs. The summary table is also in the [README](../README.md#compatibility).

## Session HQ by surface

| Surface | Session HQ | Fallback |
|---|---|---|
| Terminal CLI (incl. IDE terminals, JetBrains) | pane, band, agent rows | status line if mods are blocked |
| Desktop Code tab, local session | pane, band, one-line agent rows | none |
| VS Code extension 2.1.299+ | pane (docks at 800 px or wider, else inline), band, agent rows in Focus view (2.1.326+) | none |
| Desktop WSL / SSH session, native Windows | none (plugins don't load) | documented only |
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

## Notes

- **Where plugins don't load.** Desktop WSL and SSH sessions and native Windows do not load plugins at all. Nothing is worked around.
- **Cowork and claude.ai.** Plugins that ship `bin/` scripts (`workbench`, `workbench-hq`, `workbench-memory`) are not available there. Use the CLI, Desktop Code tab or VS Code.
- **Node.js.** Every script is ESM, has no dependencies and targets Node 20 or later. A script that cannot run prints nothing and exits 0, so a missing or old Node never breaks a session. `npm test` in this repository uses a glob that needs Node 21 or later.
- **Third-party marketplace updates.** Updates are not automatic unless auto-update is on for the `workbench` marketplace (`/plugin`, Marketplaces tab).
- **Official marketplace.** The bundle depends on `superpowers@claude-plugins-official`. Claude Code registers `claude-plugins-official` on the first interactive terminal run. If it is not registered (for example in a non-interactive environment), the bundle reports the dependency as missing until you run `/plugin marketplace add anthropics/claude-plugins-official`.
- **Duplicate Karpathy skills.** `andrej-karpathy-skills` is re-listed in this marketplace so the bundle installs on a clean machine. If you already have it from its own marketplace, `/workbench:doctor` flags the duplicate and gives the command to remove one copy.
