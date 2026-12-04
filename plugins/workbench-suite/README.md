# workbench-suite

The bundle of the [workbench marketplace](../../README.md). It has no code of its own: installing it installs `workbench` (guidance, delegate, routing, setup, undo, doctor), `workbench-hq` (the live task and agent panel), `workbench-memory` (handoff notes) and `superpowers@claude-plugins-official`. The Karpathy guideline skills are not a dependency, so an existing install is never duplicated: `/workbench:setup` (step `karpathy`) installs them from their author's marketplace when they are missing. `workbench-intel` is not included because it needs binaries; `/workbench:setup` offers it.

Install with `/plugin marketplace add AbdoTaha15/claude-code-workbench` and `/plugin install workbench-suite@workbench`. Run `/workbench:setup` afterwards, and `/workbench:undo` before uninstalling. To keep only some parts, remove the bundle first; see the repository README.
