// The handoff note's shared core: pure functions, no `node:` imports, so the
// mod (hooks/note.ts, which has no Node) and the Node scripts (lib/handoff.mjs,
// hooks/inject.mjs, bin/workbench-handoff) import this one copy. Types:
// handoff-core.d.mts.

export const NOTE_MAX = 1200
export const KEEP_SUMMARIES = 10
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * The project's folder name under `handoff/`: the directory with every `/`
 * (and `\` and `:`, for Windows paths) turned into `-`, leading `-` dropped.
 */
export function projectSlug(root) {
  const trimmed = root.length > 1 ? root.replace(/[\\/]+$/, '') : root
  const slug = trimmed.replace(/[\\/:]/g, '-').replace(/^-+/, '')
  return slug === '' || slug === '.' || slug === '..' ? 'root' : slug
}

const SECRETS = [
  // A private key block; one with no END line runs to the end of the text (errs toward redaction).
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*$)/g,
  /AKIA[0-9A-Z]{16}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /gh[pousr]_[A-Za-z0-9]{30,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abposr]-[A-Za-z0-9-]{10,}/g,
  /Authorization:\s*Bearer\s+\S+/gi,
  // A JSON key and its string value, escaped quotes included.
  /"(password|secret|token|api_key)"\s*:\s*"(?:[^"\\]|\\.)*"/gi,
  /(password|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi,
]

/**
 * Replaces anything that looks like a key, a token or a password with
 * `[redacted]`. Scrub whole text before cutting it: a cut can shorten a
 * secret below what its pattern matches.
 */
export function scrub(text) {
  return SECRETS.reduce((out, re) => out.replace(re, '[redacted]'), text)
}

/** Cuts a note to `max` characters, the last one an ellipsis when cut. */
export function capNote(text, max = NOTE_MAX) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

export const SUMMARY_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.md$/

/** A summary's file name: the time as ISO 8601 to the second, `:` as `-`. */
export function summaryName(now) {
  return `${new Date(now).toISOString().slice(0, 19).replace(/:/g, '-')}Z.md`
}

/** The summaries past the newest `keep`, oldest last; other names are never listed. */
export function summariesToPrune(names, keep = KEEP_SUMMARIES) {
  return names
    .filter((n) => SUMMARY_NAME.test(n))
    .sort()
    .reverse()
    .slice(keep)
}
