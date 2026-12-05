#!/usr/bin/env node
// Fake `claude` for tests. No dependencies. Never contacts anything.
//   FAKE_CLAUDE_LOG        file; each call appends one line: JSON.stringify(process.argv.slice(2)).
//   FAKE_CLAUDE_STDIN_LOG  file; each `mcp add-json <name> -` call reads its stdin and appends one line:
//                          JSON.stringify({ args, stdin }).
//   FAKE_CLAUDE_FAIL       JSON map { "args joined by space": exitStatus }; a matching call exits with that status
//                          and writes "fake claude: failing" to stderr. Other calls exit 0. For `mcp add-json <name> -`
//                          the "-" is replaced by the text read from stdin before matching.
//   FAKE_CLAUDE_MARKETS    text printed to stdout for `plugin marketplace list --json` (default: "[]").
import fs from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(args) + '\n');
let stdin = null;
if (args[0] === 'mcp' && args[1] === 'add-json' && args[3] === '-') {
  stdin = fs.readFileSync(0, 'utf8');
  if (process.env.FAKE_CLAUDE_STDIN_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_STDIN_LOG, JSON.stringify({ args, stdin }) + '\n');
}
const joined = (stdin === null ? args : [...args.slice(0, 3), stdin, ...args.slice(4)]).join(' ');
let fail = {};
try {
  fail = JSON.parse(process.env.FAKE_CLAUDE_FAIL || '{}');
} catch {}
if (Object.hasOwn(fail, joined)) {
  process.stderr.write('fake claude: failing\n');
  process.exit(Number(fail[joined]));
}
if (joined === 'plugin marketplace list --json') {
  process.stdout.write(process.env.FAKE_CLAUDE_MARKETS ?? '[]');
  process.stdout.write('\n');
}
process.exit(0);
