# workbench-intel

Adds two MCP servers to Claude Code, CodeGraph and Graphify, both for code intelligence. Part of the [workbench marketplace](../../README.md), but deliberately not in the `workbench-suite` bundle: it needs binaries on your PATH, and MCP servers cost context in every session, so it is opt-in. Install with `/plugin install workbench-intel@workbench`, or let `/workbench:setup` do it after the binaries are present. Needs Claude Code 2.1.334 or later.

## What it declares

`.mcp.json` registers:

| Server | Command | Notes |
|---|---|---|
| `codegraph` | `codegraph serve --mcp` | Takes the project from the client. Needs the project to be indexed first (`codegraph init`, your choice per project). |
| `graphify` | `graphify-mcp --graph ${CLAUDE_PROJECT_DIR}/graphify-out/graph.json` | Reads the graph in the project's `graphify-out/`. Build it with Graphify first. |

Neither server works until its binary is on PATH. This plugin installs nothing and builds no index.

## Installing the binaries

`/workbench:setup` (step `intel`) prints the commands and runs them only after you agree:

- CodeGraph: its own install script, or `npm i -g @colbymchenry/codegraph`.
- Graphify: `uv tool install "graphifyy[mcp]"` (or `pipx`). The `mcp` extra is required; without it `graphify-mcp` stops at start with an ImportError.

If CodeGraph's own `codegraph install` already registered a server in `~/.claude.json`, setup does not enable a second one, and `/workbench:doctor` flags a duplicated server.

## Dart and Flutter

There is no official Dart or Flutter language-server plugin, so none is suggested. Dart repositories get code intelligence from CodeGraph and Graphify.

## Tests

`node --test test/intel.test.mjs` from the repository root.
