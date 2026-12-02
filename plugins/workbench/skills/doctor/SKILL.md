---
name: doctor
description: Use when the user asks why Claude Code feels slow or heavy, wants a health check of their setup, or asks what is wrong with their plugins, MCP servers, language servers or memory files. Runs a read-only check and explains each warning.
---

# Workbench doctor

A read-only health check of the user's Claude Code environment. It changes nothing, and so do you: never run a `fix` yourself.

1. Run `workbench-doctor --text --cache-dir "${CLAUDE_PLUGIN_DATA}/docs"`. (Without `--text` it prints the same result as JSON.) Each line is `ok`, `warn` or `info`; a `warn` may carry a `fix:` line.
2. Start with a one-line summary: how many warnings, how many checks passed.
3. For each `warn`, in plain words: what it means for the user and why it matters, then the `fix` as a suggestion they can run themselves. Keep it short. What the checks mean:
   - `always-on-context`: CLAUDE.md files and rule files without `paths:` load into every session. Over 8,000 characters costs context on every turn.
   - `mcp-count` / `mcp-duplicates`: every enabled MCP server adds tool definitions to every session; more than 4, or the same server registered twice, is waste. Only `~/.claude.json` and the project's `.mcp.json` are counted; plugin-provided servers and connectors are not (see `/mcp` for those).
   - `plugin-duplicates`: the same plugin installed from two marketplaces loads its skills and hooks twice. The fix keeps the `@workbench` copy when there is one.
   - `lsp-binaries`: an enabled language-server plugin does nothing until its binary is on PATH.
   - `node` / `engines`: workbench scripts need Node 20 or later, and the plugins need Claude Code 2.1.334 or later.
   - `docs-cache`: the docs cache that `workbench-docs` keeps in the plugin's data folder normally refreshes every 24 hours; an old one suggests fetching is failing.
   - `ledger`: setup changes are still recorded while the core plugin is off, or their files are gone; `/workbench:undo` clears them.
4. Mention `info` lines only if the user asks; they mean the check had nothing to look at (a missing file, `claude` not on PATH).
5. Offer to go through a fix together, but only run one if the user explicitly asks for that exact command. If a warning says a file is not valid JSON, tell them which file to check by hand; do not edit it.
