// Step deny-rules: append a small set of safety deny rules to ~/.claude/settings.json.
import { readJsonOrNull, settingsFile } from './util.mjs';

// Rule syntax from the permissions docs (workbench-docs permissions --grep wildcard): a `*` matches any text and may
// stand anywhere; a trailing ` *` that is the only wildcard also matches the bare command. So `Bash(git clean -*f*)`
// covers -f, -fd and -xdf, and `Bash(git push * --force*)` a --force (or --force-with-lease) after the remote.
export const DENY_RULES = [
  'Read(**/.env)',
  'Read(**/*.pem)',
  'Edit(**/.env)',
  'Bash(git reset --hard *)',
  'Bash(git clean -f*)',
  'Bash(git clean -*f*)',
  'Bash(git checkout -- . *)',
  'Bash(git push --force *)',
  'Bash(git push -f *)',
  'Bash(git push * --force*)',
  'Bash(git push * -f*)',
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
    out.notes.push('Existing deny rules are kept; these are added after them. Rules match the command as written: the same command written another way (for example `git -C . push --force` or `sh -c "git push --force"`) is not matched.');
  } else {
    out.notes.push('Nothing to add.');
  }
  return out;
}
