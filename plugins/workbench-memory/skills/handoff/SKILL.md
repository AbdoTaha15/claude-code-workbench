---
name: handoff
description: Write a handoff note now so the next session in this project picks up where this one stopped (last prompt, open tasks by phase, files edited, branch). Use when the user asks for a handoff or wants to save where things stand before ending the session or running /clear.
allowed-tools: Bash(workbench-handoff *)
---

# Handoff

Write a short note for the next Claude Code session in this project. The next session started here within 7 days gets the newest note in its context automatically.

## Step 1: gather

- **Last prompt**: what the user last asked for, in their words, shortened.
- **Open tasks**: the tasks that are not completed, grouped by their phase (`metadata.phase`; "Tasks" when there is none). Check the task list if this session used one.
- **Files edited**: the files this session changed, newest first, at most 15, relative to the project where possible.
- **Branch**: run `git branch --show-current` if this is a git repository; otherwise write `(none)`.

## Step 2: write the note

At most 1,200 characters. Markdown, these four sections in this order, nothing else:

```
## Last prompt
<one or two lines>

## Open tasks
### <phase>
- <task> (in progress|pending)

## Files edited
- <path>

## Branch
<branch or (none)>
```

Never copy a secret, token, password or key into the note. Write `[redacted]` in its place. The helper scrubs the note again and cuts it to 1,200 characters.

## Step 3: save it

Run this in Bash, with the note between the markers:

```
workbench-handoff --data "${CLAUDE_PLUGIN_DATA}" --project "${CLAUDE_PROJECT_DIR}" <<'HANDOFF'
<the note>
HANDOFF
```

It writes `handoff/<project>/<timestamp>.md` in this plugin's data folder (never in the project), keeps the newest 10 notes for the project, and prints the file's path. Tell the user the path. If it prints nothing, its stderr says why: report that and stop. Do not write the file another way.
