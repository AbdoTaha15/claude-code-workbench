// Setup ledger: every file change setup makes is recorded here first, so /workbench:undo can put it back.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { applyChange, revertChange, parseSettings, serializeSettings, SettingsError } from './settings-json.mjs';

export class LedgerError extends Error {}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export const workbenchDir = (home) => path.join(home, '.claude', 'workbench');
const ledgerPath = (home) => path.join(workbenchDir(home), 'ledger.json');

const enoent = (e) => e?.code === 'ENOENT';

/** Write via a temp file in the same directory plus rename. Follows a symlinked target instead of replacing it. */
export async function atomicWrite(file, data, mode) {
  let target = file;
  try {
    target = await fs.realpath(file);
  } catch {}
  const dir = path.dirname(target);
  await fs.mkdir(dir, { recursive: true });
  let m = mode;
  if (m == null) {
    try {
      m = (await fs.stat(target)).mode & 0o777;
    } catch {
      m = 0o644;
    }
  }
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    await fs.writeFile(tmp, data, { mode: m });
    await fs.chmod(tmp, m);
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

async function readIfExists(file) {
  try {
    return await fs.readFile(file);
  } catch (e) {
    if (enoent(e)) return null;
    throw e;
  }
}

function validate(ledger) {
  const bad = (m) => {
    throw new LedgerError(`ledger is corrupt: ${m}`);
  };
  if (ledger === null || typeof ledger !== 'object' || ledger.version !== 1 || !Array.isArray(ledger.entries)) {
    bad('unexpected shape');
  }
  ledger.entries.forEach((e, i) => {
    const at = `entry ${i}`;
    if (e === null || typeof e !== 'object') bad(`${at} is not an object`);
    if (typeof e.step !== 'string') bad(`${at} has no step`);
    if (typeof e.file !== 'string' || !path.isAbsolute(e.file)) bad(`${at} has no absolute file path`);
    if (typeof e.existed !== 'boolean') bad(`${at} has no "existed"`);
    if ('origin' in e && typeof e.origin !== 'string') bad(`${at} has a bad origin`);
    if (e.kind === 'json') {
      if (typeof e.pointer !== 'string' || !e.pointer.startsWith('/')) bad(`${at} has a bad pointer`);
      if (e.mode !== 'set' && e.mode !== 'append-unique') bad(`${at} has a bad mode`);
      if (typeof e.fileExisted !== 'boolean') bad(`${at} has no "fileExisted"`);
      if (e.mode === 'append-unique' && !Array.isArray(e.added)) bad(`${at} has no "added" list`);
      if (e.mode === 'set' && e.existed && !('previous' in e)) bad(`${at} has no "previous"`);
    } else if (e.kind === 'file') {
      if (e.existed && typeof e.previous !== 'string') bad(`${at} has no previous content`);
      if (typeof e.sha256 !== 'string') bad(`${at} has no "sha256"`);
    } else bad(`${at} has unknown kind`);
  });
  return ledger;
}

export async function loadLedger(home) {
  const raw = await readIfExists(ledgerPath(home));
  if (raw === null) return { version: 1, entries: [] };
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    throw new LedgerError(`ledger is corrupt: ${e.message}`);
  }
  return validate(parsed);
}

const saveLedger = (home, ledger) => atomicWrite(ledgerPath(home), JSON.stringify(ledger, null, 2) + '\n', 0o600);

/** `{ origin }` when one is given, else nothing: entries without an origin look exactly as before. */
const originOf = (origin) => (origin === undefined ? {} : { origin });

/**
 * Record a change to one JSON pointer of a settings-style file, then write the file. Returns whether it did.
 * mode 'set': replace the value. mode 'append-unique': value is an array; only values not already present are added.
 * `origin` (optional) marks who made the change, in the same entry: workbench-profile passes 'profile'.
 */
export async function recordAndWriteJson(home, { step, file, pointer, value, mode, origin }) {
  file = path.resolve(file);
  const raw = await readIfExists(file);
  let parsed;
  try {
    parsed = raw === null ? { doc: {}, indent: 2, trailingNewline: true } : parseSettings(raw.toString('utf8'));
  } catch (e) {
    if (e instanceof SettingsError) throw new SettingsError(`${file}: ${e.message}`);
    throw e;
  }
  const ledger = await loadLedger(home);
  const change = applyChange(parsed.doc, { pointer, value, mode });
  if (change === null) return false; // already in the requested state: nothing to record, nothing to write
  ledger.entries.push({ kind: 'json', step, file, pointer, mode, fileExisted: raw !== null, ...change, ...originOf(origin) });
  await saveLedger(home, ledger);
  await atomicWrite(file, serializeSettings(parsed.doc, parsed), undefined);
  return true;
}

/**
 * Record the previous content (or absence) of `file`, then write `content`. A file that already holds exactly
 * `content` (and is executable when asked) is left alone and not recorded: undo must not "restore" it.
 * Returns whether it wrote. `origin` as for recordAndWriteJson.
 */
export async function recordAndWriteFile(home, { step, file, content, executable = false, origin }) {
  file = path.resolve(file);
  const raw = await readIfExists(file);
  if (raw !== null && raw.equals(Buffer.from(content))) {
    if (!executable || (await fs.stat(file)).mode & 0o100) return false;
  }
  const entry = { kind: 'file', step, file, existed: raw !== null, sha256: sha256(Buffer.from(content)), ...originOf(origin) };
  let mode;
  if (raw !== null) {
    const utf8 = raw.toString('utf8');
    const lossless = Buffer.from(utf8, 'utf8').equals(raw);
    entry.encoding = lossless ? 'utf8' : 'base64';
    entry.previous = lossless ? utf8 : raw.toString('base64');
    entry.previousMode = (await fs.stat(file)).mode & 0o777;
    mode = executable ? entry.previousMode | 0o111 : entry.previousMode;
  } else {
    mode = executable ? 0o755 : 0o644;
  }
  const ledger = await loadLedger(home);
  ledger.entries.push(entry);
  await saveLedger(home, ledger);
  await atomicWrite(file, content, mode);
  return true;
}

async function revertEntry(e) {
  if (e.kind === 'file') {
    const cur = await readIfExists(e.file);
    if (cur === null) return; // already gone (or never written)
    const previous = e.existed ? Buffer.from(e.previous, e.encoding === 'base64' ? 'base64' : 'utf8') : null;
    // Only touch the file if it still holds what setup wrote (or still holds the old content: the write never happened).
    if (sha256(cur) !== e.sha256 && !(previous && cur.equals(previous))) throw new Error('modified since setup');
    if (e.existed) {
      await atomicWrite(e.file, Buffer.from(e.previous, e.encoding === 'base64' ? 'base64' : 'utf8'), e.previousMode);
    } else {
      await fs.rm(e.file, { force: true });
    }
    return;
  }
  const raw = await readIfExists(e.file);
  if (raw === null) return; // already gone (or the write never happened): nothing to put back
  const parsed = parseSettings(raw.toString('utf8'));
  revertChange(parsed.doc, e);
  if (!e.fileExisted && Object.keys(parsed.doc).length === 0) await fs.rm(e.file, { force: true });
  else await atomicWrite(e.file, serializeSettings(parsed.doc, parsed), undefined);
}

/**
 * Revert every recorded change, newest first. Without apply nothing is touched and `plan` lists what would be.
 * A corrupt ledger throws before anything is reverted. An entry that cannot be reverted (for example its file
 * is no longer valid JSON, or a plain file was edited after setup) is reported in `skipped` and stays in the ledger.
 * The ledger is rewritten after each revert; problems after that point come back in `warnings`, not as a throw.
 */
export async function undoAll(home, { apply, only } = {}) {
  const ledger = await loadLedger(home);
  const plan = [...ledger.entries].reverse().filter((e) => !only || only(e));
  if (!apply) return { reverted: [], skipped: [], plan, warnings: [] };
  const reverted = [];
  const skipped = [];
  const warnings = [];
  let remaining = [...ledger.entries];
  const persist = async () => {
    try {
      await saveLedger(home, { ...ledger, entries: remaining });
    } catch (e) {
      warnings.push(`could not update the ledger: ${e.message}`);
    }
  };
  for (const entry of plan) {
    try {
      await revertEntry(entry);
      reverted.push(entry);
      remaining = remaining.filter((x) => x !== entry);
      await persist(); // a re-run must not replay what is already reverted
    } catch (e) {
      skipped.push({ entry, reason: e.message });
    }
  }
  if (only) {
    // a filtered undo leaves the folder alone (the profile ledger lives there); drop only an emptied setup ledger
    if (skipped.length === 0 && remaining.length === 0) await fs.rm(ledgerPath(home), { force: true }).catch(() => {});
  } else if (skipped.length === 0) {
    const dir = workbenchDir(home);
    const keep = new Set(reverted.filter((e) => e.kind === 'file' && e.existed).map((e) => path.resolve(e.file)));
    try {
      // remove only what setup owns; a restored pre-existing file and other tools' files (profile ledger) stay
      for (const f of [ledgerPath(home), path.join(dir, 'hq-root'), path.join(dir, 'statusline.sh')]) {
        if (!keep.has(path.resolve(f))) await fs.rm(f, { force: true });
      }
      await fs.rmdir(dir).catch((e) => {
        if (e.code !== 'ENOTEMPTY' && e.code !== 'ENOENT') throw e;
      });
    } catch (e) {
      warnings.push(`could not remove ${dir}: ${e.message}`);
    }
  }
  return { reverted, skipped, plan, warnings };
}
