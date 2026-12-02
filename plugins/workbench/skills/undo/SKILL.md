---
name: undo
description: Use when the user wants to undo, revert or remove what workbench setup changed. Shows the recorded changes, asks, then restores the files.
---

# Workbench undo

Reverts the file changes that `/workbench:setup` recorded in its ledger. It does not uninstall plugins or tools that setup's commands installed.

1. Run `workbench-undo` (no flags). It prints, newest first, each recorded change: the file, the settings key if any, and how it would be undone. Nothing is changed yet.
   - If it prints an empty plan, tell the user there is nothing to undo and stop.
   - If it reports a problem with the ledger on stderr ("nothing reverted"), show that message and stop; do not edit the ledger by hand.
2. Show the user the list in plain words and ask yes or no with AskUserQuestion.
3. On yes, run `workbench-undo --apply`. Report what was reverted.
4. If some entries are listed under `skipped`, say why (for example a file was edited after setup, a setting such as `statusLine` was changed after setup ("changed since setup"), or a settings file is no longer valid JSON). Those files were left as they are and stay in the ledger; tell the user which files to check by hand, and that running undo again after they fix it will retry.
5. Mention that empty folders setup created (for example `.claude/memory/<area>/`) may remain and can be deleted by hand.
