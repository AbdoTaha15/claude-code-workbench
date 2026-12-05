// Undo what a profile apply recorded: inverse `claude` commands (profile ledger, newest first), then the file and
// settings changes in the setup ledger that the profile made. Entries /workbench:setup recorded itself stay.
import { runClaude } from './claude.mjs';
import { loadProfileLedger, removeEntry, removeStepEntries, sameIdentity } from './profile-ledger.mjs';
import { undoAll } from '../ledger.mjs';

export const NOT_UNDONE = 'Not undone: Claude Code and plugin version updates, Node installs, PATH entries, shell lines, global tools.';

const firstLine = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean);
const claudeLine = (args) => `claude ${args.join(' ')}`;

/** What undo would do. Nothing is changed. A corrupt ledger throws LedgerError. */
export async function planUndo(home) {
  const pl = await loadProfileLedger(home);
  // an entry is the profile's when its step says so, or when a profile-applied workbench step wrote exactly it
  const only = (e) => (typeof e.step === 'string' && e.step.startsWith('profile:')) || pl.stepEntries.some((i) => sameIdentity(i, e));
  const { plan } = await undoAll(home, { apply: false, only });
  return { commands: pl.entries.filter((e) => e.inverse).reverse(), changes: plan, only };
}

export const countUndo = (p) => p.commands.length + p.changes.length;

const describeChange = (e) =>
  e.kind === 'json' ? `put back ${e.pointer} in ${e.file}` : e.existed ? `restore ${e.file}` : `remove ${e.file}`;

/** The plan as text. Shows inverse commands and the place of each change, never a stored value. */
export function formatUndoPlan(p) {
  const lines = ['Undo plan:'];
  for (const e of p.commands) lines.push(`  ${claudeLine(e.inverse)}   (${e.id})`);
  for (const e of p.changes) lines.push(`  ${describeChange(e)}   (${e.step})`);
  return lines.join('\n');
}

/** Run the plan. Returns { reverted, failed, skipped, warnings }; a failing item is reported and kept, never thrown. */
export async function runUndo(p, { home, env = process.env, bin } = {}) {
  const res = { reverted: [], failed: [], skipped: [], warnings: [] };
  for (const e of p.commands) {
    let r;
    try {
      r = runClaude(e.inverse, { bin, env });
    } catch (err) {
      r = { ok: false, status: 1, stderr: err.message };
    }
    if (r.ok) {
      await removeEntry(home, e);
      res.reverted.push(claudeLine(e.inverse));
    } else {
      res.failed.push({ what: claudeLine(e.inverse), error: firstLine(r.stderr) ?? `exited with status ${r.status}` });
    }
  }
  const u = await undoAll(home, { apply: true, only: p.only });
  for (const e of u.reverted) res.reverted.push(describeChange(e));
  for (const s of u.skipped) res.skipped.push({ what: describeChange(s.entry), reason: firstLine(s.reason) ?? 'could not be reverted' });
  res.warnings.push(...u.warnings);
  // forget the step records of what is gone; a skipped entry keeps its record so a re-run still finds it
  const gone = u.reverted.filter((e) => !u.skipped.some((s) => sameIdentity(s.entry, e)));
  await removeStepEntries(home, gone);
  return res;
}

export function formatUndoReport(r) {
  const lines = [`Undone: ${r.reverted.length}, failed: ${r.failed.length}, skipped: ${r.skipped.length}`];
  for (const w of r.reverted) lines.push(`  undone  ${w}`);
  for (const f of r.failed) lines.push(`  failed  ${f.what}: ${f.error}`);
  for (const s of r.skipped) lines.push(`  skipped ${s.what}: ${s.reason}`);
  for (const w of r.warnings) lines.push(`  warning ${firstLine(w)}`);
  lines.push('', NOT_UNDONE);
  return lines.join('\n');
}
