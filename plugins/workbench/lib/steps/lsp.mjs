// Step lsp: suggest the official code-intelligence plugin for each language the project really uses. Writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { hasBinary } from './util.mjs';

const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', 'build', 'dist', 'target', '.dart_tool']);
const MAX_FILES = 5000;
const MIN_FILES = 5;

export const LANGS = [
  { name: 'TypeScript/JavaScript', exts: ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'], plugin: 'typescript-lsp', binary: 'typescript-language-server' },
  { name: 'Python', exts: ['py'], plugin: 'pyright-lsp', binary: 'pyright-langserver' },
  { name: 'Go', exts: ['go'], plugin: 'gopls-lsp', binary: 'gopls' },
  { name: 'Rust', exts: ['rs'], plugin: 'rust-analyzer-lsp', binary: 'rust-analyzer' },
  { name: 'Java', exts: ['java'], plugin: 'jdtls-lsp', binary: 'jdtls' },
  { name: 'Kotlin', exts: ['kt'], plugin: 'kotlin-lsp', binary: 'kotlin-lsp' },
  { name: 'Swift', exts: ['swift'], plugin: 'swift-lsp', binary: 'sourcekit-lsp' },
  { name: 'C/C++', exts: ['c', 'cc', 'cpp', 'h', 'hpp'], plugin: 'clangd-lsp', binary: 'clangd' },
  { name: 'C#', exts: ['cs'], plugin: 'csharp-lsp', binary: 'csharp-ls' },
  { name: 'PHP', exts: ['php'], plugin: 'php-lsp', binary: 'intelephense' },
  { name: 'Ruby', exts: ['rb'], plugin: 'ruby-lsp', binary: 'ruby-lsp' },
  { name: 'Lua', exts: ['lua'], plugin: 'lua-lsp', binary: 'lua-language-server' },
];

/** Count files per extension under `root`, skipping heavy folders, stopping after MAX_FILES files. */
function countExtensions(root) {
  const counts = new Map();
  let seen = 0;
  const stack = [root];
  while (stack.length && seen < MAX_FILES) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const subdirs = [];
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) subdirs.push(path.join(dir, e.name));
      } else if (e.isFile()) {
        if (seen >= MAX_FILES) break;
        seen++;
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (ext) counts.set(ext, (counts.get(ext) || 0) + 1);
      }
    }
    stack.push(...subdirs.reverse());
  }
  return { counts, seen };
}

export function plan({ cwd, pathEnv }) {
  const { counts } = countExtensions(cwd);
  const commands = [];
  const notes = [];
  for (const lang of LANGS) {
    const n = lang.exts.reduce((sum, x) => sum + (counts.get(x) || 0), 0);
    if (n < MIN_FILES) continue;
    if (hasBinary(lang.binary, pathEnv)) {
      commands.push(`claude plugin install ${lang.plugin}@claude-plugins-official`);
    } else {
      notes.push(`${lang.name}: ${n} files, but \`${lang.binary}\` is not on PATH. Install it, then run setup again to add ${lang.plugin}.`);
    }
  }
  if ((counts.get('dart') || 0) >= MIN_FILES) notes.push('Dart: no official LSP; use CodeGraph and Graphify (workbench-intel).');
  if (commands.length === 0 && notes.length === 0) notes.push('No language with enough files (at least 5) found; nothing to suggest.');
  return { step: 'lsp', writes: [], commands, notes };
}
