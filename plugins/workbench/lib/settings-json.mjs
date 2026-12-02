// Pure helpers for editing a JSON settings document by RFC 6901 pointer.
// No file or ledger access here; see ledger.mjs for the recorded, atomic writes.
import { isDeepStrictEqual } from 'node:util';

export class SettingsError extends Error {}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** RFC 6901 pointer -> segments. The empty pointer (whole document) is not supported. */
export function parsePointer(pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) {
    throw new SettingsError(`unsupported JSON pointer: ${JSON.stringify(pointer)}`);
  }
  const segs = pointer
    .slice(1)
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (segs.includes('__proto__')) throw new SettingsError('pointer may not contain __proto__');
  return segs;
}

/** Parse settings text. Returns the document plus the style to write it back in. */
export function parseSettings(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new SettingsError(`not valid JSON: ${e.message}`);
  }
  if (!isObj(doc)) throw new SettingsError('settings root is not a JSON object');
  const m = /^([ \t]+)"/m.exec(text);
  let indent = 2;
  if (m) indent = m[1].startsWith('\t') ? '\t' : [2, 4].includes(m[1].length) ? m[1].length : 2;
  return { doc, indent, trailingNewline: text.length === 0 ? true : text.endsWith('\n') };
}

export function serializeSettings(doc, { indent = 2, trailingNewline = true } = {}) {
  return JSON.stringify(doc, null, indent) + (trailingNewline ? '\n' : '');
}

function child(container, seg) {
  if (Array.isArray(container)) {
    const i = /^(0|[1-9]\d*)$/.test(seg) ? Number(seg) : -1;
    return { has: i >= 0 && i < container.length, key: i };
  }
  if (isObj(container)) return { has: Object.hasOwn(container, seg), key: seg };
  throw new SettingsError('pointer passes through a value that is not an object or array');
}

export function getAt(doc, segs) {
  let cur = doc;
  for (const seg of segs) {
    if (cur === null || typeof cur !== 'object') return { found: false };
    const c = child(cur, seg);
    if (!c.has) return { found: false };
    cur = cur[c.key];
  }
  return { found: true, value: cur };
}

/** Set the value at segs, creating missing objects. Returns the length of the shortest created prefix, or null. */
function setAt(doc, segs, value) {
  let cur = doc;
  let created = null;
  for (let i = 0; i < segs.length - 1; i++) {
    const c = child(cur, segs[i]);
    if (!c.has) {
      if (Array.isArray(cur)) throw new SettingsError('cannot create array elements');
      cur[c.key] = {};
      if (created === null) created = i + 1;
    }
    cur = cur[c.key];
    if (cur === null || typeof cur !== 'object') {
      throw new SettingsError('pointer passes through a value that is not an object or array');
    }
  }
  const last = segs[segs.length - 1];
  const c = child(cur, last);
  if (Array.isArray(cur) && !c.has) throw new SettingsError('cannot create array elements');
  if (!c.has && created === null) created = segs.length;
  cur[c.key] = value;
  return created;
}

/** Delete the leaf, then prune parents that are now empty objects, down to prefix length `minDepth`. */
function removeAt(doc, segs, minDepth) {
  const parent = getAt(doc, segs.slice(0, -1));
  if (!parent.found || !isObj(parent.value)) return;
  delete parent.value[segs[segs.length - 1]];
  for (let d = segs.length - 1; d >= Math.max(minDepth ?? segs.length, 1); d--) {
    const here = getAt(doc, segs.slice(0, d));
    if (!here.found || !isObj(here.value) || Object.keys(here.value).length > 0) break;
    const up = getAt(doc, segs.slice(0, d - 1));
    if (!up.found || !isObj(up.value)) break;
    delete up.value[segs[d - 1]];
  }
}

/**
 * Apply a change to `doc` in place.
 * Returns null when it would change nothing, else the ledger fields needed to undo it.
 */
export function applyChange(doc, { pointer, value, mode }) {
  const segs = parsePointer(pointer);
  const cur = getAt(doc, segs);
  if (mode === 'set') {
    const v = structuredClone(value);
    if (cur.found && isDeepStrictEqual(cur.value, v)) return null;
    const previous = cur.found ? structuredClone(cur.value) : null;
    const createdDepth = setAt(doc, segs, structuredClone(v));
    return { existed: cur.found, previous, value: v, createdDepth };
  }
  if (mode === 'append-unique') {
    if (cur.found && !Array.isArray(cur.value)) throw new SettingsError(`${pointer} exists and is not an array`);
    const have = cur.found ? cur.value : [];
    const added = [];
    for (const item of Array.isArray(value) ? value : [value]) {
      const v = structuredClone(item);
      if (!have.some((x) => isDeepStrictEqual(x, v)) && !added.some((x) => isDeepStrictEqual(x, v))) added.push(v);
    }
    if (added.length === 0) return null;
    let createdDepth = null;
    if (!cur.found) createdDepth = setAt(doc, segs, []);
    getAt(doc, segs).value.push(...added);
    return { existed: cur.found, added, createdDepth };
  }
  throw new SettingsError(`unknown mode: ${mode}`);
}

/**
 * Undo a recorded change on `doc` in place; touches only the pointer the entry names.
 * A `set` is undone only while the key still holds the value setup wrote: a key the user removed counts as already
 * reverted, and a key the user changed throws "changed since setup" so their value stays.
 */
export function revertChange(doc, entry) {
  const segs = parsePointer(entry.pointer);
  if (entry.mode === 'set') {
    if ('value' in entry) {
      const cur = getAt(doc, segs);
      if (!cur.found) return;
      if (!isDeepStrictEqual(cur.value, entry.value)) throw new SettingsError('changed since setup');
    }
    if (entry.existed) setAt(doc, segs, structuredClone(entry.previous));
    else removeAt(doc, segs, entry.createdDepth);
    return;
  }
  const cur = getAt(doc, segs);
  if (!cur.found || !Array.isArray(cur.value)) return;
  for (const a of entry.added) {
    const i = cur.value.findIndex((x) => isDeepStrictEqual(x, a));
    if (i >= 0) cur.value.splice(i, 1);
  }
  if (cur.value.length === 0 && !entry.existed) removeAt(doc, segs, entry.createdDepth);
}
