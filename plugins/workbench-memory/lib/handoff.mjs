// The Node side of the handoff note: hooks/inject.mjs and bin/workbench-handoff.
// hooks/note.ts holds the mod's copies of these (Ruling C); the tests pin both
// to the same values, so a note written by either side is found by the other.
import { join } from 'node:path'

export const NOTE_MAX = 1200
export const KEEP_SUMMARIES = 10
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** The project's folder name: `/` (and `\`, `:`) as `-`, leading `-` dropped. */
export function projectSlug(root) {
  const trimmed = root.length > 1 ? root.replace(/[\\/]+$/, '') : root
  const slug = trimmed.replace(/[\\/:]/g, '-').replace(/^-+/, '')
  return slug === '' || slug === '.' || slug === '..' ? 'root' : slug
}

/** Where a project's notes live: `<data>/handoff/<slug>`. */
export function handoffDir(data, root) {
  return join(data, 'handoff', projectSlug(root))
}

const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /AKIA[0-9A-Z]{16}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /gh[pousr]_[A-Za-z0-9]{30,}/g,
  /xox[abposr]-[A-Za-z0-9-]{10,}/g,
  /(password|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi,
]

export function scrub(text) {
  return SECRETS.reduce((out, re) => out.replace(re, '[redacted]'), text)
}

export function capNote(text, max = NOTE_MAX) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

export const SUMMARY_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.md$/

export function summaryName(now) {
  return `${new Date(now).toISOString().slice(0, 19).replace(/:/g, '-')}Z.md`
}

/** The summaries past the newest `keep`; other names are never listed. */
export function summariesToPrune(names, keep = KEEP_SUMMARIES) {
  return names.filter((n) => SUMMARY_NAME.test(n)).sort().reverse().slice(keep)
}
