#!/usr/bin/env node
// SessionStart guidance: plain stdout is added to Claude's context. Keep it <= 1500 characters.
// Configured models arrive as CLAUDE_PLUGIN_OPTION_<KEY> env vars; fall back to the defaults.
const pick = (key, dflt) => (process.env[`CLAUDE_PLUGIN_OPTION_${key}`] || '').trim() || dflt;
const explore = pick('MODEL_EXPLORE', 'haiku');
const general = pick('MODEL_GENERAL', 'sonnet');
const plan = pick('MODEL_PLAN', 'opus');
const text = `Workbench guidance (always on)

Delegation
- Before you start a subagent, load the \`delegate\` skill: it fetches current docs and holds the routing table.
- Brief every subagent as if it knew nothing: goal, relevant files, constraints, what to return. It cannot see this conversation.
- For the built-in agent types (general-purpose, Explore, Plan), pass \`model\` and \`effort\` on the Agent call. Pick the cheapest model that can reliably do the task: ${explore} for search, read, summarise; ${general} for implementation, tests, docs; ${plan} for hard debugging, multi-file refactors, design or security review.
- Leave \`model\` off for plugin and custom agents unless the user asks: their definition sets it.
- To continue a finished subagent, use SendMessage instead of starting a new one.
- Keep architecture decisions, ambiguous trade-offs and final verification in this session. Treat a subagent's report as a claim and check what matters.

Phase tagging
- When you create tasks, set \`metadata.phase\` to a short phase name (for example "Research", "Build", "Verify") and work the phases in order. Tasks without a phase land under "Tasks".
`;
process.stdout.write(text);
