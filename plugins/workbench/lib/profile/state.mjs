// Reads the machine's user-wide Claude Code state. Read-only; never throws on missing or bad files.
// Never logs values from ~/.claude.json (they can hold secrets).
import fs from 'node:fs';
import path from 'node:path';
import { readJsonOrNull, settingsFile } from '../steps/util.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function urlKey(url) {
  const u = String(url).trim().replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const m = /^https:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)$/i.exec(u);
  return m ? `github:${m[1]}/${m[2]}`.toLowerCase() : `url:${u.toLowerCase()}`;
}

/** Normalised key for a marketplace given as a URL string or a `known_marketplaces.json` source object. */
export function marketplaceKey(sourceOrUrl) {
  if (typeof sourceOrUrl === 'string') return urlKey(sourceOrUrl);
  const s = isObj(sourceOrUrl) ? sourceOrUrl : {};
  if (s.source === 'github' && typeof s.repo === 'string') return `github:${s.repo.trim().replace(/\.git$/i, '').toLowerCase()}`;
  if (typeof s.url === 'string') return urlKey(s.url);
  if (typeof s.repo === 'string') return `github:${s.repo.trim().replace(/\.git$/i, '').toLowerCase()}`;
  return 'url:';
}

/** The user-wide state of `home`: marketplaces, user-scope plugins, user MCP servers, settings, skill folders. */
export function readState(home) {
  const claude = path.join(home, '.claude');

  const known = readJsonOrNull(path.join(claude, 'plugins', 'known_marketplaces.json'));
  const marketplaces = isObj(known)
    ? Object.entries(known).map(([name, v]) => ({ name, key: marketplaceKey(isObj(v) ? v.source : null), source: isObj(v) && isObj(v.source) ? v.source : null }))
    : [];

  const installed = readJsonOrNull(path.join(claude, 'plugins', 'installed_plugins.json'));
  const plugins = isObj(installed) && isObj(installed.plugins)
    ? Object.entries(installed.plugins)
        .filter(([, v]) => (Array.isArray(v) ? v : [v]).some((e) => isObj(e) && e.scope === 'user'))
        .map(([id]) => id)
    : [];

  const cj = readJsonOrNull(path.join(home, '.claude.json'));
  const mcpServers = isObj(cj) && isObj(cj.mcpServers) ? cj.mcpServers : {};

  const st = readJsonOrNull(settingsFile(home));
  const settings = isObj(st) ? st : {};

  let skills = [];
  try {
    skills = fs
      .readdirSync(path.join(claude, 'skills'), { withFileTypes: true })
      .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort();
  } catch {}

  return { marketplaces, plugins, mcpServers, settings, skills };
}
