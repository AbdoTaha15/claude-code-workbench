import fs from 'node:fs/promises';
import path from 'node:path';

const NAME_RE = /^[a-z0-9][a-z0-9/-]*$/;
const unavailable = { text: null, state: 'unavailable', fetchedAt: null, file: null };

async function readCache(file, meta) {
  try {
    const text = await fs.readFile(file, 'utf8');
    const m = JSON.parse(await fs.readFile(meta, 'utf8'));
    if (typeof m.fetchedAt !== 'number') return null;
    return { text, fetchedAt: m.fetchedAt };
  } catch {
    return null;
  }
}

async function atomicWrite(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

/**
 * Fetch a docs page, using the cache under `cacheDir` for `ttlMs`. With no `cacheDir` it fetches and caches nothing.
 * Returns { text, state: fresh|cached|stale|unavailable, fetchedAt, file } where `file` is the cached copy or null.
 */
export async function getPage(page, { cacheDir, baseUrl, ttlMs, now, fetchImpl }) {
  if (typeof page !== 'string' || !NAME_RE.test(page) || page.includes('//') || page.endsWith('/')) {
    return { ...unavailable };
  }
  const file = cacheDir ? path.join(cacheDir, `${page}.md`) : null;
  const meta = cacheDir ? path.join(cacheDir, `${page}.json`) : null;
  const cached = file ? await readCache(file, meta) : null;
  if (cached && now - cached.fetchedAt < ttlMs) {
    return { text: cached.text, state: 'cached', fetchedAt: cached.fetchedAt, file };
  }
  try {
    const res = await (fetchImpl ?? fetch)(`${baseUrl.replace(/\/+$/, '')}/${page}.md`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    let written = null;
    if (file) {
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await atomicWrite(file, text);
        await atomicWrite(meta, JSON.stringify({ fetchedAt: now }));
        written = file;
      } catch {
        // cache is best-effort
      }
    }
    return { text, state: 'fresh', fetchedAt: now, file: written };
  } catch {
    if (cached) return { text: cached.text, state: 'stale', fetchedAt: cached.fetchedAt, file };
    return { ...unavailable };
  }
}

const FENCE_RE = /^\s*(```|~~~)/;

/** Markdown headings outside code fences, as `L<line> <heading>`. */
export function headings(text) {
  const out = [];
  let fence = null;
  text.split(/\r?\n/).forEach((line, i) => {
    const f = FENCE_RE.exec(line);
    if (f) {
      if (fence === null) fence = f[1];
      else if (f[1] === fence) fence = null;
      return;
    }
    if (fence === null && /^#{1,6}\s+\S/.test(line)) out.push(`L${i + 1} ${line.trim()}`);
  });
  return out;
}

/**
 * Lines matching `re` with `context` lines around them, like `grep -n -C`. A matching line reads `L<n>: text`,
 * a context line `L<n>  text`; `--` separates groups that do not touch.
 */
export function grepLines(text, re, context = 2) {
  const lines = text.split(/\r?\n/);
  const hits = [];
  lines.forEach((l, i) => {
    re.lastIndex = 0;
    if (re.test(l)) hits.push(i);
  });
  const hit = new Set(hits);
  const out = [];
  let last = -1;
  for (const h of hits) {
    const from = Math.max(0, h - context, last + 1);
    const to = Math.min(lines.length - 1, h + context);
    if (last >= 0 && from > last + 1) out.push('--');
    for (let i = from; i <= to; i++) out.push(`L${i + 1}${hit.has(i) ? ':' : ' '} ${lines[i]}`);
    last = Math.max(last, to);
  }
  return out;
}
