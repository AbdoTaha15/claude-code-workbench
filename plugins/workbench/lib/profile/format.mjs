// Turns a plan or an apply report into text for the owner, and hides secrets first. Pure; no I/O.
// Secrets can sit in an `mcp add-json` op's stdin (`input`) and in settings that hold credentials (`env`, `apiKeyHelper`).

export const REDACTED = '<redacted>';

const isSecretPath = (p) => typeof p === 'string' && (p === '/env' || p === '/apiKeyHelper' || p.startsWith('/env/'));

function redactOp(op) {
  if (op.kind === 'claude' && op.input !== undefined) return { ...op, input: REDACTED };
  if (op.kind === 'json' && isSecretPath(op.pointer)) return { ...op, value: REDACTED };
  return op;
}

const redactReplace = (r) => (isSecretPath(r.path) ? { ...r, from: REDACTED, to: REDACTED } : r);
const appendsSecret = (it) => (it.ops ?? []).some((op) => op.kind === 'json' && isSecretPath(op.pointer));

/** A copy of an item with every secret-bearing value replaced by "<redacted>". */
export function redactItem(it) {
  return {
    ...it,
    ...(it.ops ? { ops: it.ops.map(redactOp) } : {}),
    ...(it.actual ? { actual: it.actual.map(redactOp) } : {}),
    ...(it.replaces ? { replaces: it.replaces.map(redactReplace) } : {}),
    ...(it.appends && appendsSecret(it) ? { appends: [REDACTED] } : {}),
  };
}

export const redactPlan = (plan) => ({ ...plan, items: plan.items.map(redactItem) });

export const redactResult = (r) => ({
  ...r,
  applied: r.applied.map(redactItem),
  skipped: r.skipped.map(redactItem),
  failed: r.failed.map((f) => ({ ...f, item: redactItem(f.item) })),
});

/** How many items the plan would change (add or update). */
export const countChanges = (plan) => plan.items.filter((i) => i.action === 'add' || i.action === 'update').length;

// ---- text ----

const shown = (v) => {
  if (v === null || v === undefined) return '(none)';
  if (v === REDACTED) return REDACTED;
  const s = JSON.stringify(v);
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
};
const firstLine = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The detail lines under an item (what it replaces, why it is skipped). */
function detailLines(it) {
  const out = [];
  if (it.action === 'skip' && it.reason) out.push(`reason: ${it.reason}`);
  else if (it.reason) out.push(it.reason);
  if (it.appends?.length) out.push(`adds: ${it.appends.map(shown).join(', ')}`);
  if (it.section === 'mcpServers' && it.replaces?.length) out.push(`changed: ${it.replaces.map((r) => r.path).join(', ')}`);
  else
    for (const r of it.replaces ?? []) {
      const tag = r.from === null || r.from === undefined ? '' : '  (replaces your value)';
      out.push(`${r.path}: ${shown(r.from)} → ${shown(r.to)}${tag}`);
    }
  return out;
}

const itemLines = (it, label = it.action) => [`  ${label.padEnd(9)}${it.id}`, ...detailLines(it).map((l) => `           ${l}`)];

/** One line for an op a step actually ran; never a value. */
function describeOp(op) {
  if (op.kind === 'claude') return `claude ${op.args.join(' ')}`;
  if (op.kind === 'node') return op.command.join(' ');
  if (op.kind === 'json') return `${op.mode === 'append-unique' ? 'append to' : 'set'} ${op.pointer} in ${op.file}`;
  if (op.kind === 'file') return `write ${op.file}`;
  return op.kind;
}

/** Report lines for an applied item: its notes and, for a workbench step, what it actually did. */
const resultLines = (it) => [
  ...itemLines(it, 'applied'),
  ...(it.notes ?? []).map((n) => `           note: ${firstLine(n)}`),
  ...(it.actual ?? []).map((op) => `           did: ${describeOp(op)}`),
];

function bySection(items) {
  const groups = new Map();
  for (const it of items) groups.set(it.section, [...(groups.get(it.section) ?? []), it]);
  return groups;
}

/** The plan for the owner, grouped by section. */
export function formatPlan(plan) {
  const { items, updateChecks = [] } = redactPlan(plan);
  const lines = [];
  for (const [section, group] of bySection(items)) {
    const n = (a) => group.filter((i) => i.action === a).length;
    const present = n('present');
    lines.push(`${section} (${n('add')} add, ${n('update')} update, ${n('skip')} skip${present ? `, ${present} present` : ''})`);
    for (const it of group) lines.push(...itemLines(it));
    lines.push('');
  }
  lines.push(`Update checks: ${updateChecks.length}`);
  for (const c of updateChecks) lines.push(`  claude ${c.args.join(' ')}`);
  const changes = countChanges(plan);
  lines.push('', changes ? `${plural(changes, 'change')} to apply.` : 'Nothing to change.');
  return lines.join('\n');
}

/** The report after applying: counts, each failure on one line, then the update checks. */
export function formatReport(result) {
  const r = redactResult(result);
  const lines = [`Applied: ${r.applied.length}, skipped: ${r.skipped.length}, failed: ${r.failed.length}`];
  for (const it of r.applied) lines.push(...resultLines(it));
  for (const it of r.skipped) lines.push(...itemLines(it, 'skipped'));
  const restore = (f) =>
    f.restored === true ? ' (restored the previous server)' : f.restored === false ? ' (the previous server was removed and could not be put back; add it again by hand)' : '';
  for (const f of r.failed) lines.push(`  failed  ${f.item.id}: ${firstLine(f.error)}${restore(f)}`);
  const bad = r.checks.filter((c) => !c.ok);
  lines.push('', `Update checks: ${r.checks.length - bad.length} ok, ${bad.length} failed`);
  for (const c of bad) lines.push(`  failed  ${c.args.join(' ')}: ${firstLine(c.error)}`);
  return lines.join('\n');
}
