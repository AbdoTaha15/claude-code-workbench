// Turns the machine's user-wide state into a profile. Pure: no file access, no process state.
// Secrets never leave: MCP env and header values become ${NAME} placeholders.
import { isDeepStrictEqual } from 'node:util';

const STEPS = ['karpathy', 'statusline', 'deny-rules', 'intel'];
const DENY_TOP = ['env', 'apiKeyHelper', 'hooks', 'statusLine', 'enabledPlugins', 'extraKnownMarketplaces'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const esc = (k) => String(k).replace(/~/g, '~0').replace(/\//g, '~1');
const unesc = (s) => s.replace(/~1/g, '/').replace(/~0/g, '~');
const snake = (s) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();

function httpsUrl(text) {
  try {
    return new URL(text).protocol === 'https:' ? text : null;
  } catch {
    return null;
  }
}

/** The https URL a marketplace was added from, keeping its case, or null when it has none. */
function marketplaceUrl(m) {
  const src = m.source;
  if (src && typeof src === 'object') {
    if (typeof src.url === 'string') return httpsUrl(src.url.trim());
    if (typeof src.repo === 'string' && /^[^/\s]+\/[^/\s]+$/.test(src.repo.trim())) return `https://github.com/${src.repo.trim().replace(/\.git$/i, '')}.git`;
    return null;
  }
  if (typeof m.key === 'string' && m.key.startsWith('github:')) return `https://github.com/${m.key.slice(7)}.git`;
  if (typeof m.key === 'string' && m.key.startsWith('url:')) return httpsUrl(m.key.slice(4));
  return null;
}

/** Remove exactly the values a step appended to the array at `pointer`; the owner's own values stay. */
function removeAdded(doc, pointer, added) {
  let cur = doc;
  for (const p of pointer.split('/').slice(1).map(unesc)) {
    if (cur === null || typeof cur !== 'object' || !(p in cur)) return;
    cur = cur[p];
  }
  if (!Array.isArray(cur)) return;
  for (const v of added) {
    const i = cur.findIndex((x) => isDeepStrictEqual(x, v));
    if (i >= 0) cur.splice(i, 1);
  }
  if (cur.length === 0) removePointer(doc, pointer);
}

function removePointer(doc, pointer) {
  const parts = pointer.split('/').slice(1).map(unesc);
  const stack = [];
  let cur = doc;
  for (const p of parts.slice(0, -1)) {
    if (cur === null || typeof cur !== 'object' || !(p in cur)) return;
    stack.push([cur, p]);
    cur = cur[p];
  }
  const last = parts.at(-1);
  if (cur === null || typeof cur !== 'object' || !(last in cur)) return;
  if (Array.isArray(cur)) cur.splice(Number(last), 1);
  else delete cur[last];
}

/** Remove every leaf (or array element) whose JSON holds `needles`; prune objects left empty. Returns dropped pointers. */
function dropHome(node, needles, base, dropped) {
  const hit = (v) => {
    const t = JSON.stringify(v);
    return needles.some((n) => t.includes(n));
  };
  if (Array.isArray(node)) {
    for (let i = node.length - 1; i >= 0; i--) {
      const v = node[i];
      if (!hit(v)) continue;
      if (v !== null && typeof v === 'object') {
        dropHome(v, needles, `${base}/${i}`, dropped);
        if (Array.isArray(v) ? v.length === 0 : Object.keys(v).length === 0) node.splice(i, 1);
      } else {
        dropped.push(`${base}/${i}`);
        node.splice(i, 1);
      }
    }
  } else {
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (needles.some((n) => k.includes(n))) {
        dropped.push(`${base}/${esc(k)}`);
        delete node[k];
        continue;
      }
      if (!hit(v)) continue;
      if (v !== null && typeof v === 'object') {
        dropHome(v, needles, `${base}/${esc(k)}`, dropped);
        if (Array.isArray(v) ? v.length === 0 : Object.keys(v).length === 0) delete node[k];
      } else {
        dropped.push(`${base}/${esc(k)}`);
        delete node[k];
      }
    }
  }
}

/** `state` is what readState returns. Result: { profile, dropped, notes }. */
export function exportProfile(state, { home, ledgerSteps = [], ledgerChanges = [] }) {
  const dropped = [];
  const notes = [];
  const needles = [...new Set([home, JSON.stringify(home).slice(1, -1)])].filter(Boolean);
  const hasHome = (v) => {
    const t = JSON.stringify(v);
    return needles.some((n) => t.includes(n));
  };
  const profile = { version: 1 };

  const urls = [];
  for (const m of state.marketplaces ?? []) {
    const u = marketplaceUrl(m);
    if (u === null) dropped.push(`marketplaces/${m.name}`);
    else urls.push(u);
  }
  const marketplaces = [...new Set(urls)];
  if (marketplaces.length) profile.marketplaces = marketplaces;
  if (state.plugins?.length) profile.plugins = [...state.plugins];

  const mcp = {};
  let redacted = false;
  for (const [name, server] of Object.entries(state.mcpServers ?? {})) {
    const s = structuredClone(server);
    for (const [field, toName] of [['env', (k) => k], ['headers', snake]]) {
      if (!isObj(s[field])) continue;
      for (const k of Object.keys(s[field])) s[field][k] = `\${${toName(k)}}`;
      if (Object.keys(s[field]).length) redacted = true;
    }
    if (needles.some((n) => name.includes(n)) || hasHome(s)) {
      dropped.push(`mcpServers/${name}`);
      continue;
    }
    mcp[name] = s;
  }
  if (Object.keys(mcp).length) profile.mcpServers = mcp;
  if (redacted) notes.push('Secret values were replaced with ${NAME} placeholders; set those variables before applying the profile.');

  if (state.skills?.length) {
    profile.skills = state.skills.map((n) => `skills/${n}`);
    notes.push('Copy these skill folders into your profile repo (next to the profile file, under skills/).');
  }

  const settings = structuredClone(state.settings ?? {});
  for (const k of DENY_TOP) delete settings[k];
  removePointer(settings, '/permissions/allow');
  for (const c of ledgerChanges) {
    if (c.mode === 'append-unique') removeAdded(settings, c.pointer, c.added ?? []);
    else if (!/^\/permissions\/(deny|ask)(\/|$)/.test(c.pointer)) removePointer(settings, c.pointer);
  }
  if (isObj(settings.permissions) && Object.keys(settings.permissions).length === 0) delete settings.permissions;
  dropHome(settings, needles, '', dropped);
  if (Object.keys(settings).length) profile.settings = settings;

  const steps = [...new Set(ledgerSteps.filter((s) => STEPS.includes(s)))];
  if (steps.length) profile.workbench = steps;

  return { profile, dropped, notes };
}
