// Undo what a profile apply recorded: inverse `claude` commands (profile ledger, newest first), then the file and
// settings changes in the setup ledger that the profile made. Entries /workbench:setup recorded itself stay.
import fs from 'node:fs/promises';
import path from 'node:path';
import { runClaude } from './claude.mjs';
import { loadProfileLedger, pruneSteps, removeEntry } from './profile-ledger.mjs';
import { undoAll } from '../ledger.mjs';

export const NOT_UNDONE =
  'Not undone: Claude Code and plugin version updates, Node installs, PATH entries, shell lines, global tools, plugins installed as dependencies of a profile plugin, an MCP server the profile replaced (the old config is not kept).';

const firstLine = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean);
const claudeLine = (args) => `claude ${args.join(' ')}`;

/** What undo would do. Nothing is changed. A corrupt ledger throws LedgerError. */
export async function planUndo(home) {
  const pl = await loadProfileLedger(home);
  // an entry is the profile's when its step says so, or when a profile-applied workbench step wrote it (its mark)
  const only = (e) => e.step.startsWith('profile:') || e.origin === 'profile';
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

/** After a skill file the profile created is removed: remove the folders it leaves empty, up to ~/.claude/skills (kept). */
async function removeEmptySkillFolders(home, reverted) {
  const root = path.resolve(home, '.claude', 'skills');
  const dirs = new Set(reverted.filter((e) => e.step === 'profile:skills' && e.kind === 'file' && !e.existed).map((e) => path.dirname(path.resolve(e.file))));
  // deepest first, so a parent is tried after its children
  for (const start of [...dirs].sort((a, b) => b.length - a.length)) {
    for (let d = start; d.startsWith(root + path.sep); d = path.dirname(d)) {
      try {
        await fs.rmdir(d); // only succeeds when empty
      } catch {
        break;
      }
    }
  }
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
  await removeEmptySkillFolders(home, u.reverted);
  // forget the step names nothing of the profile's uses any more; a skipped entry keeps its name
  try {
    await pruneSteps(home);
  } catch (err) {
    res.warnings.push(`could not update the profile ledger: ${err.message}`);
  }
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
