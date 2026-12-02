// Step memory-scaffold: per-area memory index plus a path-scoped rule that points at it, written through the ledger.
import fs from 'node:fs';
import path from 'node:path';

const AREA = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Nearest folder at or above `dir` that holds a `.git` entry, or null. */
export function gitRoot(dir) {
  let cur = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const up = path.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

export function plan({ cwd, areas }) {
  const out = { step: 'memory-scaffold', writes: [], commands: [], notes: [] };
  const root = gitRoot(cwd);
  if (!root) {
    out.notes.push(`${cwd} is not inside a git repository; memory-scaffold only runs in one. Nothing to do.`);
    return out;
  }
  if (!areas || areas.length === 0) {
    out.notes.push('Pass --areas a,b (top-level folders of the repository) to scaffold memory for them.');
    return out;
  }
  for (const area of areas) {
    if (!AREA.test(area)) {
      out.notes.push(`Skipped "${area}": an area is one folder name (letters, digits, dot, dash, underscore).`);
      continue;
    }
    const memory = path.join(root, '.claude', 'memory', area, 'MEMORY.md');
    const rule = path.join(root, '.claude', 'rules', `memory-${area}.md`);
    const files = [
      [memory, `# Memory: ${area}\n\nIndex of notes for \`${area}/\`. One line per note: \`- [Title](file.md) - what it holds\`.\n`],
      [rule, `---\npaths:\n  - "${area}/**"\n---\n\nBefore changing files here, read \`.claude/memory/${area}/MEMORY.md\` and the notes it links to. Add a note there when you learn something worth keeping.\n`],
    ];
    for (const [file, value] of files) {
      if (fs.existsSync(file)) out.notes.push(`Skipped ${path.relative(root, file)}: it already exists and is never overwritten.`);
      else out.writes.push({ kind: 'file', file, value });
    }
  }
  return out;
}
