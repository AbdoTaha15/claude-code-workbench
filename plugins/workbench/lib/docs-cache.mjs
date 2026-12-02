import fs from 'node:fs/promises';
import path from 'node:path';

const NAME_RE = /^[a-z0-9][a-z0-9/-]*$/;
const unavailable = { text: null, state: 'unavailable', fetchedAt: null };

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

export async function getPage(page, { cacheDir, baseUrl, ttlMs, now, fetchImpl }) {
  if (typeof page !== 'string' || !NAME_RE.test(page) || page.includes('//') || page.endsWith('/')) {
    return { ...unavailable };
  }
  const file = path.join(cacheDir, `${page}.md`);
  const meta = path.join(cacheDir, `${page}.json`);
  const cached = await readCache(file, meta);
  if (cached && now - cached.fetchedAt < ttlMs) {
    return { text: cached.text, state: 'cached', fetchedAt: cached.fetchedAt };
  }
  try {
    const res = await (fetchImpl ?? fetch)(`${baseUrl.replace(/\/+$/, '')}/${page}.md`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await atomicWrite(file, text);
      await atomicWrite(meta, JSON.stringify({ fetchedAt: now }));
    } catch {
      // cache is best-effort
    }
    return { text, state: 'fresh', fetchedAt: now };
  } catch {
    if (cached) return { text: cached.text, state: 'stale', fetchedAt: cached.fetchedAt };
    return { ...unavailable };
  }
}
