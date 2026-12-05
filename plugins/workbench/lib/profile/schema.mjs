// Profile loading, validation and per-OS merge. Pure except loadProfile, which reads one file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class ProfileError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProfileError';
  }
}

const OS_NAMES = ['linux', 'macos', 'windows'];
const STEPS = ['karpathy', 'statusline', 'deny-rules', 'intel'];
const PROJECT_STEPS = ['lsp', 'memory-scaffold'];
const STRING_LISTS = ['marketplaces', 'plugins', 'connectors', 'skills', 'workbench'];
const KEYS = ['node', 'marketplaces', 'plugins', 'mcpServers', 'connectors', 'skills', 'settings', 'workbench'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';

/** 'linux' | 'macos' | 'windows'. WSL reports linux, which is where its tools run. */
export function currentOs(platform = process.platform, env = process.env, release = os.release()) {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  if (platform === 'linux') return 'linux'; // env and release are accepted for callers, but WSL needs no special case
  throw new Error(`unsupported platform: ${platform}`);
}

function checkItem(key, item) {
  if (key === 'marketplaces') {
    let ok = false;
    try {
      ok = new URL(item).protocol === 'https:';
    } catch {}
    return ok ? null : 'must be an https URL';
  }
  if (key === 'plugins') {
    if (item.startsWith('-')) return 'must not start with "-"';
    return /^[^@\s]+@[^@\s]+$/.test(item) ? null : 'must look like name@marketplace';
  }
  if (key === 'skills') {
    const parts = item.split(/[\\/]/);
    if (path.posix.isAbsolute(item) || path.win32.isAbsolute(item)) return 'must be a relative path';
    if (parts.includes('..')) return 'must stay inside the profile folder (no ".." segment)';
    if (parts.every((p) => p === '' || p === '.')) return 'must name a folder inside the profile folder, not the profile folder itself';
    return null;
  }
  if (key === 'workbench') {
    if (PROJECT_STEPS.includes(item)) return `"${item}" is per project and cannot be in a profile`;
    if (!STEPS.includes(item)) return `unknown step "${item}" (allowed: ${STEPS.join(', ')})`;
  }
  return null;
}

function checkSection(obj, prefix, errors, top) {
  const at = (k) => (prefix ? `${prefix}.${k}` : k);
  for (const key of Object.keys(obj)) {
    if (!KEYS.includes(key) && !(top && (key === 'version' || key === 'os'))) errors.push(`${at(key)}: unknown key`);
  }
  for (const key of STRING_LISTS) {
    if (!(key in obj)) continue;
    const list = obj[key];
    if (!Array.isArray(list)) {
      errors.push(`${at(key)}: must be an array of strings`);
      continue;
    }
    list.forEach((item, i) => {
      const where = `${at(key)}[${i}]`;
      if (!isText(item)) errors.push(`${where}: must be a non-empty string`);
      else {
        const msg = checkItem(key, item);
        if (msg) errors.push(`${where}: ${msg}`);
      }
    });
  }
  if ('mcpServers' in obj) {
    if (!isObject(obj.mcpServers)) errors.push(`${at('mcpServers')}: must be an object`);
    else {
      for (const [name, v] of Object.entries(obj.mcpServers)) {
        if (name.trim() === '' || name.startsWith('-')) errors.push(`${at('mcpServers')}.${name}: a server name must not be empty or start with "-"`);
        else if (!isObject(v)) errors.push(`${at('mcpServers')}.${name}: must be an object`);
      }
    }
  }
  if ('settings' in obj && !isObject(obj.settings)) errors.push(`${at('settings')}: must be an object`);
  if ('node' in obj) {
    const n = obj.node;
    if (!isObject(n)) errors.push(`${at('node')}: must be an object`);
    else {
      for (const k of Object.keys(n)) if (k !== 'version') errors.push(`${at('node')}.${k}: unknown key`);
      const v = n.version;
      const major = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
      const ok = v === 'lts' || (Number.isInteger(major) && major >= 20);
      if (!ok) errors.push(`${at('node')}.version: must be "lts" or a major version of 20 or more`);
    }
  }
}

/** Every problem in `obj`, each starting with its key path. An empty array means valid. */
export function validateProfile(obj) {
  if (!isObject(obj)) return ['(root): must be an object'];
  const errors = [];
  if (obj.version !== 1) errors.push('version: must be 1');
  checkSection(obj, '', errors, true);
  if ('os' in obj) {
    if (!isObject(obj.os)) errors.push('os: must be an object');
    else {
      for (const [name, section] of Object.entries(obj.os)) {
        if (!OS_NAMES.includes(name)) errors.push(`os.${name}: unknown os (allowed: ${OS_NAMES.join(', ')})`);
        else if (!isObject(section)) errors.push(`os.${name}: must be an object`);
        else checkSection(section, `os.${name}`, errors, false);
      }
    }
  }
  return errors;
}

function merge(base, over) {
  if (Array.isArray(base) && Array.isArray(over)) {
    const out = [...base];
    for (const v of over) if (!out.some((x) => JSON.stringify(x) === JSON.stringify(v))) out.push(v);
    return out;
  }
  if (isObject(base) && isObject(over)) {
    const out = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = k in base ? merge(base[k], v) : structuredClone(v);
    return out;
  }
  return structuredClone(over);
}

/** `profile` with its `os[osName]` section merged over the base; `os` is removed. The input is not changed. */
export function mergeForOs(profile, osName) {
  const { os: perOs, ...base } = profile;
  return merge(structuredClone(base), perOs?.[osName] ?? {});
}

/** Read a profile from a folder holding profile.json, or from a .json file. `root` is the folder skill paths resolve against. */
export function loadProfile(source) {
  let file = source;
  try {
    if (fs.statSync(source).isDirectory()) file = path.join(source, 'profile.json');
  } catch (e) {
    throw new ProfileError(`cannot read ${source}: ${e.code || e.message}`);
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new ProfileError(`cannot read ${file}: ${e.code || e.message}`);
  }
  let profile;
  try {
    profile = JSON.parse(text);
  } catch (e) {
    throw new ProfileError(`${file} is not valid JSON: ${e.message}`);
  }
  const errors = validateProfile(profile);
  if (errors.length) throw new ProfileError(`${file} is not a valid profile:\n- ${errors.join('\n- ')}`);
  return { profile, root: path.dirname(file) };
}
