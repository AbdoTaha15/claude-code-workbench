# Machine Bootstrap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command per machine (`bootstrap.sh` / `bootstrap.ps1`) that installs or updates Claude Code, sets up Node 20+ through fnm or nvm, signs in, and applies an optional profile through a tested Node program (`workbench-profile`) with plan, apply, undo and export.

**Architecture:** Thin starter scripts do only what must happen before Node exists, then hand over to `plugins/workbench/bin/workbench-profile`. The Node program reads and validates a JSON profile, reads the machine's current state, builds a plan of items (`present` / `add` / `update` / `skip`), asks once, applies in a fixed order through the `claude` CLI and the existing setup ledger, and records CLI changes with their inverses in a separate profile ledger.

**Tech Stack:** Node.js ≥ 20 ESM `.mjs`, no runtime dependencies, `node --test`; bash (Linux, WSL, macOS); Windows PowerShell 5.1+; Claude Code v2.1.334 CLI.

**Spec:** `docs/superpowers/specs/2026-12-05-machine-bootstrap-design.md`. Read it first; this plan argues from it.

## Global Constraints

- Node ≥ 20, ESM `.mjs`, zero runtime dependencies, `#!/usr/bin/env node`. Every script honours `WORKBENCH_HOME` (defaults to `os.homedir()`), so tests run against a temp home.
- **`claude` is only ever run through `runClaude(args)` (Task 4):** `spawnSync` with an argument array, never a shell string, and never with a first argument outside the allowlist `plugin`, `mcp`, `auth`, `update`, `--version`. A bare word given to `claude` starts a real model session that can change the machine.
- Help text for a nested command is `claude <cmd> <sub> --help`, never `claude <cmd> help <sub>`. (In zsh, split words explicitly: `claude ${=c} --help`.)
- CLI facts checked on v2.1.334 (`--help`):
  - `claude plugin install <id> [-s user] [-y] [--json]`; `claude plugin update <id> [-s user] [-y]`; `claude plugin uninstall <id> [-s user]` (no `--prune`); `claude plugin list --json`.
  - `claude plugin marketplace add <source> [--scope user] [--json]`; `claude plugin marketplace update [name]`; `claude plugin marketplace list --json`, which returns `[{ name, source, repo|url, installLocation }]`; `claude plugin marketplace remove <name> --scope user`.
  - `claude mcp add-json <name> <json> -s user`; `claude mcp remove <name> -s user`.
  - `claude auth status` (exit 0 = signed in; `--json` default); `claude auth login [--console]`; `claude update`.
  - User-scope MCP servers live under the top-level `mcpServers` key of `~/.claude.json`.
- A marketplace added from `https://github.com/<owner>/<repo>.git` may be recorded as `{ "source": "github", "repo": "<owner>/<repo>" }` (seen on v2.1.334). Matching must treat both forms as the same marketplace.
- Files and settings go through `recordAndWriteFile` / `recordAndWriteJson` in `plugins/workbench/lib/ledger.mjs`. CLI changes are recorded in `~/.claude/workbench/profile-ledger.json`. Neither ledger records or prints a secret value.
- Profile ledger file shape: `{ "version": 1, "entries": [{ "id", "section", "step"?, "command": [..args], "inverse": [..args] | null, "at" }], "workbenchSteps": [step names] }`. `workbenchSteps` is added in Task 7; Task 4 creates it as `[]`.
- Never write inside a project folder. The workbench steps `lsp` and `memory-scaffold` are refused in a profile.
- Fetching is HTTPS only; never fall back to SSH.
- The public repo holds no personal data (no emails, home paths, usernames, private repo names), in tests and examples too. `node scripts/privacy-scan.mjs` must pass.
- Commit messages end with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The same marketplace recorded in another form** (the profile lists `https://github.com/o/r.git`, while `known_marketplaces.json` holds `{source:"github", repo:"o/r"}`). The expected result is `present`, not a second `add`. The test is in Task 2.
2. **A `settings.json` with keys the profile doesn't mention, and values the owner changed.** Unrelated keys must survive byte-for-byte in meaning. Each replaced value must appear in the plan with old and new values, and undo must restore it. The test is in Task 3, with apply and undo in Task 7.
3. **A secret variable that isn't set, or one that is set.** Unset: the MCP server is `skip` with the variable's name. Set: the value never appears in plan output, the report or either ledger. The test is in Task 3, with output in Task 6.
4. **A run straight after a successful run.** It plans zero changes, only update checks. The test is in Task 5.
5. **A `claude` command that fails part-way.** Later independent items still apply, dependent items (plugins of a failed marketplace) are `skip`, both ledgers stay valid, and the exit code is 1. The test is in Task 5.

---

## File structure

```
plugins/workbench/
  bin/workbench-profile                 # CLI: plan | apply | undo | export
  lib/profile/schema.mjs                # load, validate, per-OS merge, current OS
  lib/profile/state.mjs                 # read the machine's current user-wide state
  lib/profile/plan.mjs                  # build the item list and update checks
  lib/profile/claude.mjs                # runClaude (the only way to call `claude`)
  lib/profile/profile-ledger.mjs        # CLI change records and their inverses
  lib/profile/apply.mjs                 # apply a plan in order, write the report
  lib/profile/export.mjs                # current state -> profile, with redaction
  lib/profile/prompt.mjs                # yes/no from the terminal, no-TTY rule
  profiles/default.json                 # built-in default profile
  skills/profile/SKILL.md               # /workbench:profile export | diff
  test/profile-*.test.mjs
  test/fixtures/fake-claude.mjs         # fake `claude` for tests
bootstrap/bootstrap.sh
bootstrap/bootstrap.ps1
test/bootstrap.test.mjs                 # bash function tests with a fake PATH and home
```

Ruling: the default profile lives at `plugins/workbench/profiles/default.json`, not `bootstrap/default-profile.json` as spec 5.1 says. The installed plugin (used by `/workbench:profile diff` with no source) needs it too, and the starter reaches it inside the fetched repo either way. If this is wrong, the cost is one file move.

---

### Task 1: Profile loading, validation and per-OS merge

**Files:**
- Create: `plugins/workbench/lib/profile/schema.mjs`
- Test: `plugins/workbench/test/profile-schema.test.mjs`

**Interfaces:**
- Produces:
  - `currentOs(platform = process.platform, env = process.env, release = os.release()) -> 'linux'|'macos'|'windows'`. WSL is `'linux'`.
  - `validateProfile(obj) -> string[]`: error messages, each starting with the key path.
  - `mergeForOs(profile, osName) -> profile`: the `os` section merged over the base, with `os` removed. Objects merge key by key, arrays get missing values appended, anything else is replaced.
  - `loadProfile(source) -> { profile, root }`. `source` is a folder holding `profile.json`, or a `.json` file. `root` is the folder that skill paths resolve against. It throws `ProfileError` on bad JSON or a validation error.
  - `class ProfileError extends Error`.

- [ ] **Step 1: Write the failing tests**

```js
test('accepts the documented keys', () => assert.deepEqual(validateProfile({ version: 1, node: { version: 'lts' }, marketplaces: ['https://github.com/o/r.git'], plugins: ['p@m'], mcpServers: { s: { command: 'x' } }, connectors: ['c'], skills: ['skills/a'], settings: { model: 'opus' }, workbench: ['statusline'], os: { windows: { plugins: ['q@m'] } } }), []));
test('rejects an unknown key with its path', () => assert.match(validateProfile({ version: 1, plugin: [] })[0], /^plugin: unknown key/));
test('rejects a project-level step', () => assert.match(validateProfile({ version: 1, workbench: ['lsp'] })[0], /^workbench\[0\]: .*per project/));
test('rejects a non-https marketplace', () => assert.match(validateProfile({ version: 1, marketplaces: ['ssh://github.com/o/r.git'] })[0], /^marketplaces\[0\]: .*https/));
test('rejects node versions below 20', () => assert.match(validateProfile({ version: 1, node: { version: '18' } })[0], /^node\.version/));
test('rejects a skill path outside the profile', () => assert.match(validateProfile({ version: 1, skills: ['../x'] })[0], /^skills\[0\]/));
test('rejects a plugin id without @', () => assert.match(validateProfile({ version: 1, plugins: ['p'] })[0], /^plugins\[0\]/));
test('rejects an unknown os key', () => assert.match(validateProfile({ version: 1, os: { beos: {} } })[0], /^os\.beos/));
test('merges the os section', () => assert.deepEqual(
  mergeForOs({ version: 1, plugins: ['a@m'], settings: { x: 1, y: { z: 1 } }, os: { windows: { plugins: ['b@m'], settings: { y: { w: 2 } } } } }, 'windows'),
  { version: 1, plugins: ['a@m', 'b@m'], settings: { x: 1, y: { z: 1, w: 2 } } }));
test('WSL counts as linux', () => assert.equal(currentOs('linux', { WSL_DISTRO_NAME: 'Ubuntu' }, '6.1-microsoft-standard-WSL2'), 'linux'));
test('darwin is macos', () => assert.equal(currentOs('darwin', {}, ''), 'macos'));
test('loadProfile reads a folder and reports bad JSON with the file name', ...);
```

- [ ] **Step 2: Run them and see them fail:** `node --test plugins/workbench/test/profile-schema.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `schema.mjs`.** The allowed top-level keys are `version` (must be `1`), `node`, `marketplaces`, `plugins`, `mcpServers`, `connectors`, `skills`, `settings`, `workbench` and `os`. Allowed steps are `karpathy`, `statusline`, `deny-rules` and `intel`; `lsp` and `memory-scaffold` give "is per project". Keys under `os` are `linux`, `macos` and `windows`, and each is validated as a profile without `version` or `os`. Skill paths must be relative, with no `..` segment.
- [ ] **Step 4: Run the tests and see them pass.**
- [ ] **Step 5: Commit** `feat(workbench): profile schema, validation and per-OS merge`.

---

### Task 2: Reading the machine's current state

**Files:**
- Create: `plugins/workbench/lib/profile/state.mjs`
- Test: `plugins/workbench/test/profile-state.test.mjs`

**Interfaces:**
- Consumes: `readJsonOrNull`, `settingsFile` from `lib/steps/util.mjs`.
- Produces:
  - `marketplaceKey(sourceOrUrl) -> string`, a normalised key. `https://github.com/O/R(.git)?`, `{source:'github', repo:'O/R'}` and `{source:'url', url:'https://github.com/O/R.git'}` all give `github:o/r`. Any other URL gives `url:<lowercased url without trailing .git or slash>`.
  - `readState(home) -> { marketplaces: [{ name, key }], plugins: string[] /* user-scope ids */, mcpServers: { [name]: config }, settings: object, skills: string[] /* folder names in ~/.claude/skills */ }`. It reads `~/.claude/plugins/known_marketplaces.json`, `~/.claude/plugins/installed_plugins.json` (entries whose `scope` is `user`), the top-level `mcpServers` of `~/.claude.json` and `~/.claude/settings.json`. Missing files give empty values; it never throws on a missing or bad file.

- [ ] **Step 1: Write the failing tests.** Use a temp home with fixture files:

```js
test('github https URL and github source are the same marketplace', () => {
  assert.equal(marketplaceKey('https://github.com/O/R.git'), 'github:o/r');
  assert.equal(marketplaceKey({ source: 'github', repo: 'O/R' }), 'github:o/r');
  assert.equal(marketplaceKey({ source: 'url', url: 'https://github.com/o/r' }), 'github:o/r');
});
test('reads only user-scope plugins', () => { /* installed_plugins.json with a project and a user entry */ assert.deepEqual(readState(home).plugins, ['a@m']); });
test('reads user MCP servers from ~/.claude.json', () => { assert.deepEqual(Object.keys(readState(home).mcpServers), ['s']); });
test('an empty home gives empty state', () => assert.deepEqual(readState(tmp('h-')), { marketplaces: [], plugins: [], mcpServers: {}, settings: {}, skills: [] }));
test('a corrupt known_marketplaces.json gives no marketplaces, no throw', ...);
```

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement `state.mjs`.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** `feat(workbench): read the machine's user-wide Claude Code state`.

---

### Task 3: The planner

**Files:**
- Create: `plugins/workbench/lib/profile/plan.mjs`
- Test: `plugins/workbench/test/profile-plan.test.mjs`

**Interfaces:**
- Consumes: `readState`, `marketplaceKey` (Task 2); the step modules in `lib/steps/` (`karpathy`, `statusline`, `deny-rules`, `intel`), each with `plan(ctx) -> { step, writes, commands, notes }`.
- Produces: `planProfile(profile, state, ctx) -> { items: Item[], updateChecks: Command[] }`, where `ctx = { home, profileRoot, env, nodeManager /* 'fnm'|'nvm'|null */, nodeDefaultMajor /* number|null */, pathEnv }`.
  - `Item = { section, id, action: 'present'|'add'|'update'|'skip', reason?, replaces?: [{ path, from, to }], ops: Op[], dependsOn?: string /* item id */ }`.
  - `Op` is one of:
    - `{ kind: 'claude', args, inverse }`;
    - `{ kind: 'node', command: [bin, ...args] }`;
    - `{ kind: 'json', file, pointer, value, mode, step }`;
    - `{ kind: 'file', file, content, executable, step }`.
  - `Command = { args }`, for `claude` update checks only.
  - Sections, in this order: `node`, `marketplaces`, `plugins`, `mcpServers`, `connectors`, `skills`, `settings`, `workbench`.
  - Item ids are `<section>:<name>`.

Rules (from spec 5.4–5.7):
- **node:** if `node.version` is set and differs from `nodeDefaultMajor` (`lts` matches any default ≥ 20), there is one `add` item. Its node ops are `fnm install <v>` + `fnm default <v>`, or `nvm install <v>` + `nvm alias default <v>`. If there's no manager, the item is `skip` with the reason "no Node version manager found".
- **marketplaces:** `present` when `marketplaceKey` matches the state; otherwise `add` with `['plugin','marketplace','add',url,'--scope','user']`. The inverse is filled in at apply time, once the name is known (Task 5).
- **plugins:** `present` when the id is in `state.plugins`. Otherwise `add` with `['plugin','install',id,'-s','user','-y']` and inverse `['plugin','uninstall',id,'-s','user']`. `dependsOn` points at the marketplace item that will add `id`'s marketplace, if the profile adds it in this run.
- **mcpServers:** resolve `${NAME}` in `env` and `headers` values from `ctx.env`. If any is unset, `skip` with reason `"<NAME> is not set"`. Otherwise:
  - absent from the state: `add` with `['mcp','add-json',name,JSON.stringify(resolved),'-s','user']`, inverse `['mcp','remove',name,'-s','user']`;
  - present but different: `update` (remove, then add-json; no inverse; `replaces` lists the top-level keys that differ, never their values).
  - Ruling on spec 5.7: store the resolved value, as `claude mcp add` does, unless the implementer finds in the v2.1.334 docs that user-scope config expands `${VAR}` at runtime. Then store the placeholder, and write down which in the report.
- **connectors:** one `add` item each. Its op is the documented connector-add command for v2.1.334, if `claude mcp add --help` or the docs show one. Otherwise the item is `skip` with the reason "add this connector in claude.ai Settings → Connectors, then sign in with /mcp".
- **skills:** for each path, list every file under `<profileRoot>/<path>`.
  - Target folder `~/.claude/skills/<basename>` missing: `add`.
  - All files equal: `present`.
  - Otherwise: `update`, with `replaces` listing the changed or new file paths.
  - Ops are `file` ops with step `profile:skills`. Files present in the target but not in the profile are left alone.
- **settings:** flatten to leaves. Objects recurse; arrays become one `append-unique` op on the array's pointer; anything else is a `set` op. Each leaf is one item, id `settings:<pointer>`.
  - Equal: `present`.
  - Missing: `add`.
  - Different: `update` with `replaces: [{ path: pointer, from, to }]`.
  - Step `profile:settings`.
- **workbench:** call the step's `plan({ home, cwd: home, pathEnv, areas: [] })`.
  - Writes become `json`/`file` ops under the step's own name.
  - Commands that start with `claude plugin` become `claude` ops, with `install` ↔ `uninstall` inverses; other commands become `node` ops (no inverse) with shell-free argument splitting.
  - A step with no writes and no commands is `present`.
  - Any write that replaces an existing value is listed in `replaces`.
- **updateChecks:** `['update']`; then `['plugin','marketplace','update',name]` for each profile marketplace that is `present`; then `['plugin','update',id,'-s','user','-y']` for each profile plugin that is `present`.

- [ ] **Step 1: Write the failing tests.** Use a temp home and `ctx.env` objects:

```js
test('a present marketplace in github form is present', ...);                    // Review Focus 1
test('an unset secret skips the server and names the variable', () => {
  const { items } = planProfile({ version: 1, mcpServers: { s: { command: 'x', env: { K: '${TOKEN}' } } } }, emptyState, { ...ctx, env: {} });
  assert.equal(items[0].action, 'skip'); assert.match(items[0].reason, /TOKEN is not set/);
});
test('a set secret is resolved into the op and absent from replaces', ...);
test('a changed setting is an update listing old and new', () => {
  const { items } = planProfile({ version: 1, settings: { model: 'opus' } }, { ...emptyState, settings: { model: 'sonnet', other: 1 } }, ctx);
  assert.deepEqual(items.map((i) => [i.id, i.action]), [['settings:/model', 'update']]);
  assert.deepEqual(items[0].replaces, [{ path: '/model', from: 'sonnet', to: 'opus' }]);
});
test('arrays append, not replace', ...);                                            // permissions.deny
test('plugins depend on a marketplace added in the same run', ...);
test('a step with nothing to do is present', ...);
test('node: lts with a default of 22 is present; 22 with a default of 20 is add via fnm', ...);
test('update checks list present marketplaces and plugins', ...);
test('items come out in section order', ...);
```

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement `plan.mjs`.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** `feat(workbench): plan a profile against the current machine`.

---

### Task 4: Calling `claude` safely, and the profile ledger

**Files:**
- Create: `plugins/workbench/lib/profile/claude.mjs`, `plugins/workbench/lib/profile/profile-ledger.mjs`, `plugins/workbench/test/fixtures/fake-claude.mjs`
- Modify: `plugins/workbench/lib/ledger.mjs` (`undoAll` gets an optional `only` filter)
- Test: `plugins/workbench/test/profile-claude.test.mjs`, plus one new case in `plugins/workbench/test/ledger.test.mjs`

**Interfaces:**
- Produces:
  - `runClaude(args, { bin = process.env.WORKBENCH_CLAUDE_BIN || 'claude', env } = {}) -> { ok, status, stdout, stderr }`. It uses `spawnSync(bin, args, { shell: false })`. If `args[0]` isn't in `['plugin','mcp','auth','update','--version']`, it throws `Error('refused: not a claude subcommand')`. On Windows, if `bin` resolves to a `.cmd`, it is called as `cmd.exe /d /s /c` with quoted args. Write a test for the quoting function only.
  - `profile-ledger.mjs`:
    - `recordCommand(home, { id, section, step?, command, inverse }) -> Promise<void>`: atomic write, file mode `0o600`.
    - `loadProfileLedger(home) -> { version: 1, entries }`: an empty ledger when the file is missing; throws `LedgerError` when it is corrupt.
    - `removeEntry(home, entry) -> Promise<void>`.
  - `undoAll(home, { apply, only })`: `only` is an optional `(entry) => boolean`. Entries it rejects are neither planned nor reverted, and stay in the ledger. Without `only`, behaviour is unchanged.
  - `fake-claude.mjs`: an executable that appends `JSON.stringify(process.argv.slice(2))` to `$FAKE_CLAUDE_LOG`. It exits with the status found for the joined args in `$FAKE_CLAUDE_FAIL` (a JSON map of `"args joined by space": status`), and prints `$FAKE_CLAUDE_MARKETS` for `plugin marketplace list --json`.

- [ ] **Step 1: Write the failing tests.**
  - `runClaude(['hello'])` throws "refused".
  - `runClaude(['plugin','list'])` against the fake logs `["plugin","list"]`.
  - The profile ledger round-trips one entry.
  - `undoAll` with `only: (e) => e.step === 'profile:settings'` reverts only that entry and leaves the other.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them, plus the existing `ledger.test.mjs` and `steps.test.mjs`. All pass.**
- [ ] **Step 5: Commit** `feat(workbench): safe claude runner and the profile ledger`.

---

### Task 5: Applying a plan

**Files:**
- Create: `plugins/workbench/lib/profile/apply.mjs`
- Test: `plugins/workbench/test/profile-apply.test.mjs`

**Interfaces:**
- Consumes: `planProfile` (Task 3), `runClaude`, `recordCommand`, `recordAndWriteJson`, `recordAndWriteFile`.
- Produces: `applyPlan({ items, updateChecks }, { home, runNode = spawnSync }) -> Promise<{ applied: Item[], skipped: Item[], failed: [{ item, error }], checks: [{ args, ok }] }>`.
  - Items run in order.
  - An item whose `dependsOn` failed is moved to `skipped` with the reason "its marketplace failed to add".
  - For a marketplace `add`: after it succeeds, read `claude plugin marketplace list --json`, find the name whose `marketplaceKey` matches, and record the inverse `['plugin','marketplace','remove',name,'--scope','user']`.
  - Each `claude` op is recorded in the profile ledger after it succeeds, and only when it has an inverse.
  - `json` and `file` ops go through the existing ledger, which records before writing.
  - `updateChecks` run last, and their failures go in `checks`, not `failed`.
  - Nothing a secret-bearing op ran (`mcp add-json`) is stored with its JSON: the ledger keeps the server name and the inverse only.

- [ ] **Step 1: Write the failing tests.** Use the fake `claude` through `WORKBENCH_CLAUDE_BIN` and a temp home:
  - **Happy path:** marketplace, plugin, MCP server, setting and skill are all applied. The fake's log shows the commands in section order. The profile ledger has three entries with the right inverses, and the setup ledger has the setting and the skill file.
  - **Review Focus 5:** with `FAKE_CLAUDE_FAIL` failing the marketplace add, its plugin is skipped, the MCP server still applies, and the result has one `failed`.
  - **Review Focus 4:** after a successful apply, update the fixture state files the way the fake "installed" them (the test writes `installed_plugins.json` and `known_marketplaces.json`). `planProfile` again gives no items other than `present`.
  - **Review Focus 3:** with `TOKEN=s3cret` set, neither ledger file contains `s3cret`.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement `apply.mjs`.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** `feat(workbench): apply a profile plan with ledgers`.

---

### Task 6: The `workbench-profile` CLI: plan, apply, and the prompt

**Files:**
- Create: `plugins/workbench/bin/workbench-profile` (executable), `plugins/workbench/lib/profile/prompt.mjs`, `plugins/workbench/profiles/default.json`
- Test: `plugins/workbench/test/profile-cli.test.mjs`

**Interfaces:**
- CLI: `workbench-profile <plan|apply|undo|export> [--profile <path>] [--yes] [--dry-run] [--json] [--node-manager-found fnm|nvm|none] [--node-default <major>] [--out <file>]`.
  - With no `--profile`, use `profiles/default.json` next to the script (`../profiles/default.json`).
  - The `plan` and `apply` output is human-readable:
    - grouped by section, with a count of add/update/skip;
    - each update shows its `replaces`, as `path: from → to`, tagged "replaces your value", or for MCP servers "changed: <keys>";
    - skip reasons;
    - then "Update checks: N".
  - `--json` prints `{ items, updateChecks }` instead, with every op's resolved secret values replaced by `"<redacted>"`.
  - `apply` prints the plan, then asks "Apply N changes? [y/N]" through `prompt.mjs`, unless `--yes`. `--dry-run` stops after the plan.
  - Exit codes:
    - 0: done, or nothing to do;
    - 1: some items failed;
    - 2: usage or profile error;
    - 3: confirmation needed but no terminal.
- `prompt.mjs`: `confirm(question, { yes, ttyPath = '/dev/tty' }) -> Promise<boolean>`.
  - `yes` returns `true`.
  - Otherwise it opens `ttyPath` (on Windows, `CONIN$` / `CONOUT$`). If that fails, it throws `NoTtyError`.
- `default.json`: exactly as spec 5.4:
  - `version: 1`;
  - `node: { version: 'lts' }`;
  - `marketplaces`: the workbench HTTPS URL and `https://github.com/anthropics/claude-plugins-official.git`;
  - `plugins: ['workbench-suite@workbench']`;
  - `workbench: ['karpathy','statusline','deny-rules']`.

- [ ] **Step 1: Write the failing tests.** Spawn the CLI with a temp home and the fake `claude`:
  - `plan` with no profile lists the default's items.
  - `apply --dry-run` runs no `claude` command (the fake's log is empty).
  - `apply` without `--yes` and with `ttyPath` unavailable (set `WORKBENCH_TTY=/nonexistent`) exits 3 and changes nothing.
  - A bad profile exits 2 with the key path on stderr.
  - `plan --json` with a set secret prints `<redacted>` and not the value.
  - `validateProfile(default.json)` is `[]`.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement** (`WORKBENCH_TTY` overrides `ttyPath`, for tests).
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** `feat(workbench): workbench-profile plan and apply`.

---

### Task 7: `workbench-profile undo`

**Files:**
- Modify: `plugins/workbench/bin/workbench-profile`
- Test: `plugins/workbench/test/profile-cli.test.mjs` (add cases)

**Interfaces:**
- `undo` shows the plan, then after confirmation (same prompt rules):
  1. runs each profile-ledger entry's `inverse` through `runClaude`, newest first, removing each entry when it succeeds;
  2. calls `undoAll(home, { apply: true, only })`. `only` accepts entries whose `step` starts with `profile:`, or equals a step name recorded in the profile ledger's `step` fields or in the profile ledger's `workbenchSteps` list. Add `workbenchSteps: string[]` to the profile ledger: `apply` appends a step name there when it applies a step's writes.
- The report lists what was reverted and skipped, then this line: "Not undone: Claude Code and plugin version updates, Node installs, PATH entries, shell lines, global tools."

- [ ] **Step 1: Write the failing tests.**
  - After an apply with a setting replacement (Review Focus 2) and a plugin install, `undo --yes` restores the old setting value, keeps unrelated keys, and calls the fake with `plugin uninstall <id> -s user`. Both ledgers are empty afterwards.
  - An entry recorded by `/workbench:setup` (step `deny-rules` with no profile record) is left in place.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all workbench tests and see them pass.**
- [ ] **Step 5: Commit** `feat(workbench): undo a profile apply`.

---

### Task 8: `workbench-profile export`, and the `/workbench:profile` skill

**Files:**
- Create: `plugins/workbench/lib/profile/export.mjs`, `plugins/workbench/skills/profile/SKILL.md`
- Modify: `plugins/workbench/bin/workbench-profile`
- Test: `plugins/workbench/test/profile-export.test.mjs`

**Interfaces:**
- `exportProfile(state, { home, ledgerSteps }) -> { profile, dropped: string[], notes: string[] }`.
  - **marketplaces:** `github:o/r` becomes `https://github.com/o/r.git`; `url:` keys keep their URL.
  - **plugins:** the user-scope ids.
  - **mcpServers:** every `env` value becomes `${KEY}`, and every `headers` value becomes `${HEADER_NAME_UPPER_SNAKE}`.
  - **skills:** `skills/<name>` for each skill folder, plus the note "copy these folders into your profile repo".
  - **settings:** everything except `env`, `apiKeyHelper`, `hooks`, `statusLine`, `enabledPlugins`, `extraKnownMarketplaces`, `permissions.allow`, and any pointer a workbench step wrote (from the setup ledger).
  - **Home path:** any remaining value whose JSON contains `home` (the absolute home path) is dropped, and its pointer is added to `dropped`.
  - **workbench:** the step names found in the setup ledger that are profile-eligible.
  - The result passes `validateProfile`.
- CLI: `export --out <file>` writes the profile (it refuses to overwrite an existing file unless `--force`), then prints `dropped` and `notes`.
- `SKILL.md`, invoked as `/workbench:profile export [file]` or `/workbench:profile diff [source]`:
  - `export` runs `workbench-profile export --out <file>`;
  - `diff` runs `workbench-profile plan --profile <source>` (default profile when none is given) and explains the result;
  - it says that applying a profile is done from a terminal with the bootstrap command, never inside a session.
  - Keep the skill under 60 lines, in the style of `skills/setup/SKILL.md`.

- [ ] **Step 1: Write the failing tests.**
  - Secrets are redacted: an env `GITHUB_TOKEN: 'abc'` becomes `'${GITHUB_TOKEN}'`, and `abc` appears nowhere in the output.
  - Every denylisted key is absent.
  - A value containing the temp home path is dropped and listed.
  - The output validates.
  - `export` refuses to overwrite.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and see them pass.** `claude plugin validate plugins/workbench` passes.
- [ ] **Step 5: Commit** `feat(workbench): export the machine as a profile, /workbench:profile`.

---

### Task 9: `bootstrap.sh` (Linux, WSL, macOS)

**Files:**
- Create: `bootstrap/bootstrap.sh`
- Test: `test/bootstrap.test.mjs`

**Interfaces:**
- Usage: `bootstrap.sh [--profile <git-url[#ref]|folder|file.json>] [--node-manager fnm|nvm] [--yes] [--dry-run] [--console] [--ref <git ref>]`.
- When `WB_BOOTSTRAP_LIB=1`, the script defines its functions and returns without running `main`. That lets tests source it.
- Functions, each printing one status line:
  - `detect_os -> linux|macos`
  - `need_tty`: succeeds when `/dev/tty` is readable. The path can be overridden with `WB_TTY` for tests.
  - `check_prereqs`
  - `ensure_claude`
  - `find_node_manager -> fnm|nvm|none`: fnm wins when both are present. It looks at `command -v fnm`, `$FNM_DIR`, `~/.local/share/fnm/fnm`, `~/Library/Application Support/fnm` and `$NVM_DIR/nvm.sh`.
  - `ensure_node_manager`
  - `node_default_major`
  - `ensure_node`
  - `run_node`: `fnm exec --using=default node "$@"`, or `bash -c '. "$NVM_DIR/nvm.sh" && nvm exec default node "$@"'`.
  - `ensure_signed_in`
  - `fetch_repo <url> <dir> <ref>`: `git clone --depth 1 --branch <ref>` or `git -C dir fetch` + `reset --hard origin/<ref>`. It uses only `https://` URLs and sets `GIT_TERMINAL_PROMPT=1` and `GIT_SSH_COMMAND=false`, so SSH can never be used.
  - `main`
- Order and rules: spec 5.3.
  - Prompts read from `/dev/tty`. With no TTY and no `--yes`, it exits 3 before any change.
  - `ensure_claude` runs the official installer `curl -fsSL https://claude.ai/install.sh | bash` when `claude` is missing; otherwise `claude update`. Then it checks `claude --version` ≥ 2.1.334.
  - Hand-over: `run_node "$repo/plugins/workbench/bin/workbench-profile" apply --profile <resolved> --node-manager-found <m> --node-default <major> [--yes] [--dry-run]`.
- Repo URL constant: `https://github.com/AbdoTaha15/claude-code-workbench.git`. Fetch folders: `~/.claude/workbench/bootstrap/workbench` and `~/.claude/workbench/bootstrap/profile`.

- [ ] **Step 1: Write the failing tests** (`test/bootstrap.test.mjs`, Linux and WSL only; skip on win32). Each test runs `bash -c 'WB_BOOTSTRAP_LIB=1 . bootstrap/bootstrap.sh; <fn>'` with `HOME` set to a temp folder and `PATH` set to a folder of stub executables:
  - `find_node_manager` gives `fnm` when stubs for both `fnm` and an `$NVM_DIR/nvm.sh` exist, `nvm` with only nvm, and `none` with neither.
  - `node_default_major` parses `v22.11.0` from a stub `fnm exec … node --version` as `22`.
  - `main --dry-run` with no TTY (`WB_TTY=/nonexistent`) and no `--yes` exits 3 and runs no stub (each stub appends its name to a log).
  - `fetch_repo` refuses an `ssh://` URL and an scp-style `user@host:path` URL.
  - `ensure_signed_in` skips when stub `claude auth status` exits 0, and when `ANTHROPIC_API_KEY` is set.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** Use `set -euo pipefail` inside `main` only, so sourcing doesn't change the caller's shell.
- [ ] **Step 4: Run them and see them pass.** If `shellcheck` is available, run `shellcheck bootstrap/bootstrap.sh` and fix its findings; if it isn't, say so in the report.
- [ ] **Step 5: Commit** `feat: bootstrap.sh for Linux, WSL and macOS`.

---

### Task 10: `bootstrap.ps1` (native Windows)

**Files:**
- Create: `bootstrap/bootstrap.ps1`

**Interfaces:**
- Parameters: `-Profile <string>`, `-NodeManager fnm|nvm`, `-Yes`, `-DryRun`, `-Console`, `-Ref <string>`.
- The same steps as Task 9:
  - **Git:** `winget install --id Git.Git -e` if `git` is missing. If `winget` is missing, stop.
  - **Claude Code:** `irm https://claude.ai/install.ps1 | iex` when `claude` is missing, else `claude update`.
  - **fnm:** `winget install --id Schniz.fnm -e`. Then `fnm install --lts`, and `fnm default` when needed.
  - **User PATH:** add `$env:APPDATA\fnm\aliases\default` through `[Environment]::SetEnvironmentVariable('Path', …, 'User')` if it isn't there. For nvm-windows, add `$env:NVM_SYMLINK` if missing.
  - **Current session:** after any install, refresh `$env:Path` from Machine + User.
  - **Sign-in:** `claude auth status` exit 0, or `$env:ANTHROPIC_API_KEY` set, skips. Otherwise run `claude auth login`, adding `--console` with `-Console`.
  - **Fetch:** the same HTTPS-only rule, with `GIT_SSH_COMMAND=false`.
  - **Hand-over:** `fnm exec --using=default node <repo>\plugins\workbench\bin\workbench-profile apply …`, or `node` from `NVM_SYMLINK` for nvm-windows.
  - **No console:** when `[Environment]::UserInteractive` is false, or input is redirected, and `-Yes` is absent, exit 3.

- [ ] **Step 1: Syntax check** from WSL: `powershell.exe -NoProfile -Command "\$e=\$null; [System.Management.Automation.Language.Parser]::ParseFile('$(wslpath -w bootstrap/bootstrap.ps1)',[ref]\$null,[ref]\$e) | Out-Null; \$e.Count"`. Expected output: `0`. If `powershell.exe` isn't reachable, say so in the report.
- [ ] **Step 2: Dry run** on the Windows side (from WSL): `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w bootstrap/bootstrap.ps1)" -DryRun`. Expected: the status lines for prerequisites, Claude Code, Node and sign-in, then the plan of the default profile, and no changes made. Do not run it without `-DryRun`.
- [ ] **Step 3: Commit** `feat: bootstrap.ps1 for native Windows`.

---

### Task 11: Docs, version and release prep

**Files:**
- Modify: `README.md` (a new section "Set up a new machine" with both command lines and a link to the profile format), `plugins/workbench/README.md` (`workbench-profile`, `/workbench:profile`, profile format, the default profile), `docs/compatibility.md` (one bootstrap row per OS), `docs/e2e-checklist.md` (sections: fresh WSL distro, native Windows, macOS; each covers no profile, with a profile, a second run, and undo), `CHANGELOG.md` (`## 0.3.0 (workbench)`), `plugins/workbench/.claude-plugin/plugin.json` (version `0.3.0`), `.claude-plugin/marketplace.json` only if it carries the version.

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Run the full checks.** `npm test`, `bash scripts/validate-all.sh`, `node scripts/privacy-scan.mjs` and `claude plugin test plugins/workbench` all pass.
- [ ] **Step 3: Commit** `docs: machine bootstrap, workbench 0.3.0`. Do not tag or push; the owner decides that.
