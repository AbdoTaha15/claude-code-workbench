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

**If CodeGraph's own installer already registered a server** (`codegraph install` writes one to `~/.claude.json`), setup notes it and skips only the CodeGraph binary install. Installing `workbench-intel` still registers its own `codegraph` server, so you end up with two. Remove one: either `claude mcp remove codegraph -s user` (check the scope with `claude mcp list`), or uninstall `workbench-intel` if you do not want its Graphify entry either. `/workbench:doctor` only reads `~/.claude.json` and the project's `.mcp.json`; it does not see servers a plugin provides, so it flags this duplicate only when the same server is registered twice in those files. Check `/mcp` for the full list.

## Dart and Flutter

There is no official Dart or Flutter language-server plugin, so none is suggested. Dart repositories get code intelligence from CodeGraph and Graphify.

## Tests

`node --test test/intel.test.mjs` from the repository root.
