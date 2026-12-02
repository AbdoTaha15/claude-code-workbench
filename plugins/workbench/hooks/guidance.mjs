#!/usr/bin/env node
// SessionStart guidance: plain stdout is added to Claude's context. Keep it <= 1500 characters.
const text = `Workbench guidance (always on)

Delegation
- Before you start a subagent, load the \`delegate\` skill: it fetches current docs and holds the routing table.
- Brief every subagent as if it knew nothing: goal, relevant files, constraints, what to return. It cannot see this conversation.
- Pass \`model\` and \`effort\` on every Agent call. Pick the cheapest model that can reliably do the task: haiku for search, read, summarise; sonnet for implementation, tests, docs; opus for hard debugging, multi-file refactors, design or security review.
- To continue a finished subagent, use SendMessage instead of starting a new one.
- Keep architecture decisions, ambiguous trade-offs and final verification in this session. Treat a subagent's report as a claim and check what matters.

Phase tagging
- When you create tasks, set \`metadata.phase\` to a short phase name (for example "Research", "Build", "Verify") and work the phases in order. Tasks without a phase land under "Tasks".
`;
process.stdout.write(text);
