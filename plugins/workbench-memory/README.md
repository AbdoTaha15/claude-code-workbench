# workbench-memory

Handoff notes: "where I stopped, what is next, what is open", per project, injected when you start the next session. Part of the [workbench marketplace](../../README.md); install with `/plugin install workbench-memory@workbench` (the bundle `workbench-suite` includes it). It works on its own and needs Claude Code 2.1.334 or later.

It sits on top of Claude Code's official auto memory, which stays the place for durable facts. Notes are short-lived hand-off context. This plugin is a mod (code running inside Claude Code with your permissions); it makes no network requests of its own; its only model call is the Haiku summary on compaction (made through Claude Code, with your login).

## How it works

**Writing.**
- Rolling note: after each completed turn of the main conversation the mod rewrites `latest.md` from what it saw: your last prompt (first 300 characters), the open tasks by phase, files edited this session, the git branch and a timestamp. It is a plain file write with no model call, and it rewrites only when the content changed. Nothing is lost on exit or `/clear`.
- Summary on compaction: when the conversation is compacted, one Haiku call turns the recent messages plus the rolling note into a note of at most 1,200 characters. If it fails or times out, the rolling note stands.
- Manual: `/workbench-memory:handoff` has Claude write the note with the main model and save it with `workbench-handoff`. This also works where mods do not run.

Notes live in the plugin's data folder (`${CLAUDE_PLUGIN_DATA}/handoff/<project>/`), never in your project. The newest 10 per project are kept. Every note is scrubbed for common secret patterns (API keys and tokens, including GitHub fine-grained tokens, `key=value` pairs and JSON `"password"`/`"secret"`/`"token"`/`"api_key"` values, Bearer authorization headers, private-key blocks) before it is cut and written.

**Reading.** A SessionStart hook (matcher `startup` only; `/resume` already restores the conversation) injects the newest note for the current project if it is less than 7 days old, capped at 1,200 characters. That is separate from the core plugin's guidance budget.

## Project shared memory

`/workbench:setup` (step `memory-scaffold`, only when you ask) can scaffold `.claude/memory/<area>/MEMORY.md` indexes and path-scoped `.claude/rules/memory-<area>.md` reminders in a repository. It never overwrites an existing file.

## Limits

- Scripts need Node.js 20 or later; without it the injection hook fails to launch (a non-blocking hook error) and no note is injected.
- Two sessions in the same project write the rolling note last-writer-wins.
- Plugins with `bin/` folders are not available on claude.ai or Cowork; this plugin targets the CLI, Desktop and VS Code.

## Tests

`claude plugin test plugins/workbench-memory` for the mod; `node --test plugins/workbench-memory/test/*.test.mjs` for the note core and the injection hook.
