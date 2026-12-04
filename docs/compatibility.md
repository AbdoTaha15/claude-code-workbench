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
- **Cowork and claude.ai.** Plugins that ship `bin/` scripts (`workbench`, `workbench-memory`) are not available there, and the HQ's pane, band and status line need the CLI, Desktop or VS Code surfaces. Use the CLI, Desktop Code tab or VS Code.
- **Node.js.** Every script is ESM, has no dependencies and targets Node 20 or later. A script that runs but cannot do its job prints nothing on stdout and exits 0. If Node is missing, only the status-line shim (a plain `sh` script) stays silent; the hooks that call `node` fail to launch, which Claude Code reports as a non-blocking hook error, so the session is not blocked. `npm test` in this repository uses a glob that needs Node 21 or later.
- **Third-party marketplace updates.** Updates are not automatic unless auto-update is on for the `workbench` marketplace (`/plugin`, Marketplaces tab).
- **Official marketplace.** The bundle depends on `superpowers@claude-plugins-official`. Claude Code registers `claude-plugins-official` the first time you start an interactive terminal session, unless a managed policy or `CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL` blocks it. If it is not registered, the bundle installs its other parts but shows as `failed to load` (dependency `superpowers@claude-plugins-official` not installed) until you run `/plugin marketplace add anthropics/claude-plugins-official` or, from a shell, `claude plugin marketplace add anthropics/claude-plugins-official`.
- **Karpathy skills.** Since 0.2.0 the bundle no longer installs `andrej-karpathy-skills`, and this marketplace no longer lists it. `/workbench:setup` (step `karpathy`) installs it from its author's marketplace only when no copy is installed, so an existing install is kept as it is. If a 0.1.0 copy (`@workbench`) sits next to the author's, `/workbench:doctor` gives the command to remove the `@workbench` one.
