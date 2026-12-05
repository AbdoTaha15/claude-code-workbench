// Ledger of `claude` CLI changes made by a profile: ~/.claude/workbench/profile-ledger.json (mode 0600).
// Records commands (and their inverses) only; never a secret value.
import fs from 'node:fs/promises';
import path from 'node:path';
import { LedgerError, workbenchDir, atomicWrite } from '../ledger.mjs';

const ledgerPath = (home) => path.join(workbenchDir(home), 'profile-ledger.json');
const strings = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string');

// A setup-ledger entry written by a workbench step of a profile: { kind, step, file, pointer }; pointer is null for files.
const validIdentity = (x) =>
  x !== null && typeof x === 'object' && (x.kind === 'json' || x.kind === 'file') && typeof x.step === 'string' && typeof x.file === 'string' && (x.kind === 'json' ? typeof x.pointer === 'string' : x.pointer === null);
const identity = ({ kind, step, file, pointer }) => ({ kind, step, file, pointer: kind === 'json' ? pointer : null });
export const sameIdentity = (a, b) => a.kind === b.kind && a.step === b.step && a.file === b.file && (a.pointer ?? null) === (b.pointer ?? null);

function validate(l) {
  const bad = (m) => {
    throw new LedgerError(`profile ledger is corrupt: ${m}`);
  };
  if (l === null || typeof l !== 'object' || l.version !== 1 || !Array.isArray(l.entries)) bad('unexpected shape');
  if ('workbenchSteps' in l && !strings(l.workbenchSteps)) bad('workbenchSteps is not a list of names');
  if ('stepEntries' in l && !(Array.isArray(l.stepEntries) && l.stepEntries.every(validIdentity))) bad('stepEntries is not a list of entry identities');
  l.entries.forEach((e, i) => {
    if (e === null || typeof e !== 'object') bad(`entry ${i} is not an object`);
    if (typeof e.id !== 'string' || typeof e.section !== 'string') bad(`entry ${i} has no id or section`);
    if ('step' in e && typeof e.step !== 'string') bad(`entry ${i} has a bad step`);
    if (!strings(e.command) || e.command.length === 0) bad(`entry ${i} has no command`);
    if (e.inverse !== null && !(strings(e.inverse) && e.inverse.length > 0)) bad(`entry ${i} has a bad inverse`);
    if (typeof e.at !== 'string') bad(`entry ${i} has no timestamp`);
  });
  return l;
}

export async function loadProfileLedger(home) {
  let raw;
  try {
    raw = await fs.readFile(ledgerPath(home), 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return { version: 1, entries: [], workbenchSteps: [], stepEntries: [] };
    throw e;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new LedgerError(`profile ledger is corrupt: ${e.message}`);
  }
  validate(parsed);
  return { version: 1, entries: parsed.entries, workbenchSteps: parsed.workbenchSteps ?? [], stepEntries: parsed.stepEntries ?? [] };
}

const save = (home, l) => atomicWrite(ledgerPath(home), JSON.stringify(l, null, 2) + '\n', 0o600);

export async function recordCommand(home, { id, section, step, command, inverse }) {
  const l = await loadProfileLedger(home);
  const entry = { id, section, ...(step === undefined ? {} : { step }), command, inverse: inverse ?? null, at: new Date().toISOString() };
  l.entries.push(entry);
  validate(l);
  await save(home, l);
}

export async function removeEntry(home, entry) {
  const l = await loadProfileLedger(home);
  const same = (e) => e.id === entry.id && e.at === entry.at && JSON.stringify(e.command) === JSON.stringify(entry.command);
  const i = l.entries.findIndex(same);
  if (i < 0) return;
  l.entries.splice(i, 1);
  await save(home, l);
}

export async function recordStep(home, step) {
  const l = await loadProfileLedger(home);
  if (l.workbenchSteps.includes(step)) return;
  l.workbenchSteps.push(step);
  await save(home, l);
}

/** Note that a profile's workbench step wrote this setup-ledger entry, so undo may revert it. Unique by all four fields. */
export async function recordStepEntry(home, entry) {
  const id = identity(entry);
  const l = await loadProfileLedger(home);
  if (l.stepEntries.some((x) => sameIdentity(x, id))) return;
  l.stepEntries.push(id);
  validate(l);
  await save(home, l);
}

/** Forget these identities; then forget each step name that no remaining step entry or command entry uses. */
export async function removeStepEntries(home, identities) {
  const l = await loadProfileLedger(home);
  l.stepEntries = l.stepEntries.filter((x) => !identities.some((i) => sameIdentity(x, i)));
  const used = new Set([...l.stepEntries.map((x) => x.step), ...l.entries.map((e) => e.step)]);
  l.workbenchSteps = l.workbenchSteps.filter((s) => used.has(s));
  await save(home, l);
}
