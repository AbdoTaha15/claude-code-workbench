// Ledger of `claude` CLI changes made by a profile: ~/.claude/workbench/profile-ledger.json (mode 0600).
// Records commands (and their inverses) only; never a secret value.
import fs from 'node:fs/promises';
import path from 'node:path';
import { LedgerError, workbenchDir, atomicWrite, loadLedger } from '../ledger.mjs';

const ledgerPath = (home) => path.join(workbenchDir(home), 'profile-ledger.json');
const strings = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string');
// The setup-ledger entries a profile's workbench step wrote carry `origin: 'profile'` themselves (ledger.mjs). An
// older `stepEntries` key here is read and ignored, and dropped on the next save.

function validate(l) {
  const bad = (m) => {
    throw new LedgerError(`profile ledger is corrupt: ${m}`);
  };
  if (l === null || typeof l !== 'object' || l.version !== 1 || !Array.isArray(l.entries)) bad('unexpected shape');
  if ('workbenchSteps' in l && !strings(l.workbenchSteps)) bad('workbenchSteps is not a list of names');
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
    if (e?.code === 'ENOENT') return { version: 1, entries: [], workbenchSteps: [] };
    throw e;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new LedgerError(`profile ledger is corrupt: ${e.message}`);
  }
  validate(parsed);
  return { version: 1, entries: parsed.entries, workbenchSteps: parsed.workbenchSteps ?? [] };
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

/** Keep a step name only while a setup-ledger entry marked `origin: 'profile'` or a command entry still uses it. */
export async function pruneSteps(home) {
  const l = await loadProfileLedger(home);
  const setup = await loadLedger(home);
  const used = new Set([...setup.entries.filter((e) => e.origin === 'profile').map((e) => e.step), ...l.entries.map((e) => e.step)]);
  const kept = l.workbenchSteps.filter((s) => used.has(s));
  if (kept.length === l.workbenchSteps.length) return;
  l.workbenchSteps = kept;
  await save(home, l);
}
