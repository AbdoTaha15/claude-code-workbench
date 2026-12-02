// Step deny-rules: append a small set of safety deny rules to ~/.claude/settings.json.
import { readJsonOrNull, settingsFile } from './util.mjs';

// Rule syntax from the permissions docs (workbench-docs permissions): `Bash(cmd *)` matches the bare command and the
// command followed by arguments; `Bash(git clean -f*)` also matches combined flags such as -fd.
export const DENY_RULES = [
  'Read(**/.env)',
  'Read(**/*.pem)',
  'Edit(**/.env)',
  'Bash(git reset --hard *)',
  'Bash(git clean -f*)',
  'Bash(git checkout -- . *)',
  'Bash(git push --force *)',
];

export function plan({ home }) {
  const out = { step: 'deny-rules', writes: [], commands: [], notes: [] };
  const file = settingsFile(home);
  const have = readJsonOrNull(file)?.permissions?.deny;
  const present = Array.isArray(have) ? have : [];
  const missing = DENY_RULES.filter((r) => !present.includes(r));
  if (missing.length < DENY_RULES.length) out.notes.push(`${DENY_RULES.length - missing.length} of ${DENY_RULES.length} rules are already in permissions.deny.`);
  if (missing.length) {
    out.writes.push({ kind: 'json', file, pointer: '/permissions/deny', value: missing, mode: 'append-unique' });
    out.notes.push('Existing deny rules are kept; these are added after them. Rules match command prefixes: a flag placed elsewhere (for example `git push origin --force`) is not matched.');
  } else {
    out.notes.push('Nothing to add.');
  }
  return out;
}
