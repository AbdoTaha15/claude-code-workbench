// Step karpathy: install the Karpathy coding-guidelines skills from their author's marketplace,
// unless a copy is already installed. Writes nothing.
import path from 'node:path';
import { readJsonOrNull } from './util.mjs';

const NAME = 'andrej-karpathy-skills';
const MARKET = 'karpathy-skills';
// An https:// URL clones without a GitHub SSH key; `owner/repo` would try SSH first.
const MARKET_URL = 'https://github.com/forrestchang/andrej-karpathy-skills.git';
// Workbench 0.1.0 re-listed the skills; that copy is replaced by the author's.
const OLD = `${NAME}@workbench`;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function plan({ home }) {
  const out = { step: 'karpathy', writes: [], commands: [], notes: [] };
  const pluginsDir = path.join(home, '.claude', 'plugins');
  const installed = readJsonOrNull(path.join(pluginsDir, 'installed_plugins.json'));
  const ids = Object.keys(isObj(installed?.plugins) ? installed.plugins : {}).filter((id) => id.startsWith(`${NAME}@`));

  const other = ids.find((id) => id !== OLD);
  if (other) {
    out.notes.push(`${other} is already installed; nothing to do.`);
    if (ids.includes(OLD)) out.notes.push(`${OLD} is installed too; /workbench:doctor gives the command to remove it.`);
    return out;
  }

  const known = readJsonOrNull(path.join(pluginsDir, 'known_marketplaces.json'));
  if (!isObj(known) || !(MARKET in known)) out.commands.push(`claude plugin marketplace add ${MARKET_URL}`);
  out.commands.push(`claude plugin install ${NAME}@${MARKET}`);
  if (ids.includes(OLD)) {
    out.commands.push(`claude plugin uninstall ${OLD}`);
    out.notes.push(`The workbench marketplace no longer lists ${NAME}; this installs the author's copy and removes ${OLD}.`);
  }
  return out;
}
