#!/usr/bin/env node
// Fails if any tracked/untracked-but-not-ignored file contains personal data.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = [/^\.superpowers\//, /^node_modules\//, /(^|\/)package-lock\.json$/, /^scripts\/privacy-denylist\.txt$/];
const denyFile = join(root, 'scripts', 'privacy-denylist.txt');
const literals = existsSync(denyFile)
  ? readFileSync(denyFile, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l.toLowerCase())
  : [];

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;
const OK_EMAIL = /^(noreply@|.*@(example\.(com|org|net)|users\.noreply\.github\.com)$)/i;
const HOME = /\/home\/[A-Za-z0-9._-]+\//g;

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\n').filter(Boolean).filter((f) => !SKIP.some((r) => r.test(f)));

const hits = [];
for (const f of files) {
  let text;
  try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
  if (text.includes('\0')) continue;
  const lower = text.toLowerCase();
  for (const lit of literals) if (lower.includes(lit)) hits.push(`${f}: denylisted term (${lit.length} chars)`);
  for (const e of text.match(EMAIL) ?? []) if (!OK_EMAIL.test(e)) hits.push(`${f}: email ${e}`);
  for (const h of text.match(HOME) ?? []) hits.push(`${f}: home path ${h}`);
}
if (hits.length) {
  console.error('privacy scan failed:\n' + hits.join('\n'));
  process.exit(1);
}
console.log(`privacy scan ok (${files.length} files${literals.length ? ', denylist active' : ''})`);
