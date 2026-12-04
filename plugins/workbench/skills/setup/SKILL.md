---
name: setup
description: Use when the user wants to set up workbench or asks what it can configure - code-intelligence plugins, the Karpathy guideline skills, the status line, safety deny rules, model routing, CodeGraph and Graphify, per-area memory. Walks through each step, shows the exact changes, and applies only what the user approves.
---

# Workbench setup

Every step is optional and consented. Each one is shown first, applied only after the user says yes, and recorded in a ledger so `/workbench:undo` can put everything back. Never apply a step the user did not approve, and never run a command from a plan without a yes.

The CLI is `workbench-setup <step> [--apply] [--cwd <dir>] [--hq-root <dir>] [--areas <a,b>]`. Without `--apply` it prints a plan as JSON: `writes` (files it would change), `commands` (shell commands it would suggest), `notes`. With `--apply` it performs the `writes` only. It never runs `commands`; you run those yourself, after the user agrees.

## For each step

1. Run `workbench-setup <step>` without `--apply`.
2. Show the user the plan in plain words: which files change and how, which commands would run, and every note.
3. Ask yes or no for this step with AskUserQuestion. Offer "Skip" as the other choice.
4. On yes: run `workbench-setup <step> --apply` (same other flags), then run each confirmed command from the plan, one at a time, and report each result. If a command fails, say so and go on; do not retry in a loop.
5. On no: say it is skipped and move on.

If a plan has no writes and no commands, tell the user what the notes say and go to the next step without asking.

## Order

1. `lsp` - suggests official language-server plugins for the languages in the current project (`--cwd` defaults to the current folder). Commands are `claude plugin install <plugin>@claude-plugins-official`. A language whose server binary is missing only gets a note; tell the user what to install and to run setup again.
2. `karpathy` - installs the Karpathy coding-guidelines skills from their author's marketplace. It writes no files; the plan is a list of commands (add the `karpathy-skills` marketplace by its https address when it is missing, install `andrej-karpathy-skills@karpathy-skills`, and uninstall an old `andrej-karpathy-skills@workbench` copy if there is one). Show them and ask once. If a note says a copy is already installed, tell the user and move on without asking.
3. `statusline` - needs the workbench-hq plugin. Run it without `--hq-root`: it finds the installed `workbench-hq@workbench` itself (from `~/.claude/plugins/installed_plugins.json`). Pass `--hq-root <dir>` only to use a different copy, for example one loaded with `--plugin-dir`. If it reports "install workbench-hq first", tell the user to install it and skip. Tell the user the status line appears from their next session.
   If the plan's notes say a `statusLine` already exists, show it and say applying replaces it (undo restores it). Ask explicitly about replacing it; on no, skip.
4. `deny-rules` - adds deny rules to `~/.claude/settings.json` (secret files and destructive git commands). Existing rules are kept. Show the rules before asking.
5. Routing - there is no script. Show the current values: Explore `${user_config.model_explore}`, general-purpose `${user_config.model_general}`, Plan `${user_config.model_plan}`. Tell the user they can change them in Claude Code with `/plugin`, then workbench, then configure (or the gear in the VS Code extension). These settings are Claude Code's own prompt, so do not edit them yourself.
6. `intel` - installs CodeGraph and Graphify and then the `workbench-intel` plugin. It writes no files; the plan is a list of commands. Show them all and ask once. If a note says CodeGraph is already registered by its own installer, tell the user that Claude Code uses that entry and ignores the plugin's identical `codegraph` server, so there is one connection and nothing to remove; installing `workbench-intel` still adds Graphify.
7. `memory-scaffold` - only if the user asks for it. It needs `--areas a,b` (top-level folders of the git repository) and `--cwd` inside that repository. Ask which areas, run the plan, show the files, ask. Existing files are never overwritten; relay any "Skipped" note.

## At the end

Summarise what was applied, what was skipped, and which commands ran. Say that `/workbench:undo` reverts the file changes (installed plugins and tools are not touched; remove those with `claude plugin uninstall` or their own uninstaller).
