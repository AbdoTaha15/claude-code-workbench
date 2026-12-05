---
name: profile
description: Use when the user wants to export this machine's Claude Code setup as a profile, or to see what a profile would change here (diff). Never applies a profile.
---

# Workbench profile

A profile is a JSON file describing a user-wide Claude Code setup: marketplaces, plugins, MCP servers, skills, settings. This skill exports one from this machine and shows what a profile would change. It never applies one.

The CLI is `workbench-profile`, run through the Bash tool like the other workbench scripts. Never run it with `apply` or `undo` from this skill.

Invoked as `/workbench:profile export [file]` or `/workbench:profile diff [source]`.

## export

1. Pick the file: the one the user named, or ask where to write it (for example `profile.json` in their profile repo).
2. Run `workbench-profile export --out <file>`. If it exits 2 with "exists; pass --force to replace it", ask the user before re-running with `--force`.
3. Show what it prints:
   - the dropped items: settings and MCP servers that hold a path from this machine, and MCP servers whose `args` look like they hold a secret (a value after an option such as `--api-key` or `--token`, a `NAME=value` with such a name, or `Bearer ...`), so they were left out;
   - the notes. If skills were exported, tell the user to copy those folders into their profile repo next to the file. A note names each MCP server whose `url` lost its credentials or query string, and each marketplace URL that lost its credentials.
4. Say what export does and does not catch. MCP `env` and header values became `${NAME}` placeholders, which must be set as environment variables wherever the profile is applied; credentials and query strings are cut from URLs; servers with secret-looking `args` are dropped. Anything else in an MCP server's `command`, `args` and `url` is copied as it is, so a secret in an unusual form can still be there. Settings such as `env`, `apiKeyHelper`, `hooks`, `statusLine` and `permissions.allow` are left out on purpose.
5. Tell the user to read the file, the MCP servers' `command`, `args` and `url` above all, before committing or sharing it.

## diff

1. The source is a profile file or folder the user gave. With no source, use the default profile: run `workbench-profile plan` without `--profile`.
2. With a source, run `workbench-profile plan --profile <source>`. This only reads; nothing is changed.
3. Explain the plan in plain words: what is `present` already, what would be added or replaced (old and new values for settings), and what is `skip` and why (for example an MCP server whose secret variable is not set).

## Applying

Applying a profile is done from a terminal with the bootstrap command, never inside a session. Tell the user that, and do not run `apply` for them, even if they ask. Undo is the same: it is run from a terminal.
