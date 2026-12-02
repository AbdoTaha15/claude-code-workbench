---
name: delegate
description: Use before starting any subagent or Agent tool call, and when choosing a model or effort for delegated work. Checks the current Claude Code sub-agent and model docs, then gives the routing table and brief rules for delegating cheaply and correctly.
---

# Delegate

Start every built-in subagent with an explicit model and effort, and every subagent with a self-contained brief. This skill gives the current facts and the defaults.

## Step 1: check the current docs

Run this first, in Bash:

```
workbench-docs --cache-dir "${CLAUDE_PLUGIN_DATA}/docs" sub-agents model-config
```

It refreshes both pages (cached for 24 hours) and prints, per page, a status line `=== <page> · fresh|cached|STALE|unavailable ===`, the path of the cached file and the page's headings with line numbers. It never prints whole pages: the output stays under 8,000 characters.

Then read only what you need, either way:

- Run it again with `--grep` for the parameter in question, for example `workbench-docs --cache-dir "${CLAUDE_PLUGIN_DATA}/docs" --grep effort sub-agents`, `--grep model` or `--grep 'permissionMode|maxTurns'` for frontmatter fields. It prints the matching lines with 2 lines of context, also capped at 8,000 characters. The pattern is a case-insensitive regular expression.
- Or use the Grep tool, or Read with an offset from the headings list, on the cached file the status line names.

Look up what you are about to set: model aliases, effort levels, the Agent tool's parameters, subagent frontmatter fields, and environment variables such as `CLAUDE_CODE_SUBAGENT_MODEL`.

- Trust the docs over your memory. These details change between releases.
- `cached` is fine. `STALE` means the fetch failed and an old copy is used: use it, and say so if a detail matters. `unavailable` means no copy exists: continue with the defaults below and mark anything uncertain as such. `not cached` means no cache folder was available: the headings and `--grep` output still work, but there is no file to Grep.
- Do not stop or retry in a loop because the fetch failed. The script always exits 0.

## Step 2: pick model and effort

The model column is the user's configuration. Use these values unless the user said otherwise for this task.

| Agent type / work | Model | Effort |
|---|---|---|
| `Explore`; search, read, summarise, collect | `${user_config.model_explore}` | low to medium |
| `general-purpose`; implementation, tests, docs | `${user_config.model_general}` | medium to high |
| `Plan`; hard debugging, multi-file refactors, design or security review | `${user_config.model_plan}` | high |
| This (lead) session | leave untouched | leave untouched |

Rules:
- For the built-in agent types (`general-purpose`, `Explore`, `Plan`), pass `model` and `effort` on the Agent call, even when a hook would set the model for you. Effort is never set automatically. Omitting `model` on a built-in type runs the subagent on the lead's model unless an env override or the routing hook sets one.
- Plugin and custom agents keep the model in their own definition. Leave `model` off for them unless the user asks for a specific model.
- Choose the cheapest model that can reliably do the task. Move up one tier when the work needs judgement across many files or the cost of a wrong answer is high. Move down when the task is mechanical.
- An explicit `model` on the call always wins. A `CLAUDE_CODE_SUBAGENT_MODEL` environment variable overrides routing. If a subagent runs on an unexpected model, check for that variable and tell the user instead of working around it.

## Step 3: write the brief

The subagent sees only your prompt, never this conversation.

1. Goal: one sentence on the outcome, and why it matters.
2. Context: file paths, symbols, commands, and what you already tried or ruled out.
3. Scope: what to touch, what to leave alone, whether it may edit files.
4. Return format: what the report must contain (paths, findings, test output) and a length limit.
5. Definition of done: the check that proves it worked.

Do not delegate what you can do in a few tool calls, or a decision that is yours to make. Run independent subagents in parallel in one message. Use worktree isolation when parallel agents edit files that could conflict.

## Step 4: continue, then verify

- To follow up with a subagent that has finished, use SendMessage with its ID. It keeps its context, model and effort. A new Agent call starts from nothing.
- Do not continue an agent that was started on the wrong model for cheap work. Start a new one.
- A subagent's report is a claim. Check the important parts yourself before telling the user it is done.
- When you report back, list each subagent used: task, model, effort, and whether you accepted its result.

## Tasks and phases

When you create tasks, set `metadata.phase` to a short phase name and work the phases in order.
