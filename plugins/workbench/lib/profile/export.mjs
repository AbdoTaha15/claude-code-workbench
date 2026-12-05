// Turns the machine's user-wide state into a profile. Pure: no file access, no process state.
// Secrets never leave on purpose: MCP env and header values become ${NAME} placeholders, credentials and query strings
// are cut from URLs, and an MCP server whose args look like they hold a secret is dropped and listed. Anything else in
// command, args and url is copied as it is, and the notes say so.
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

/** `text` without user:password@ (and, with `query`, without ?query and #fragment); `cut` lists what went. Unparsable: as is. */
function stripUrl(text, { query = false } = {}) {
  let u;
  try {
    u = new URL(text);
  } catch {
    return { url: text, cut: [] };
  }
  const cut = [];
  if (u.username || u.password) {
    u.username = '';
    u.password = '';
    cut.push('credentials');
  }
  if (query && (u.search || u.hash)) {
    u.search = '';
    u.hash = '';
    cut.push('query string');
  }
  return { url: cut.length ? u.toString() : text, cut };
}

// Option names and NAME=value names that usually carry a secret.
const SECRET_NAME = /(api[-_]?key|apikey|token|secret|passw(or)?d|pwd|credential|private[-_]?key|access[-_]?key|^key$|^auth$)/i;
const isPlaceholder = (v) => /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(v);

/** True when `args` holds a value after a --api-key/--token/--secret/--password style option, NAME=value with such a name, or "Bearer ...". */
export function argsLookSecret(args) {
  if (!Array.isArray(args)) return false;
  const strs = args.map((a) => (typeof a === 'string' ? a : ''));
  return strs.some((a, i) => {
    if (/^bearer\s/i.test(a.trim())) return true;
    const opt = /^--?([A-Za-z][\w.-]*)(?:=(.*))?$/s.exec(a);
    if (opt) {
      if (!SECRET_NAME.test(opt[1])) return false;
      const value = opt[2] ?? strs[i + 1];
      return typeof value === 'string' && value !== '' && !(opt[2] === undefined && value.startsWith('-')) && !isPlaceholder(value);
    }
    const kv = /^([A-Za-z_][\w.-]*)=(.+)$/s.exec(a);
    return !!kv && SECRET_NAME.test(kv[1]) && !isPlaceholder(kv[2]);
  });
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
    if (u === null) {
      dropped.push(`marketplaces/${m.name}`);
      continue;
    }
    const { url, cut } = stripUrl(u);
    if (cut.length) notes.push(`marketplaces/${m.name}: removed the ${cut.join(' and ')} from its URL; the owner must be able to fetch it without them.`);
    urls.push(url);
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
    if (argsLookSecret(s.args)) {
      dropped.push(`mcpServers/${name} (args look like they hold a secret)`);
      continue;
    }
    if (typeof s.url === 'string') {
      const { url, cut } = stripUrl(s.url, { query: true });
      if (cut.length) notes.push(`mcpServers/${name}: url lost its ${cut.join(' and ')} (they can hold a secret); put a key in headers with a \${NAME} placeholder.`);
      s.url = url;
    }
    mcp[name] = s;
  }
  if (Object.keys(mcp).length) profile.mcpServers = mcp;
  if (redacted) notes.push('MCP env and header values were replaced with ${NAME} placeholders; set those variables before applying the profile.');
  if (Object.keys(mcp).length) {
    notes.push('MCP command, args and url are copied as they are (only clear secrets are caught): check them before you commit or share the profile.');
  }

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
