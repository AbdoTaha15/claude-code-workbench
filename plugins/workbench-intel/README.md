# workbench-intel

Adds two MCP servers to Claude Code, CodeGraph and Graphify, both for code intelligence. Part of the [workbench marketplace](../../README.md), but deliberately not in the `workbench-suite` bundle: it needs binaries on your PATH, and MCP servers cost context in every session, so it is opt-in. Install with `/plugin install workbench-intel@workbench`, or let `/workbench:setup` (step `intel`) print the install commands for the binaries and for this plugin, in that order; it runs them only after you agree. Needs Claude Code 2.1.334 or later.

## What it declares

`.mcp.json` registers:

| Server | Command | Notes |
|---|---|---|
| `codegraph` | `codegraph serve --mcp` | Takes the project from the client. Needs the project to be indexed first (`codegraph init`, your choice per project). |
| `graphify` | `graphify-mcp --graph ${CLAUDE_PROJECT_DIR}/graphify-out/graph.json` | Reads the graph in the project's `graphify-out/`. Build it with Graphify first. |

Neither server works until its binary is on PATH. This plugin installs nothing and builds no index.

## Installing the binaries

`/workbench:setup` (step `intel`) prints the commands and runs them only after you agree:

- CodeGraph: `npm i -g @colbymchenry/codegraph`, printed only when `codegraph` is not already on PATH.
- Graphify: `uv tool install "graphifyy[mcp]"` (or `pipx install "graphifyy[mcp]"` when only pipx is present), printed only when `graphify-mcp` is not already on PATH. The `mcp` extra is required; without it `graphify-mcp` stops at start with an ImportError.

The last command it prints is `claude plugin install workbench-intel@workbench`.

**If CodeGraph's own installer already registered a server** (`codegraph install` writes `codegraph serve --mcp` to `~/.claude.json`), setup notes it. You can still install `workbench-intel` for Graphify: its `codegraph` entry is the same command, and Claude Code connects to a server once per command and gives a server you registered yourself precedence over a plugin's identical one, so it uses that entry and ignores the plugin's duplicate: there is one `codegraph` connection and nothing to remove. `/mcp` shows the one server. `/workbench:doctor` counts only the servers in `~/.claude.json` and the project's `.mcp.json`, not plugin-provided servers or connectors.

## Dart and Flutter

There is no official Dart or Flutter language-server plugin, so none is suggested. Dart repositories get code intelligence from CodeGraph and Graphify.

## Tests

`node --test test/intel.test.mjs` from the repository root.
